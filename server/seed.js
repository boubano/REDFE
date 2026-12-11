// Initialisation de la base.
//   node server/seed.js --admin prenom.nom@saf-helicopteres.fr "Prénom Nom"   premier administrateur (production)
//   node server/seed.js --demo                                               comptes fictifs + grilles et scénario de la maquette
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './app.js';
import { audit, now, openDb, uuid } from './db.js';
import { importEdition, importScenario, transitionEdition, transitionScenario } from './library.js';

const cfg = loadConfig();
const db = openDb(cfg.dbFile);
const args = process.argv.slice(2);
const SEED = new URL('../seed/', import.meta.url).pathname;

function user(id, name, email, roles, qualifs = []) {
  db.prepare('INSERT OR IGNORE INTO users (id, email, name, roles, qualifs, active, created_at) VALUES (?,?,?,?,?,1,?)')
    .run(id, email, name, roles.join(','), JSON.stringify(qualifs), now());
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

if (args[0] === '--admin') {
  const [, email, name] = args;
  if (!email || !name) { console.error('Usage : --admin adresse "Nom"'); process.exit(1); }
  const u = user(uuid(), name, email, ['admin']);
  audit(db, null, 'utilisateur.creation', 'user', u.id, { roles: ['admin'], via: 'seed' });
  console.log('Administrateur créé :', email);
} else if (args[0] === '--demo') {
  const D = '@saf-helicopteres.example', exp = '2028-12-31';
  const admin = user('u-admin', 'Administrateur exemple', 'admin' + D, ['admin']);
  const rdfe = user('u-rdfe', 'RDFE exemple', 'rdfe' + D, ['rdfe']);
  user('u-rsc', 'RSC exemple', 'rsc' + D, ['rsc']);
  user('u-tri', 'TRI exemple', 'tri' + D, ['instructeur'], [{ q: 'TRI', helico: 'AW109 Trekker', expiry: exp }, { q: 'TRI', helico: 'H145 D3', expiry: exp }]);
  user('u-tre', 'TRE exemple', 'tre' + D, ['instructeur'], [{ q: 'TRE', helico: 'H145 D3', expiry: exp }, { q: 'TRI', helico: 'H145 D3', expiry: exp }, { q: 'TRI', helico: 'AW109 Trekker', expiry: exp }]);
  for (let i = 1; i <= 4; i++) user('u-p' + i, `Pilote exemple ${i}`, `pilote${i}${D}`, ['pilote']);
  db.prepare('UPDATE params SET value = ? WHERE key = ?').run(JSON.stringify('rdfe' + D), 'rdfeEmail');
  if (!db.prepare('SELECT 1 FROM editions').get()) {
    const dir = join(SEED, 'grilles');
    for (const f of readdirSync(dir).filter(f => f.endsWith('.txt')).sort()) {
      const e = importEdition(db, admin, readFileSync(join(dir, f), 'utf8'));
      transitionEdition(db, rdfe, e.id, { to: 'revue' });
      transitionEdition(db, rdfe, e.id, { to: 'approuvee', approvalRef: 'DÉMO – référence d’approbation à saisir', date: '2026-12-01' });
      transitionEdition(db, rdfe, e.id, { to: 'en_vigueur' });
      console.log('Édition en vigueur :', e.annexe, e.numero);
    }
    for (const f of readdirSync(join(SEED, 'scenarios'))) {
      const s = importScenario(db, admin, JSON.parse(readFileSync(join(SEED, 'scenarios', f), 'utf8')));
      transitionScenario(db, rdfe, s.id, { to: 'revue' });
      transitionScenario(db, rdfe, s.id, { to: 'approuvee', approvalRef: 'DÉMO' });
      transitionScenario(db, rdfe, s.id, { to: 'en_vigueur' });
      console.log('Scénario en vigueur :', s.title);
    }
  }
  console.log('Données de démonstration prêtes (comptes fictifs, AUTH_MODE=dev).');
} else {
  console.log('Usage : node server/seed.js --admin adresse "Nom" | --demo');
}
db.close();
