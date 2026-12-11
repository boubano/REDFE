// Parcours complet dans Chromium : séance saisie et signée hors connexion, synchronisation, renvoi, avenant, validation.
// Prérequis : serveur lancé en AUTH_MODE=dev avec `npm run seed -- --demo`. Usage : node test/e2e.mjs [url] [dossier-captures]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.argv[2] || 'http://localhost:8080';
const SHOTS = process.argv[3] || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const errors = [];
const ok = (c, m) => { if (!c) throw new Error('ÉCHEC : ' + m); console.log('✓', m); };

const browser = await chromium.launch();
async function ctx(userLabel, opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, ...opts });
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(userLabel + ' : ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(m.text())) errors.push(userLabel + ' : ' + m.text()); });
  p.on('dialog', d => d.accept());
  await p.goto(BASE);
  await p.getByRole('button', { name: new RegExp(userLabel) }).click();
  await p.waitForSelector('#nav button');
  return { c, p };
}
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false }); };
async function sign(p, id) {
  await p.locator('#' + id).scrollIntoViewIfNeeded();
  const box = await p.locator('#' + id).boundingBox();
  await p.mouse.move(box.x + 30, box.y + 100); await p.mouse.down();
  for (let i = 0; i < 30; i++) await p.mouse.move(box.x + 30 + i * 12, box.y + 100 + Math.sin(i / 2) * 40);
  await p.mouse.up();
}

// ------------------------------------------------------------ instructeur
const { c: ci, p } = await ctx('TRI exemple');
await p.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller !== undefined);
await shot(p, '01-seances');
await p.getByRole('link', { name: 'Nouvelle séance' }).click();
await p.selectOption('#nPil', { label: 'Pilote exemple 1' });
await p.selectOption('#nEd', await p.locator('#nEd option', { hasText: 'D.5.2.14' }).getAttribute('value'));
await p.fill('#nDate', '2027-01-15'); await p.dispatchEvent('#nDate', 'change');
await p.fill('#nAc', 'F-HXXX');
ok((await p.textContent('#nInfo')).includes('A3') && (await p.textContent('#nInfo')).includes('Scénario EHL AW109'), 'année A3 et scénario déduits de la date');
await shot(p, '02-nouvelle-seance');
await p.getByRole('button', { name: 'Ouvrir la séance' }).click();
await p.waitForSelector('#gridBody');
const sid = p.url().split('/seance/')[1];
for (const cb of await p.locator('[data-ch="opening"]').all()) await cb.check();

// Coupure réseau réelle
await ci.setOffline(true);
await p.waitForFunction(() => document.querySelector('#netTxt').textContent.startsWith('Hors ligne'));
ok(true, 'passage hors connexion détecté');
for (const cb of await p.locator('[data-ch="ev"]').all()) await cb.check();
await p.check('[data-ch="onlyM"]');
// Items M restants : « + » en T1
for (;;) {
  const btn = p.locator('#gridBody tr.m').filter({ hasNot: p.locator('button.on') }).first().locator('[data-t="t1"][data-v="+"]');
  if (!(await btn.count())) break;
  await btn.click();
}
// Un échec repris en T2 et une observation
const r = p.locator('#gridBody tr.m').nth(3);
await r.locator('[data-t="t1"][data-v="-"]').click();
await p.locator('#gridBody tr.m').nth(3).locator('[data-t="t2"][data-v="+"]').click();
await p.locator('#gridBody tr.m').nth(3).locator('[data-ch="obs"]').fill('Repris correctement en T2');
await p.waitForTimeout(600);
await shot(p, '03-grille-hors-ligne');
const prog1 = await p.textContent('#prog .meta');

// Rechargement complet hors connexion : l'application s'ouvre depuis la tablette
const t0 = Date.now();
await p.reload();
await p.waitForSelector('#gridBody');
const openMs = Date.now() - t0;
ok(openMs < 2000, `séance rouverte hors connexion en ${openMs} ms (< 2 s)`);
ok((await p.textContent('#prog .meta')) === prog1, 'saisie intacte après rechargement hors connexion : ' + prog1);
ok((await p.locator('[data-ch="obs"]').evaluateAll(els => els.some(e => e.value === 'Repris correctement en T2'))), 'observation conservée');

