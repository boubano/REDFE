import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  nextExpiry, cycleYear, resolveColumn, parseGrille, stats, closureChecks, contentHash, canonical, OPENING_CHECKS, diffEditions,
} from '../shared/domain.js';

// Critère de recette lot 1 : 10 cas tests ORO.FC.230, dont dernier trimestre de validité.
const CASES = [
  // [date du contrôle, échéance précédente, échéance attendue, base]
  ['2027-01-15', null, '2027-07-31', 'controle'],                 // premier contrôle
  ['2027-08-31', null, '2028-02-29', 'controle'],                 // fin de mois, année bissextile
  ['2027-03-01', '2027-03-31', '2027-09-30', 'echeance_precedente'], // dernier mois de validité
  ['2027-01-01', '2027-03-31', '2027-09-30', 'echeance_precedente'], // 1er jour du dernier trimestre
  ['2026-12-31', '2027-03-31', '2027-06-30', 'controle'],         // la veille du dernier trimestre
  ['2026-11-20', '2027-01-31', '2027-07-31', 'echeance_precedente'], // trimestre à cheval sur l'année
  ['2026-10-31', '2027-01-31', '2027-04-30', 'controle'],         // juste avant, à cheval sur l'année
  ['2027-04-02', '2027-03-31', '2027-10-31', 'controle'],         // validité échue : repart du contrôle
  ['2027-05-10', '2027-06-30', '2027-12-31', 'echeance_precedente'],
  ['2027-09-15', '2027-11-30', '2028-05-31', 'echeance_precedente'],
  ['2027-08-31', '2027-11-30', '2028-02-29', 'controle'],         // début de mois-1 : hors fenêtre
  ['2027-12-15', '2028-02-29', '2028-08-31', 'echeance_precedente'],
];
for (const [d, p, exp, from] of CASES) {
  test(`ORO.FC.230 contrôle ${d}, échéance précédente ${p}`, () => {
    assert.deepEqual(nextExpiry(d, p), { expiry: exp, from });
  });
}

test('année du cycle déduite de la date', () => {
  assert.equal(cycleYear('2025-06-01'), 1);
  assert.equal(cycleYear('2026-06-01'), 2);
  assert.equal(cycleYear('2027-06-01'), 3);
  assert.equal(cycleYear('2028-01-10'), 1);
  assert.equal(cycleYear('2024-01-10'), 3);
});

const load = f => { const g = parseGrille(readFileSync(new URL('../seed/grilles/' + f, import.meta.url), 'utf8')); assert.deepEqual(g.errors, []); return g; };
const asEdition = g => ({ columns: g.meta.columns, items: g.items.map((it, i) => ({ ...it, id: 'i' + i })) });

test('import des grilles 2027 sans erreur', () => {
  const g = load('D.5.2.13_ed2.3.txt');
  assert.equal(g.meta.annexe, 'D.5.2.13');
  assert.equal(g.meta.columns.length, 7);
  assert.equal(g.items.filter(i => i.kind === 'item').length, 151);
  assert.equal(load('D.5.2.14_ed2.2.txt').items.filter(i => i.kind === 'item').length, 72);
});

test('import : erreurs détectées', () => {
  const g = parseGrille('@annexe X\n@titre T\n@nature CHL\n@edition 1\n@colonnes 1=A1\n1.1 | a | 2=M\n1.1 | b | 1=Z\n');
  assert.ok(g.errors.some(e => e.includes('colonne inconnue')));
  assert.ok(g.errors.some(e => e.includes('marque invalide')));
  assert.ok(g.errors.some(e => e.includes('double')));
});

test('colonne : année + Sim / Hel', () => {
  const e = asEdition(load('D.5.2.13_ed2.3.txt'));
  assert.equal(resolveColumn(e, '2027-02-01', 'FSTD (FFS H145)'), '3s');
  assert.equal(resolveColumn(e, '2027-02-01', 'Vol réel'), '3h');
  assert.equal(resolveColumn(asEdition(load('D.5.2.14_ed2.2.txt')), '2026-02-01', 'Vol réel'), '2');
  assert.equal(resolveColumn({ columns: [{ k: 'P' }, { k: 'I' }] }, '2027-01-01', 'Vol réel'), null);
});

