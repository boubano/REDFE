// Recette lot 1 au niveau de l'API (serveur réel, base temporaire, mail en fichiers).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createApp, loadConfig } from '../server/app.js';
import { contentHash, OPENING_CHECKS, requiredItems } from '../shared/domain.js';
import { purgeExpired } from '../server/retention.js';

const dir = mkdtempSync(join(tmpdir(), 'echl-test-'));
const env = { ...process.env, DATA_DIR: dir, AUTH_MODE: 'dev', OUTBOX_INTERVAL_MS: '600000' };
const cfg = loadConfig(env);
let app, base;
const SIG = 'data:image/png;base64,' + readFileSync(new URL('../web/icon-192.png', import.meta.url)).toString('base64');

before(async () => {
  execFileSync(process.execPath, ['server/seed.js', '--demo'], { env, cwd: new URL('..', import.meta.url).pathname, stdio: 'ignore' });
  app = createApp(cfg);
  base = `http://localhost:${await app.start(0)}`;
});
after(async () => { await app.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login(userId) {
  const r = await fetch(base + '/auth/dev-login', { method: 'POST', headers: { 'x-echl': '1' }, body: JSON.stringify({ userId }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  return async (method, path, body, raw) => {
    const res = await fetch(base + path, { method, headers: { cookie, 'x-echl': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
}

let tre, tri, rdfe, p2, p3, ed13, ed14, sid, local;

test('connexions et bibliothèque', async () => {
  [tre, tri, rdfe, p2, p3] = await Promise.all(['u-tre', 'u-tri', 'u-rdfe', 'u-p2', 'u-p3'].map(login));
  const off = await tre('GET', '/api/library/offline');
  assert.equal(off.status, 200);
  ed13 = off.body.editions.find(e => e.annexe === 'D.5.2.13');
  ed14 = off.body.editions.find(e => e.annexe === 'D.5.2.14');
  assert.equal(ed13.items.filter(i => i.kind === 'item').length, 151);
  assert.equal(off.body.scenarios.length, 1);
});

test('habilitation : un TRI ne peut pas faire passer un CHL', async () => {
  const r = await tri('PUT', '/api/sessions/' + randomUUID(), { editionId: ed13.id, pilotId: 'u-p2', date: '2027-02-10', support: 'FSTD (FFS H145)', rev: 1 });
  assert.equal(r.status, 403);
  assert.match(r.body.error, /TRE/);
});

test('création et saisie d’un CHL (colonne déduite de la date et du support)', async () => {
  sid = randomUUID();
  local = { id: sid, editionId: ed13.id, scenarioId: null, pilotId: 'u-p2', instructorId: 'u-tre', nature: 'CHL', kind: 'CHL 1', variante: 'VFR', support: 'FSTD (FFS H145)', aircraft: 'FFS H145', date: '2027-02-10', prevExpiry: '2027-03-31', opening: {}, times: {}, events: [], results: {}, rev: 1 };
  const r = await tre('PUT', '/api/sessions/' + sid, local);
  assert.equal(r.status, 200);
  assert.equal(r.body.session.column, '3s');
  assert.match(r.body.session.numero, /^S-2027-\d{3}$/);
  local.column = '3s';
  // le pilote voit sa fiche, un autre pilote non
  assert.equal((await p2('GET', '/api/sessions/' + sid)).status, 200);
  assert.equal((await p3('GET', '/api/sessions/' + sid)).status, 404);
  assert.equal((await p3('GET', '/api/sessions')).body.length, 0);
});

test('signature refusée tant qu’un item M n’a ni résultat ni motif', async () => {
  local.opening = Object.fromEntries(OPENING_CHECKS.map(([k]) => [k, true]));
  local.times = { vol: '1:35', nuit: '' };
  const M = requiredItems(ed13, local);
  M.forEach((it, k) => { local.results[it.id] = k === 5 ? { t1: '-', t2: '+', obs: 'Repris en T2' } : { t1: '+' }; });
  local.results[M[0].id] = { nr: true, motif: '' };
  local.rev = 2;
  assert.equal((await tre('PUT', '/api/sessions/' + sid, local)).status, 200);
  const r = await tre('POST', `/api/sessions/${sid}/sign`, { role: 'instructeur', image: SIG, contentHash: await contentHash(local) });
  assert.equal(r.status, 422);
  assert.ok(r.body.blocking.some(b => b.includes('item(s) M')));
  local.results[M[0].id] = { nr: true, motif: 'Panne FSTD sur le module' };
  local.rev = 3;
  const put = await tre('PUT', '/api/sessions/' + sid, local);
  assert.equal(put.status, 200);
  assert.equal(await contentHash(put.body.session), await contentHash(local));
});

test('une ancienne révision rejouée ne remplace pas la saisie', async () => {
  const r = await tre('PUT', '/api/sessions/' + sid, { ...local, rev: 2, results: {} });
  assert.equal(r.body.stale, true);
  assert.ok(Object.keys(r.body.session.results).length > 50);
});

test('signature instructeur puis pilote, verrouillage, PDF archivé et mail RDFE', async () => {
  const h = await contentHash(local);
  const bad = await tre('POST', `/api/sessions/${sid}/sign`, { role: 'instructeur', image: SIG, contentHash: 'x' + h.slice(1) });
  assert.equal(bad.status, 409);
  assert.equal((await tre('POST', `/api/sessions/${sid}/sign`, { role: 'pilote', image: SIG })).status, 409); // pilote pas en premier
  const s1 = await tre('POST', `/api/sessions/${sid}/sign`, { role: 'instructeur', image: SIG, contentHash: h, device: 'test' });
  assert.equal(s1.status, 200);
  assert.equal(s1.body.status, 'attente_pilote');
  assert.equal(s1.body.nextExpiry, '2027-09-30'); // dernier trimestre de validité : depuis l'ancienne échéance
  // fiche verrouillée : la saisie est refusée par l'API…
  const w = await tre('PUT', '/api/sessions/' + sid, { ...local, rev: 9 });
  assert.equal(w.status, 409);
  // … et par la base elle-même
  assert.throws(() => app.db.prepare("UPDATE item_results SET t1 = '-' WHERE session_id = ?").run(sid), /verrouillée/);
  assert.throws(() => app.db.prepare("UPDATE sessions SET times = '{}' WHERE id = ?").run(sid), /verrouillée/);
  // signature à distance du pilote refusée par défaut (sur place obligatoire)
  assert.equal((await p2('POST', `/api/sessions/${sid}/sign`, { role: 'pilote', image: SIG })).status, 403);
  const s2 = await tre('POST', `/api/sessions/${sid}/sign`, { role: 'pilote', image: SIG, device: 'test' });
  assert.equal(s2.status, 200);
  assert.equal(s2.body.documents.length, 1);
  const t0 = Date.now();
  await app.processOutbox();
  assert.ok(Date.now() - t0 < 5 * 60e3);
  const emls = readdirSync(join(dir, 'outbox'));
  assert.equal(emls.length, 1);
  const eml = readFileSync(join(dir, 'outbox', emls[0]), 'utf8');
  assert.match(eml, /To: rdfe@saf-helicopteres\.example/);
  assert.match(eml, /Cc: tre@saf-helicopteres\.example, pilote2@saf-helicopteres\.example/);
  assert.match(eml, /application\/pdf/);
  const s = await rdfe('GET', '/api/sessions/' + sid);
  assert.equal(s.body.status, 'envoyee');
  assert.ok(s.body.readAt, 'accusé de lecture RDFE');
});

test('empreinte du PDF vérifiable, PDF modifié détecté', async () => {
  const pdf = await rdfe('GET', `/api/sessions/${sid}/pdf/1`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  const v = await rdfe('GET', `/api/sessions/${sid}/verify`);
  assert.equal(v.body.ok, true);
  const sha = createHash('sha256').update(pdf.body).digest('hex');
  assert.equal(v.body.documents[0].stored, sha);
  const m = await rdfe('POST', '/api/verify-pdf', pdf.body, true);
  assert.equal(m.body.match.numero, s_numero());
  const altered = Buffer.concat([pdf.body, Buffer.from('%')]);
  assert.equal((await rdfe('POST', '/api/verify-pdf', altered, true)).body.match, null);
  writeFileSync(join(dir, 'pdf-test.pdf'), pdf.body);
});
function s_numero() { return app.db.prepare('SELECT numero FROM sessions WHERE id = ?').get(sid).numero; }

test('renvoi RDFE motivé, avenant tracé et re-signé, nouvelle version', async () => {
  assert.equal((await rdfe('POST', `/api/sessions/${sid}/validate`, { decision: 'renvoyee' })).status, 422);
  assert.equal((await tre('POST', `/api/sessions/${sid}/validate`, { decision: 'validee' })).status, 403);
  const r = await rdfe('POST', `/api/sessions/${sid}/validate`, { decision: 'renvoyee', motif: 'Observation manquante sur l’item en échec' });
  assert.equal(r.body.status, 'renvoyee');
  const itemId = Object.keys(local.results)[5];
  const av = await tre('POST', `/api/sessions/${sid}/avenants`, { text: 'Ajout de l’observation demandée', changes: { [itemId]: { obs: 'Seuil vitesse dépassé en T1, repris correctement en T2' } }, image: SIG });
  assert.equal(av.status, 200);
  assert.equal(av.body.avenants.length, 1);
  assert.equal(av.body.documents.length, 2);
  // la fiche initiale n'est pas réécrite
  assert.equal(av.body.results[itemId].obs, 'Repris en T2');
  const ok = await rdfe('POST', `/api/sessions/${sid}/validate`, { decision: 'validee' });
  assert.equal(ok.body.status, 'validee');
});

test('édition archivée : séance impossible ; une seule édition en vigueur', async () => {
  const txt = readFileSync(new URL('../seed/grilles/D.5.2.14_ed2.2.txt', import.meta.url), 'utf8').replace('@edition 2.2', '@edition 2.3').replace('1.2 | Calcul', '1.2 | Calcul révisé');
  const imp = await rdfe('POST', '/api/editions/import', txt, true);
  assert.equal(imp.status, 201);
  const id = imp.body.id;
  assert.equal((await rdfe('POST', `/api/editions/${id}/transition`, { to: 'en_vigueur' })).status, 409);
  await rdfe('POST', `/api/editions/${id}/transition`, { to: 'revue' });
  assert.equal((await rdfe('POST', `/api/editions/${id}/transition`, { to: 'approuvee' })).status, 422); // référence d'approbation exigée
  await rdfe('POST', `/api/editions/${id}/transition`, { to: 'approuvee', approvalRef: 'Amendement Manex D n° 42', date: '2027-03-01' });
  const diff = await rdfe('GET', `/api/editions/${id}/diff/${ed14.id}`);
  assert.equal(diff.body.changes.length, 1);
  assert.equal((await rdfe('POST', `/api/editions/${id}/transition`, { to: 'en_vigueur' })).status, 200);
  const lib = await rdfe('GET', '/api/library');
  const eds = lib.body.annexes.find(a => a.code === 'D.5.2.14').editions;
  assert.deepEqual(eds.map(e => e.status).sort(), ['archivee', 'en_vigueur']);
  const r = await tri('PUT', '/api/sessions/' + randomUUID(), { editionId: ed14.id, pilotId: 'u-p3', date: '2027-04-10', support: 'Vol réel', rev: 1 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /non en vigueur/);
  assert.throws(() => app.db.prepare("UPDATE items SET libelle = 'x' WHERE edition_id = ?").run(id), /figée/);
});

test('journal d’audit chaîné et non modifiable', async () => {
  const a = await rdfe('GET', '/api/audit');
  assert.equal(a.body.integrity.ok, true);
  assert.ok(a.body.entries.some(e => e.action === 'seance.signature_pilote'));
  assert.throws(() => app.db.prepare('UPDATE audit SET action = ? WHERE seq = 1').run('x'), /non modifiable/);
  assert.throws(() => app.db.prepare('DELETE FROM audit').run(), /non modifiable/);
  assert.throws(() => app.db.prepare('DELETE FROM signatures').run(), /conservé/);
});

test('tableau de bord et export CSV', async () => {
  const d = await rdfe('GET', '/api/dashboard');
  assert.equal(d.status, 200);
  assert.equal(d.body.notDone.length, 1);
  assert.equal(d.body.coverage[0].annexe, 'D.5.2.13');
  const csv = await rdfe('GET', '/api/export.csv');
  assert.match(csv.body.toString(), /S-2027-/);
  assert.equal((await tre('GET', '/api/dashboard')).status, 403);
});

test('conservation : purge tracée au-delà de la durée', async () => {
  const purged = purgeExpired(app.db, cfg, '2033-01-01');
  assert.equal(purged.length, 1);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM item_results WHERE session_id = ?').get(sid).n, 0);
  const triggers = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map(t => t.name);
  for (const t of ['signatures_no_delete', 'sessions_no_delete', 'session_locked', 'results_locked_del']) assert.ok(triggers.includes(t), t); // verrous rétablis
  const a = await rdfe('GET', '/api/audit');
  assert.ok(a.body.entries.some(e => e.action === 'conservation.purge'));
  assert.equal(a.body.integrity.ok, true);
});
