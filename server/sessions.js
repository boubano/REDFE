// Séances : création, saisie (synchronisation), signatures, avenants, validation RDFE.
import {
  STATUS, OPENING_CHECKS, MODES, columnLabel, closureChecks, contentHash, contentHashAvenant, expiryFor, resolveColumn, cycleYear, stats,
} from '../shared/domain.js';
import { audit, getParams, now, tx, uuid } from './db.js';
import { HttpError } from './http.js';
import { getEdition, scenarioRow } from './library.js';

const J = s => (s == null ? null : JSON.parse(s));
export const hasRole = (u, ...r) => r.some(x => u.roles.includes(x));

// ------------------------------------------------------------------ lecture
export function sessionView(db, id, { images = false } = {}) {
  const r = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!r) return null;
  const users = db.prepare('SELECT id, name, email FROM users WHERE id IN (?, ?)').all(r.pilot_id, r.instructor_id);
  const name = uid => (users.find(u => u.id === uid) || {}).name || '';
  const results = {};
  for (const x of db.prepare('SELECT * FROM item_results WHERE session_id = ?').all(id)) {
    results[x.item_id] = { t1: x.t1 || '', t2: x.t2 || '', mode: x.mode || '', obs: x.obs || '', nr: !!x.nr, motif: x.motif || '' };
  }
  return {
    id: r.id, numero: r.numero, editionId: r.edition_id, scenarioId: r.scenario_id, pilotId: r.pilot_id, instructorId: r.instructor_id,
    pilotName: name(r.pilot_id), instructorName: name(r.instructor_id),
    nature: r.nature, kind: r.kind, variante: r.variante, support: r.support, aircraft: r.aircraft, tcm: r.tcm, date: r.date, column: r.col,
    opening: J(r.opening), times: J(r.times), prevExpiry: r.prev_expiry || '', events: J(r.events), results,
    resultFinal: r.result_final || '', resultJustif: r.result_justif || '', verdict: r.verdict, nextExpiry: r.next_expiry,
    status: r.status, rev: r.rev, contentHash: r.content_hash, lockedAt: r.locked_at, sentAt: r.sent_at, readAt: r.read_at,
    createdAt: r.created_at, updatedAt: r.updated_at,
    signatures: db.prepare('SELECT s.*, u.name signer_name FROM signatures s JOIN users u ON u.id = s.signer_id WHERE session_id = ? ORDER BY signed_at').all(id)
      .map(s => ({ id: s.id, role: s.role, avenantId: s.avenant_id, signerId: s.signer_id, signerName: s.signer_name, signedAt: s.signed_at, receivedAt: s.received_at, device: s.device, contentHash: s.content_hash, ...(images ? { image: s.image } : {}) })),
    avenants: db.prepare('SELECT * FROM avenants WHERE session_id = ? ORDER BY numero').all(id)
      .map(a => ({ id: a.id, numero: a.numero, authorId: a.author_id, text: a.text, changes: J(a.changes), contentHash: a.content_hash, createdAt: a.created_at })),
    validations: db.prepare('SELECT v.*, u.name FROM validations v JOIN users u ON u.id = v.rdfe_id WHERE session_id = ? ORDER BY at').all(id)
      .map(v => ({ decision: v.decision, motif: v.motif, at: v.at, by: v.name })),
    documents: db.prepare('SELECT id, version, sha256, created_at FROM documents WHERE session_id = ? ORDER BY version').all(id)
      .map(d => ({ id: d.id, version: d.version, sha256: d.sha256, createdAt: d.created_at })),
  };
}

export function canRead(user, s) {
  if (hasRole(user, 'rdfe', 'rsc')) return true;
  return s.instructorId === user.id || s.pilotId === user.id;
}

export function listSessions(db, user) {
  let rows;
  if (hasRole(user, 'rdfe', 'rsc')) rows = db.prepare('SELECT id FROM sessions WHERE purged_at IS NULL ORDER BY date DESC, created_at DESC').all();
  else rows = db.prepare('SELECT id FROM sessions WHERE purged_at IS NULL AND (instructor_id = ? OR pilot_id = ?) ORDER BY date DESC, created_at DESC').all(user.id, user.id);
  return rows.map(r => summary(db, sessionView(db, r.id)));
}