function session(e, extra = {}) {
  return { id: 's1', nature: 'CHL', column: '3s', variante: 'VFR', date: '2027-02-01', results: {}, opening: Object.fromEntries(OPENING_CHECKS.map(([k]) => [k, true])), times: { vol: '1:30' }, ...extra };
}

test('signature impossible tant qu’un item M n’a ni résultat ni motif', () => {
  const e = asEdition(load('D.5.2.13_ed2.3.txt'));
  const s = session(e);
  const M = stats(e, s).required;
  assert.ok(M.length > 50);
  assert.ok(closureChecks(e, s, null).blocking.some(b => b.includes('item(s) M')));
  M.forEach(it => { s.results[it.id] = { t1: '+' }; });
  s.results[M[0].id] = { nr: true, motif: '' };
  assert.ok(closureChecks(e, s, null).blocking.some(b => b.includes('item(s) M')));
  s.results[M[0].id] = { nr: true, motif: 'Météo' };
  const c = closureChecks(e, s, null);
  assert.deepEqual(c.blocking, []);
  assert.equal(c.stats.verdict, 'Réussite');
  assert.equal(c.stats.notDone.length, 1);
});

test('verdict : partial pass et échec selon le seuil', () => {
  const e = asEdition(load('D.5.2.13_ed2.3.txt'));
  const s = session(e);
  const M = stats(e, s).required;
  M.forEach((it, k) => { s.results[it.id] = { t1: k < 3 ? '-' : '+' }; });
  assert.equal(stats(e, s).verdict, 'Partial pass');
  s.results[M[0].id].t2 = '+';
  assert.equal(stats(e, s).fails.length, 2);
  M.slice(0, 7).forEach(it => { s.results[it.id] = { t1: '-' }; });
  assert.equal(stats(e, s).verdict, 'Échec');
  assert.equal(stats(e, { ...s, nature: 'EHL' }).verdict, 'Vol complémentaire d’EHL');
});

test('NVIS : colonne N ajoutée et temps NVIS exigé', () => {
  const e = asEdition(load('D.5.2.13_ed2.3.txt'));
  const base = stats(e, session(e, { column: '3h' })).required.length;
  const s = session(e, { column: '3h', variante: 'NVIS' });
  assert.ok(stats(e, s).required.length >= base);
  const b = closureChecks(e, s, null).blocking;
  assert.ok(b.some(x => x.includes('NVIS')));
  assert.ok(b.some(x => x.includes('nuit')));
});

test('empreinte stable et sensible au contenu', async () => {
  const s = { id: 'a', results: { x: { t1: '+', obs: '' } }, times: { vol: '1:00' }, events: [2, 1] };
  const h1 = await contentHash(s);
  assert.equal(h1, await contentHash({ ...s, events: [1, 2], results: { x: { t1: '+' } } }));
  assert.notEqual(h1, await contentHash({ ...s, results: { x: { t1: '-' } } }));
  assert.equal(canonical({ b: 1, a: [1, { d: 2, c: '' }] }), '{"a":[1,{"d":2}],"b":1}');
});

test('comparaison de deux éditions', () => {
  const a = { items: [{ kind: 'item', numero: '1', libelle: 'A', marks: { 1: 'M' } }, { kind: 'item', numero: '2', libelle: 'B', marks: {} }] };
  const b = { items: [{ kind: 'item', numero: '1', libelle: 'A bis', marks: { 1: 'M' } }, { kind: 'item', numero: '3', libelle: 'C', marks: {} }] };
  const d = diffEditions(a, b);
  assert.deepEqual(d.map(x => x.type).sort(), ['ajout', 'modif', 'suppression']);
});