// Clôture et signatures hors connexion
await p.getByRole('link', { name: 'Clôturer' }).click();
await p.waitForSelector('[data-ch="time"]');
ok(await p.locator('text=Temps de vol / séance non renseigné').count() > 0, 'clôture bloquée sans temps de vol');
await p.fill('[data-ch="time"][data-k="vol"]', '1:20'); await p.press('[data-ch="time"][data-k="vol"]', 'Tab');
await p.waitForTimeout(150);
ok(await p.locator('text=Temps de nuit requis').count() > 0, 'temps de nuit exigé (scénario de nuit)');
await p.fill('[data-ch="time"][data-k="nuit"]', '0:40'); await p.press('[data-ch="time"][data-k="nuit"]', 'Tab');
await p.waitForTimeout(150);
await shot(p, '04-cloture');
await p.getByRole('link', { name: 'Signatures' }).click();
await p.waitForSelector('#pad-instructeur');
await sign(p, 'pad-instructeur');
await p.getByRole('button', { name: 'Signer et verrouiller' }).click();
await p.waitForSelector('text=en attente de synchronisation');
await p.waitForSelector('#pad-pilote:not([style])');
await sign(p, 'pad-pilote');
await shot(p, '05-signatures');
await p.getByRole('button', { name: 'Signer', exact: true }).click();
await p.waitForSelector('.timeline');
ok((await p.textContent('.banner')).includes('opération(s) enregistrée(s) sur la tablette'), 'fiche signée hors connexion, en attente de synchronisation');

// Retour du réseau
await ci.setOffline(false);
await p.waitForFunction(() => document.querySelector('#netTxt').textContent === 'En ligne', null, { timeout: 15000 });
await p.waitForTimeout(500);
await p.goto(`${BASE}/#/seance/${sid}`);
await p.waitForFunction(() => /Envoyée au RDFE par mail/.test(document.querySelector('.timeline')?.textContent || ''), null, { timeout: 20000 });
ok(true, 'synchronisation, PDF archivé et mail envoyé au RDFE');
await shot(p, '06-fiche-envoyee');

// ------------------------------------------------------------ RDFE
const { c: cr, p: pr } = await ctx('RDFE exemple');
await pr.waitForSelector('.kpis');
await shot(pr, '07-rdfe-a-valider');
await pr.fill(`#mot-${sid}`, 'Préciser le mode de réalisation des items sol');
await pr.locator(`[data-act="renvoyer"][data-id="${sid}"]`).click();
await pr.waitForSelector('text=Aucune fiche en attente.');
ok(true, 'fiche renvoyée avec motif');

// ------------------------------------------------------------ avenant
await p.goto(`${BASE}/#/seances`); await p.goto(`${BASE}/#/seance/${sid}`);
await p.waitForSelector('#avText');
await p.fill('#avText', 'Items 4.13 et 4.11 réalisés au sol (briefing et questions).');
await p.selectOption('#avItem', { index: 3 });
await p.fill('#avObs', 'Mode sol précisé');
await p.click('[data-act="avadd"]');
await sign(p, 'pad-avenant');
await p.click('[data-act="avsign"]');
await p.waitForFunction(() => /PDF archivé \(v2\)/.test(document.querySelector('.timeline')?.textContent || ''), null, { timeout: 20000 });
ok(true, 'avenant signé, fiche v2 archivée');
await shot(p, '08-avenant');

await pr.goto(`${BASE}/#/seance/${sid}`);
await pr.waitForSelector('[data-act="valider"]');
await shot(pr, '09-rdfe-fiche');
await pr.click('[data-act="valider"]');
await pr.waitForFunction(() => /Validée le/.test(document.querySelector('.timeline')?.textContent || ''));
ok(true, 'fiche validée par le RDFE');
await pr.click('[data-act="verify"]');
await pr.waitForSelector('text=empreinte conforme');
ok(true, 'empreinte des PDF vérifiée');
await pr.goto(`${BASE}/#/tableau`); await pr.waitForSelector('.kpis');
await shot(pr, '10-tableau-de-bord');
await pr.goto(`${BASE}/#/biblio`); await pr.waitForSelector('table');
await shot(pr, '11-bibliotheque');
await pr.goto(`${BASE}/#/audit`); await pr.waitForSelector('text=chaîne intègre');
ok(true, 'journal d’audit intègre');

// ------------------------------------------------------------ tablette
const { c: ct, p: pt } = await ctx('TRI exemple', { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: false });
await pt.goto(`${BASE}/#/seances`); await pt.waitForSelector('.list');
await shot(pt, '12-tablette-seances');

ok(errors.length === 0, 'aucune erreur JavaScript' + (errors.length ? ' : ' + errors.join(' | ') : ''));
await browser.close();