const editionCache = new Map();
export function editionCached(db, id) {
  if (!editionCache.has(id)) editionCache.set(id, getEdition(db, id));
  const e = editionCache.get(id);
  e.status = db.prepare('SELECT status FROM editions WHERE id = ?').get(id).status;
  return e;
}

export function summary(db, s) {
  const e = editionCached(db, s.editionId);
  const st = stats(e, s, getParams(db));
  const { results, ...rest } = s;
  return { ...rest, annexe: e.annexe, editionNumero: e.numero, columnLabel: columnLabel(e, s.column), editionStatus: e.status, helico: e.helico,
    requiredCount: st.required.length, doneCount: st.done.length, failCount: st.fails.length, notDoneCount: st.notDone.length, verdictProposed: st.verdict };
}

// ------------------------------------------------------------------ habilitations (ORO.FC.145)
export function checkQualification(instr, nature, helico, date) {
  const need = nature === 'CHL' ? ['TRE'] : nature === 'CEL' ? ['CEL', 'TRE'] : ['TRI', 'TRE'];
  const q = JSON.parse(instr.qualifs || '[]');
  const ok = q.find(x => need.includes(x.q) && (x.helico === helico || x.helico === '*') && (!x.expiry || x.expiry >= date));
  if (!ok) throw new HttpError(403, `Habilitation ${need.join(' ou ')} ${helico} valide au ${date} requise`);
}

// ------------------------------------------------------------------ création / synchronisation
const clean = (v, max = 2000) => String(v ?? '').slice(0, max);

