// Assemblage de l'application : routes API, fichiers statiques, tâches de fond.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cycleYear, DEFAULT_PARAMS, stats } from '../shared/domain.js';
import { audit, getParams, now, openDb, tx, uuid, verifyAudit } from './db.js';
import { HttpError, Router, readBody, readJson, send, serveStatic } from './http.js';
import { authRoutes, currentUser } from './auth.js';
import { diff, getEdition, importEdition, importScenario, library, offlineBundle, scenarioRow, transitionEdition, transitionScenario } from './library.js';
import { addAvenant, canRead, editionCached, hasRole, listSessions, markRead, sessionView, sign, summary, upsertSession, validate } from './sessions.js';
import { blankPdf, sessionPdf } from './pdf.js';
import { enqueueSessionMail, makeTransport, processOutbox } from './mail.js';
import { purgeExpired } from './retention.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  const dataDir = resolve(env.DATA_DIR || join(ROOT, 'data'));
  return {
    port: Number(env.PORT || 8080),
    publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 8080}`).replace(/\/$/, ''),
    dataDir, dbFile: env.DB_FILE || join(dataDir, 'echl.sqlite'), outboxDir: join(dataDir, 'outbox'),
    authMode: env.AUTH_MODE === 'dev' ? 'dev' : 'oidc',
    sessionHours: Number(env.SESSION_HOURS || 12),
    oidc: { tenant: env.OIDC_TENANT_ID, clientId: env.OIDC_CLIENT_ID, clientSecret: env.OIDC_CLIENT_SECRET, requireMfaClaim: env.OIDC_REQUIRE_MFA_CLAIM !== 'false' },
    smtp: { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM || 'e-chl@saf-helicopteres.fr' },
    outboxIntervalMs: Number(env.OUTBOX_INTERVAL_MS || 30000),
  };
}

export function createApp(cfg, { db = openDb(cfg.dbFile), transport = makeTransport(cfg) } = {}) {
  if (cfg.authMode === 'oidc' && !(cfg.oidc.tenant && cfg.oidc.clientId && cfg.oidc.clientSecret)) {
    throw new Error('AUTH_MODE oidc : OIDC_TENANT_ID, OIDC_CLIENT_ID et OIDC_CLIENT_SECRET sont requis (ou AUTH_MODE=dev en développement)');
  }
  const r = new Router();
  authRoutes(r, db, cfg);

  // ---------------------------------------------------------------- garde-fous
  const auth = (req, res, ctx) => { ctx.user = currentUser(db, req); if (!ctx.user) throw new HttpError(401, 'Session expirée : se reconnecter'); };
  const role = (...roles) => (req, res, ctx) => {
    if (!hasRole(ctx.user, ...roles)) throw new HttpError(403, 'Accès non autorisé pour ce profil');
    if (cfg.authMode === 'oidc' && roles.every(x => ['rdfe', 'admin'].includes(x)) && cfg.oidc.requireMfaClaim && !ctx.user.mfa) throw new HttpError(403, 'Double facteur requis');
  };
  const readable = id => (req, res, ctx) => {
    const s = sessionView(db, id(ctx));
    if (!s || !canRead(ctx.user, s)) throw new HttpError(404, 'Séance introuvable');
    ctx.session = s;
  };

  // ---------------------------------------------------------------- finalisation : PDF, empreinte, archivage, mail
  async function finalize(id) {
    const s = sessionView(db, id, { images: true });
    const version = s.avenants.length + 1;
    if (db.prepare('SELECT 1 FROM documents WHERE session_id = ? AND version = ?').get(id, version)) return;
    const ed = getEdition(db, s.editionId);
    const scen = s.scenarioId ? scenarioRow(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(s.scenarioId)) : null;
    const pdf = await sessionPdf(ed, s, scen, { ...getParams(db), ...ed.thresholds });
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    const rel = join('archives', s.date.slice(0, 4), `${s.numero}_v${version}.pdf`);
    mkdirSync(dirname(join(cfg.dataDir, rel)), { recursive: true });
    writeFileSync(join(cfg.dataDir, rel), pdf, { flag: 'wx' });
    tx(db, () => {
      const doc = { id: uuid(), sha256 };
      db.prepare('INSERT INTO documents (id, session_id, version, path, sha256, created_at) VALUES (?,?,?,?,?,?)').run(doc.id, id, version, rel, sha256, now());
      audit(db, null, 'document.archive', 'session', id, { version, sha256, chemin: rel });
      enqueueSessionMail(db, cfg, summary(db, sessionView(db, id)), doc);
    });
    processOutbox(db, cfg, transport).catch(() => {});
  }

  // ---------------------------------------------------------------- profil, paramètres, utilisateurs
  r.get('/api/me', auth, (req, res, ctx) => send(res, 200, { user: ctx.user, params: getParams(db), authMode: cfg.authMode }));
  r.get('/api/users', auth, (req, res, ctx) => {
    const rows = db.prepare('SELECT id, name, email, roles, qualifs, active FROM users ORDER BY name').all();
    const isAdmin = hasRole(ctx.user, 'admin');
    send(res, 200, rows.filter(u => isAdmin || u.active).map(u => ({ id: u.id, name: u.name, roles: u.roles.split(','), ...(isAdmin || hasRole(ctx.user, 'rdfe', 'rsc') ? { email: u.email, qualifs: JSON.parse(u.qualifs), active: !!u.active } : {}) })));
  });
  r.post('/api/users', auth, role('admin'), async (req, res, ctx) => {
    const b = await readJson(req);
    const roles = (b.roles || []).filter(x => ['instructeur', 'pilote', 'rdfe', 'rsc', 'admin'].includes(x));
    if (!b.email || !b.name || !roles.length) throw new HttpError(422, 'Nom, adresse et au moins un rôle requis');
    const id = b.id || uuid();
    db.prepare(`INSERT INTO users (id, email, name, roles, qualifs, active, created_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name, roles = excluded.roles, qualifs = excluded.qualifs, active = excluded.active`)
      .run(id, b.email.trim(), b.name.trim(), roles.join(','), JSON.stringify(b.qualifs || []), b.active === false ? 0 : 1, now());
    audit(db, ctx.user.id, 'utilisateur.maj', 'user', id, { roles, qualifs: b.qualifs, active: b.active !== false });
    send(res, 200, { id });
  });
  r.put('/api/params', auth, role('rdfe', 'admin'), async (req, res, ctx) => {
    const b = await readJson(req);
    for (const k of Object.keys(b)) {
      if (!(k in DEFAULT_PARAMS)) continue;
      if (typeof b[k] !== typeof DEFAULT_PARAMS[k]) throw new HttpError(422, `Paramètre ${k} invalide`);
      db.prepare('INSERT INTO params (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(b[k]));
    }
    audit(db, ctx.user.id, 'parametres.maj', 'params', null, b);
    send(res, 200, getParams(db));
  });

  // ---------------------------------------------------------------- bibliothèque
  r.get('/api/library', auth, (req, res) => send(res, 200, library(db)));
  r.get('/api/library/offline', auth, (req, res) => send(res, 200, offlineBundle(db)));
  r.get('/api/editions/:id', auth, (req, res, ctx) => send(res, 200, getEdition(db, ctx.params.id)));
  r.get('/api/editions/:id/diff/:other', auth, (req, res, ctx) => send(res, 200, diff(db, ctx.params.other, ctx.params.id)));
  r.get('/api/editions/:id/vierge.pdf', auth, async (req, res, ctx) => {
    const ed = getEdition(db, ctx.params.id);
    if (ed.status !== 'en_vigueur' && !hasRole(ctx.user, 'rdfe', 'rsc', 'admin')) throw new HttpError(403, 'Formulaire vierge : édition en vigueur uniquement');
    const col = new URL(req.url, 'http://x').searchParams.get('colonne');
    send(res, 200, await blankPdf(ed, ed.columns.some(c => c.k === col) ? col : null), { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${ed.annexe}_ed${ed.numero}_vierge.pdf"` });
  });
  r.post('/api/editions/import', auth, role('rdfe', 'admin'), async (req, res, ctx) => {
    send(res, 201, importEdition(db, ctx.user, (await readBody(req, 2e6)).toString('utf8')));
  });
  r.post('/api/editions/:id/transition', auth, role('rdfe'), async (req, res, ctx) => {
    const ed = transitionEdition(db, ctx.user, ctx.params.id, await readJson(req));
    send(res, 200, ed);
  });
  r.post('/api/scenarios/import', auth, role('rdfe', 'admin'), async (req, res, ctx) => send(res, 201, importScenario(db, ctx.user, await readJson(req))));
  r.post('/api/scenarios/:id/transition', auth, role('rdfe'), async (req, res, ctx) => send(res, 200, transitionScenario(db, ctx.user, ctx.params.id, await readJson(req))));

  // ---------------------------------------------------------------- séances
  r.get('/api/sessions', auth, (req, res, ctx) => send(res, 200, listSessions(db, ctx.user)));
  r.get('/api/sessions/:id', auth, readable(c => c.params.id), (req, res, ctx) => {
    if (hasRole(ctx.user, 'rdfe')) markRead(db, ctx.user, ctx.params.id);
    send(res, 200, sessionView(db, ctx.params.id, { images: true }));
  });
  r.put('/api/sessions/:id', auth, async (req, res, ctx) => {
    const body = await readJson(req);
    if (!/^[0-9a-f-]{36}$/.test(ctx.params.id)) throw new HttpError(422, 'Identifiant de séance invalide');
    send(res, 200, upsertSession(db, ctx.user, ctx.params.id, body));
  });
  r.post('/api/sessions/:id/sign', auth, async (req, res, ctx) => send(res, 200, await sign(db, ctx.user, ctx.params.id, await readJson(req), finalize)));
  r.post('/api/sessions/:id/avenants', auth, async (req, res, ctx) => send(res, 200, await addAvenant(db, ctx.user, ctx.params.id, await readJson(req), finalize)));
  r.post('/api/sessions/:id/validate', auth, role('rdfe'), async (req, res, ctx) => send(res, 200, validate(db, ctx.user, ctx.params.id, await readJson(req))));
  r.get('/api/sessions/:id/pdf/:version', auth, readable(c => c.params.id), (req, res, ctx) => {
    const d = db.prepare('SELECT * FROM documents WHERE session_id = ? AND version = ?').get(ctx.params.id, Number(ctx.params.version));
    if (!d) throw new HttpError(404, 'Document introuvable');
    if (hasRole(ctx.user, 'rdfe')) markRead(db, ctx.user, ctx.params.id);
    audit(db, ctx.user.id, 'document.consultation', 'session', ctx.params.id, { version: d.version });
    send(res, 200, readFileSync(join(cfg.dataDir, d.path)), { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${ctx.session.numero}_v${d.version}.pdf"` });
  });
  r.get('/api/sessions/:id/verify', auth, readable(c => c.params.id), (req, res, ctx) => {
    const docs = db.prepare('SELECT * FROM documents WHERE session_id = ? ORDER BY version').all(ctx.params.id).map(d => {
      let actual = null; try { actual = createHash('sha256').update(readFileSync(join(cfg.dataDir, d.path))).digest('hex'); } catch { /* fichier absent */ }
      return { version: d.version, stored: d.sha256, actual, ok: actual === d.sha256 };
    });
    send(res, 200, { documents: docs, ok: docs.length > 0 && docs.every(d => d.ok) });
  });
  // Vérifier un PDF reçu par mail : retrouve la fiche dont l'empreinte correspond.
  r.post('/api/verify-pdf', auth, role('rdfe', 'rsc', 'admin'), async (req, res) => {
    const h = createHash('sha256').update(await readBody(req, 30e6)).digest('hex');
    const d = db.prepare('SELECT d.version, d.created_at, s.numero FROM documents d JOIN sessions s ON s.id = d.session_id WHERE d.sha256 = ?').get(h);
    send(res, 200, { sha256: h, match: d || null });
  });

  // ---------------------------------------------------------------- tableau de bord, exports, audit (F15, F16, T05)
  r.get('/api/dashboard', auth, role('rdfe', 'rsc'), (req, res) => send(res, 200, dashboard(db)));
  r.get('/api/export.csv', auth, role('rdfe', 'rsc'), (req, res, ctx) => {
    const rows = listSessions(db, ctx.user);
    const head = ['fiche', 'date', 'pilote', 'instructeur', 'annexe', 'edition', 'nature', 'type', 'support', 'variante', 'colonne', 'statut', 'resultat_propose', 'resultat_retenu', 'prochaine_echeance', 'items_M', 'items_M_renseignes', 'echecs', 'M_non_realises', 'temps_vol', 'nuit', 'nvis', 'ifr', 'envoi', 'lecture_rdfe'];
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = rows.map(s => [s.numero, s.date, s.pilotName, s.instructorName, s.annexe, s.editionNumero, s.nature, s.kind, s.support, s.variante, s.column, s.status, s.verdict || s.verdictProposed, s.resultFinal, s.nextExpiry, s.requiredCount, s.doneCount, s.failCount, s.notDoneCount, s.times.vol, s.times.nuit, s.times.nvis, s.times.ifr, s.sentAt, s.readAt].map(q).join(';'));
    audit(db, ctx.user.id, 'export.csv', 'sessions', null, { lignes: rows.length });
    send(res, 200, '﻿' + [head.join(';'), ...lines].join('\r\n'), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="echl-seances.csv"' });
  });
  r.get('/api/audit', auth, role('rsc', 'admin', 'rdfe'), (req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const rows = q.get('objet')
      ? db.prepare('SELECT a.*, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id WHERE object_id = ? ORDER BY seq').all(q.get('objet'))
      : db.prepare('SELECT a.*, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY seq DESC LIMIT 300').all();
    send(res, 200, { integrity: verifyAudit(db), entries: rows.map(a => ({ seq: a.seq, at: a.at, user: a.name || 'système', action: a.action, objectType: a.object_type, objectId: a.object_id, details: JSON.parse(a.details), hash: a.hash })) });
  });
  r.get('/api/health', (req, res) => send(res, 200, { ok: true, at: now() }));

  // ---------------------------------------------------------------- serveur
  const WEB = join(ROOT, 'web'), SHARED = join(ROOT, 'shared');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      const m = r.match(req.method, url.pathname);
      if (m) {
        if (req.method !== 'GET' && url.pathname.startsWith('/api/') && req.headers['x-echl'] !== '1') throw new HttpError(403, 'Requête refusée (CSRF)');
        const ctx = { params: m.params };
        for (const h of m.handlers) { await h(req, res, ctx); if (res.headersSent) break; }
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/shared/') && serveStatic(res, SHARED, url.pathname.slice(7))) return;
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && serveStatic(res, WEB, url.pathname)) return;
      throw new HttpError(404, 'Introuvable');
    } catch (e) {
      const status = e.status || (/verrouillée|non modifiable|figée|conservé/.test(e.message) ? 409 : 500);
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Erreur interne' : e.message, ...(e.extra || {}) });
    }
  });

  // Reprise après arrêt : fiches signées sans PDF archivé.
  async function recover() {
    for (const s of db.prepare("SELECT s.id FROM sessions s WHERE s.status = 'signee' AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.session_id = s.id AND d.version = 1 + (SELECT COUNT(*) FROM avenants a WHERE a.session_id = s.id))").all()) {
      await finalize(s.id).catch(e => console.error('reprise', s.id, e));
    }
  }
  let timers = [];
  function start(port = cfg.port) {
    return new Promise(ok => server.listen(port, async () => {
      await recover();
      timers.push(setInterval(() => processOutbox(db, cfg, transport).catch(e => console.error('outbox', e)), cfg.outboxIntervalMs));
      timers.push(setInterval(() => { try { purgeExpired(db, cfg); } catch (e) { console.error('purge', e); } }, 24 * 3600e3));
      ok(server.address().port);
    }));
  }
  function stop() { timers.forEach(clearInterval); timers = []; return new Promise(ok => server.close(ok)); }
  return { server, db, start, stop, finalize, processOutbox: () => processOutbox(db, cfg, transport) };
}