export function upsertSession(db, user, id, body) {
  const params = getParams(db);
  return tx(db, () => {
    const cur = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    const ts = now();
    if (!cur) {
      if (!hasRole(user, 'instructeur')) throw new HttpError(403, 'Seul un instructeur ou examinateur crée une séance');
      const e = db.prepare('SELECT * FROM editions WHERE id = ?').get(body.editionId);
      if (!e) throw new HttpError(404, 'Édition introuvable');
      if (e.status !== 'en_vigueur') throw new HttpError(409, `Édition ${e.numero} non en vigueur (${e.status}) : séance impossible`);
      const a = db.prepare('SELECT * FROM annexes WHERE code = ?').get(e.annexe_code);
      const me = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) throw new HttpError(422, 'Date invalide');
      checkQualification(me, a.nature, a.helico, body.date);
      const pilot = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(body.pilotId);
      if (!pilot || !pilot.roles.split(',').includes('pilote')) throw new HttpError(422, 'Pilote inconnu');
      if (pilot.id === user.id) throw new HttpError(422, 'L’instructeur ne peut pas être le pilote contrôlé');
      const ed = getEdition(db, e.id);
      const auto = resolveColumn(ed, body.date, body.support, params.cycleOrigin);
      const col = auto || body.column;
      if (!ed.columns.some(c => c.k === col)) throw new HttpError(422, 'Colonne de la grille à choisir');
      if (auto && body.column && body.column !== auto) throw new HttpError(422, `Colonne imposée par la date et le support : ${auto}`);
      let scen = null;
      if (body.scenarioId) {
        scen = db.prepare("SELECT * FROM scenarios WHERE id = ? AND status = 'en_vigueur' AND annexe_code = ?").get(body.scenarioId, e.annexe_code);
        if (!scen) throw new HttpError(409, 'Scénario non en vigueur pour cette annexe');
      }
      const year = Number(body.date.slice(0, 4));
      const n = db.prepare("SELECT COUNT(*) n FROM sessions WHERE numero LIKE ?").get(`S-${year}-%`).n + 1;
      db.prepare(`INSERT INTO sessions (id, numero, edition_id, scenario_id, pilot_id, instructor_id, nature, kind, variante, support, aircraft, tcm, date, col, status, rev, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'en_cours', 0, ?, ?)`).run(id, `S-${year}-${String(n).padStart(3, '0')}`, e.id, scen ? scen.id : null, pilot.id, user.id,
        a.nature, clean(body.kind || (a.nature === 'EHL' ? 'EHL' : 'CHL 1'), 20), clean(body.variante || 'VFR', 10), clean(body.support, 60),
        clean(body.aircraft, 40), clean(body.tcm, 80), body.date, col, ts, ts);
      audit(db, user.id, 'seance.creation', 'session', id, { edition: e.id, pilote: pilot.id, colonne: col, annee: 'A' + cycleYear(body.date, params.cycleOrigin) });
    } else {
      if (cur.instructor_id !== user.id) throw new HttpError(403, 'Séance d’un autre instructeur');
      if (cur.locked_at) throw new HttpError(409, 'Fiche verrouillée : correction par avenant uniquement', { session: sessionView(db, id) });
      if (Number(body.rev) <= cur.rev) return { session: sessionView(db, id), stale: true };
    }
    // Saisie : contrôles d'ouverture, résultats, temps, événements.
    const ed = getEdition(db, (cur || db.prepare('SELECT edition_id FROM sessions WHERE id = ?').get(id)).edition_id ?? body.editionId);
    const itemIds = new Set(ed.items.filter(i => i.kind === 'item').map(i => i.id));
    const opening = Object.fromEntries(OPENING_CHECKS.map(([k]) => [k, !!(body.opening || {})[k]]));
    const t = body.times || {};
    const times = { vol: clean(t.vol, 6), nuit: clean(t.nuit, 6), nvis: clean(t.nvis, 6), ifr: clean(t.ifr, 6) };
    const events = Array.isArray(body.events) ? body.events.filter(Number.isInteger) : [];
    const before = cur ? db.prepare('SELECT item_id, t1, t2, mode, obs, nr, motif FROM item_results WHERE session_id = ?').all(id) : [];
    db.prepare(`UPDATE sessions SET opening = ?, times = ?, events = ?, prev_expiry = ?, result_final = ?, result_justif = ?, aircraft = ?, tcm = ?, rev = ?, updated_at = ? WHERE id = ?`)
      .run(JSON.stringify(opening), JSON.stringify(times), JSON.stringify(events), /^\d{4}-\d{2}-\d{2}$/.test(body.prevExpiry || '') ? body.prevExpiry : null,
        clean(body.resultFinal, 60) || null, clean(body.resultJustif) || null, clean(body.aircraft ?? cur?.aircraft, 40), clean(body.tcm ?? cur?.tcm, 80), Number(body.rev) || 0, ts, id);
    const up = db.prepare(`INSERT INTO item_results (session_id, item_id, t1, t2, mode, obs, nr, motif) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (session_id, item_id) DO UPDATE SET t1 = excluded.t1, t2 = excluded.t2, mode = excluded.mode, obs = excluded.obs, nr = excluded.nr, motif = excluded.motif`);
    const seen = new Set();
    for (const [itemId, r] of Object.entries(body.results || {})) {
      if (!itemIds.has(itemId)) continue;
      const t1 = ['+', '-'].includes(r.t1) ? r.t1 : null, t2 = t1 === '-' && ['+', '-'].includes(r.t2) ? r.t2 : null;
      const mode = MODES.includes(r.mode) ? r.mode : null;
      up.run(id, itemId, t1, t2, mode, clean(r.obs, 500) || null, r.nr ? 1 : 0, r.nr ? clean(r.motif, 500) || null : null);
      seen.add(itemId);
    }
    for (const b of before) if (!seen.has(b.item_id)) db.prepare('DELETE FROM item_results WHERE session_id = ? AND item_id = ?').run(id, b.item_id);
    const changed = before.length !== seen.size || before.some(b => { const r = (body.results || {})[b.item_id] || {}; return (b.t1 || '') !== (r.t1 || '') || (b.t2 || '') !== (r.t2 || ''); });
    audit(db, user.id, 'seance.saisie', 'session', id, { rev: Number(body.rev) || 0, items: seen.size, resultats_modifies: changed, horodatage_tablette: clean(body.savedAt, 40) });
    return { session: sessionView(db, id) };
  });
}

// ------------------------------------------------------------------ signatures (F10)
function checkImage(img) {
  if (typeof img !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 600_000) throw new HttpError(422, 'Image de signature invalide');
}

export async function sign(db, user, id, body, onSigned) {
  const params = getParams(db);
  checkImage(body.image);
  const result = tx(db, () => {
    const s = sessionView(db, id);
    if (!s) throw new HttpError(404, 'Séance introuvable');
    const signedAt = /^\d{4}-\d{2}-\d{2}T/.test(body.signedAt || '') ? body.signedAt : now();
    const sigs = s.signatures.filter(x => !x.avenantId);
    if (body.role === 'instructeur') {
      if (user.id !== s.instructorId) throw new HttpError(403, 'Seul l’instructeur de la séance signe en premier');
      if (s.status !== STATUS.EN_COURS) throw new HttpError(409, 'Fiche déjà signée');
      const ed = getEdition(db, s.editionId);
      const scen = s.scenarioId ? scenarioRow(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(s.scenarioId)) : null;
      const chk = closureChecks(ed, s, scen, { ...params, ...ed.thresholds });
      if (chk.blocking.length) throw new HttpError(422, 'Contrôles avant clôture non satisfaits', { blocking: chk.blocking });
      return contentHash(s).then(h => ({ s, h, chk, signedAt }));
    }
    if (body.role === 'pilote') {
      if (s.status !== STATUS.ATTENTE_PILOTE) throw new HttpError(409, 'La fiche doit d’abord être signée par l’instructeur');
      if (sigs.some(x => x.role === 'pilote')) throw new HttpError(409, 'Pilote déjà signé');
      const onSite = user.id === s.instructorId;
      if (!onSite) {
        if (user.id !== s.pilotId) throw new HttpError(403, 'Signature réservée au pilote contrôlé');
        const h = params.remotePilotSignatureHours;
        if (!(h > 0)) throw new HttpError(403, 'Signature du pilote sur place obligatoire (paramètre Manex D)');
        const instrSig = sigs.find(x => x.role === 'instructeur');
        if (Date.now() - Date.parse(instrSig.signedAt) > h * 3600e3) throw new HttpError(409, `Délai de signature à distance (${h} h) dépassé`);
      }
      return Promise.resolve({ s, h: s.contentHash, signedAt, onSite });
    }
    throw new HttpError(422, 'Rôle de signature inconnu');
  });
  const { s, h, signedAt, chk } = await result;
  if (body.contentHash && body.contentHash !== h) {
    throw new HttpError(409, 'Le contenu signé sur la tablette diffère de la fiche enregistrée : synchroniser puis signer à nouveau', { serverHash: h });
  }
  const out = tx(db, () => {
    const fresh = db.prepare('SELECT status, rev FROM sessions WHERE id = ?').get(id);
    if (fresh.rev !== s.rev) throw new HttpError(409, 'Fiche modifiée pendant la signature');
    db.prepare(`INSERT INTO signatures (id, session_id, signer_id, role, image, signed_at, received_at, device, recorded_by, content_hash) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(uuid(), id, body.role === 'instructeur' ? s.instructorId : s.pilotId, body.role, body.image, signedAt, now(), clean(body.device, 200), user.id, h);
    if (body.role === 'instructeur') {
      const verdict = chk.stats.verdict, retained = s.resultFinal || verdict;
      const exp = expiryFor(s, retained);
      db.prepare("UPDATE sessions SET status = 'attente_pilote', content_hash = ?, locked_at = ?, verdict = ?, next_expiry = ? WHERE id = ?")
        .run(h, now(), verdict, exp ? exp.expiry : null, id);
      audit(db, user.id, 'seance.signature_instructeur', 'session', id, { content_hash: h, verdict, retenu: retained, echeance: exp && exp.expiry, avertissements: chk.warnings });
      return { status: 'attente_pilote' };
    }
    db.prepare("UPDATE sessions SET status = 'signee' WHERE id = ?").run(id);
    audit(db, user.id, 'seance.signature_pilote', 'session', id, { content_hash: h, sur_place: user.id === s.instructorId });
    return { status: 'signee' };
  });
  if (out.status === 'signee' && onSigned) await onSigned(id);
  return sessionView(db, id);
}

// ------------------------------------------------------------------ avenant après renvoi
export async function addAvenant(db, user, id, body, onSigned) {
  checkImage(body.image);
  const s = sessionView(db, id);
  if (!s) throw new HttpError(404, 'Séance introuvable');
  if (s.instructorId !== user.id) throw new HttpError(403, 'Seul l’instructeur de la séance rédige un avenant');
  if (s.status !== STATUS.RENVOYEE) throw new HttpError(409, 'Avenant possible uniquement sur une fiche renvoyée par le RDFE');
  const text = clean(body.text, 4000).trim();
  if (!text) throw new HttpError(422, 'Texte de l’avenant obligatoire');
  const ed = getEdition(db, s.editionId);
  const ids = new Set(ed.items.filter(i => i.kind === 'item').map(i => i.id));
  const changes = {};
  for (const [k, v] of Object.entries(body.changes || {})) {
    if (!ids.has(k)) continue;
    const c = {};
    if (['+', '-', ''].includes(v.t1)) c.t1 = v.t1;
    if (['+', '-', ''].includes(v.t2)) c.t2 = v.t2;
    if (v.obs !== undefined) c.obs = clean(v.obs, 500);
    if (v.mode !== undefined && (MODES.includes(v.mode) || v.mode === '')) c.mode = v.mode;
    if (v.nr !== undefined) { c.nr = !!v.nr; c.motif = clean(v.motif, 500); }
    changes[k] = c;
  }
  const av = { id: clean(body.id, 40) || uuid(), text, changes };
  if (s.avenants.some(a => a.id === av.id)) return s; // rejouée depuis la file hors ligne
  const h = await contentHashAvenant(s, av);
  tx(db, () => {
    const numero = s.avenants.length + 1;
    db.prepare('INSERT INTO avenants (id, session_id, numero, author_id, text, changes, content_hash, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(av.id, id, numero, user.id, text, JSON.stringify(changes), h, now());
    db.prepare('INSERT INTO signatures (id, session_id, avenant_id, signer_id, role, image, signed_at, received_at, device, recorded_by, content_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(uuid(), id, av.id, user.id, 'instructeur', body.image, /^\d{4}-\d{2}-\d{2}T/.test(body.signedAt || '') ? body.signedAt : now(), now(), clean(body.device, 200), user.id, h);
    const after = sessionView(db, id);
    const st = stats(ed, after, getParams(db));
    // Nouvel envoi au RDFE : envoi et lecture repartent de zéro.
    db.prepare("UPDATE sessions SET status = 'signee', verdict = ?, sent_at = NULL, read_at = NULL WHERE id = ?").run(st.verdict, id);
    audit(db, user.id, 'seance.avenant', 'session', id, { avenant: numero, content_hash: h, items: Object.keys(changes).length, verdict: st.verdict });
  });
  if (onSigned) await onSigned(id);
  return sessionView(db, id);
}

// ------------------------------------------------------------------ RDFE (F12, F13)
export function markRead(db, user, id) {
  const r = db.prepare('SELECT read_at, status FROM sessions WHERE id = ?').get(id);
  if (r && !r.read_at && ['signee', 'envoyee'].includes(r.status)) {
    db.prepare('UPDATE sessions SET read_at = ? WHERE id = ?').run(now(), id);
    audit(db, user.id, 'seance.lue_rdfe', 'session', id);
  }
}

export function validate(db, user, id, { decision, motif }) {
  return tx(db, () => {
    const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    if (!s) throw new HttpError(404, 'Séance introuvable');
    if (!['signee', 'envoyee'].includes(s.status)) throw new HttpError(409, 'Fiche non en attente de validation');
    if (!['validee', 'renvoyee'].includes(decision)) throw new HttpError(422, 'Décision invalide');
    if (decision === 'renvoyee' && !String(motif || '').trim()) throw new HttpError(422, 'Motif de renvoi obligatoire');
    db.prepare('INSERT INTO validations (id, session_id, rdfe_id, decision, motif, at) VALUES (?,?,?,?,?,?)').run(uuid(), id, user.id, decision, clean(motif) || null, now());
    db.prepare('UPDATE sessions SET status = ?, read_at = COALESCE(read_at, ?) WHERE id = ?').run(decision, now(), id);
    audit(db, user.id, 'seance.' + (decision === 'validee' ? 'validation' : 'renvoi'), 'session', id, { motif });
    return sessionView(db, id);
  });
}