// ---------------------------------------------------------------- tableau de bord
export function dashboard(db, today = new Date().toISOString().slice(0, 10)) {
  const p = getParams(db);
  const sessions = db.prepare('SELECT id FROM sessions WHERE purged_at IS NULL').all().map(r => sessionView(db, r.id));
  const byStatus = {};
  sessions.forEach(s => { byStatus[s.status] = (byStatus[s.status] || 0) + 1; });
  const signed = sessions.filter(s => s.lockedAt);
  const notDone = [], partial = [];
  for (const s of signed) {
    const ed = editionCached(db, s.editionId);
    const st = stats(ed, s, { ...p, ...ed.thresholds });
    if (st.fails.length && st.verdict !== 'Échec' && st.verdict !== 'Vol complémentaire d’EHL') partial.push({ id: s.id, numero: s.numero, pilot: s.pilotName, verdict: st.verdict, date: s.date });
    for (const it of st.notDone) notDone.push({ id: s.id, numero: s.numero, pilot: s.pilotName, date: s.date, item: `${it.numero} ${it.libelle}`, motif: s.results[it.id].motif });
  }
  // Échéances à 90 jours : dernier contrôle réussi de chaque pilote, par annexe.
  const in90 = new Date(Date.parse(today) + 90 * 864e5).toISOString().slice(0, 10);
  const last = new Map();
  for (const s of signed.filter(x => x.nextExpiry && x.status !== 'renvoyee')) {
    const ed = editionCached(db, s.editionId), k = s.pilotId + '|' + ed.annexe;
    if (!last.has(k) || last.get(k).nextExpiry < s.nextExpiry) last.set(k, { ...s, annexe: ed.annexe });
  }
  const expiries = [...last.values()].filter(s => s.nextExpiry <= in90).sort((a, b) => a.nextExpiry.localeCompare(b.nextExpiry))
    .map(s => ({ pilot: s.pilotName, annexe: s.annexe, expiry: s.nextExpiry, expired: s.nextExpiry < today }));
  // Couverture des items sur le cycle en cours, par pilote et par annexe (items réalisés / items de l'édition en vigueur).
  const y = Number(today.slice(0, 4)), start = y - (cycleYear(today, p.cycleOrigin) - 1);
  const cov = new Map();
  for (const s of signed.filter(x => Number(x.date.slice(0, 4)) >= start)) {
    const ed = editionCached(db, s.editionId), k = s.pilotId + '|' + ed.annexe;
    if (!cov.has(k)) cov.set(k, { pilot: s.pilotName, annexe: ed.annexe, done: new Set() });
    const byId = new Map(ed.items.map(i => [i.id, i.numero]));
    for (const [id, r] of Object.entries(s.results)) if (r.t1) cov.get(k).done.add(byId.get(id));
  }
  const coverage = [...cov.values()].map(c => {
    const cur = db.prepare("SELECT id FROM editions WHERE annexe_code = ? AND status = 'en_vigueur'").get(c.annexe);
    const all = cur ? editionCached(db, cur.id).items.filter(i => i.kind === 'item').map(i => i.numero) : [];
    const done = all.filter(n => c.done.has(n)).length;
    return { pilot: c.pilot, annexe: c.annexe, done, total: all.length, pct: all.length ? Math.round(100 * done / all.length) : 0 };
  }).sort((a, b) => a.pct - b.pct);
  const toValidate = sessions.filter(s => ['signee', 'envoyee'].includes(s.status));
  const delays = sessions.filter(s => s.sentAt).map(s => {
    const lastSig = s.signatures.filter(x => !x.avenantId && x.role === 'pilote')[0];
    return lastSig ? (Date.parse(s.sentAt) - Date.parse(lastSig.receivedAt)) / 3600e3 : null;
  }).filter(x => x !== null);
  return {
    cycle: { start, end: start + 2, annee: 'A' + cycleYear(today, p.cycleOrigin) },
    byStatus, total: sessions.length, toValidate: toValidate.length, unread: toValidate.filter(s => !s.readAt).length,
    partial, notDone, expiries, coverage,
    mailDelayHours: delays.length ? { max: Math.max(...delays), over24: delays.filter(d => d > 24).length } : null,
  };
}
