// Sauvegarde quotidienne (T04) et test de restauration trimestriel.
//   node server/backup.js                 copie cohérente de la base + archives PDF dans BACKUP_DIR
//   node server/backup.js --test-restore  restaure la dernière sauvegarde dans un dossier temporaire et la vérifie
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from './app.js';
import { audit, openDb, verifyAudit } from './db.js';

const cfg = loadConfig();
const dir = resolve(process.env.BACKUP_DIR || join(cfg.dataDir, '..', 'backups'));
mkdirSync(dir, { recursive: true });

if (process.argv.includes('--test-restore')) {
  const last = readdirSync(dir).filter(d => /^echl-\d/.test(d)).sort().pop();
  if (!last) { console.error('Aucune sauvegarde'); process.exit(1); }
  const tmp = mkdtempSync(join(tmpdir(), 'echl-restore-'));
  cpSync(join(dir, last), tmp, { recursive: true });
  const db = new DatabaseSync(join(tmp, 'echl.sqlite'));
  const integrity = db.prepare('PRAGMA integrity_check').get();
  const chain = verifyAudit(db);
  let bad = 0, n = 0;
  for (const d of db.prepare('SELECT path, sha256 FROM documents').all()) {
    n++;
    try { if (createHash('sha256').update(readFileSync(join(tmp, d.path))).digest('hex') !== d.sha256) bad++; } catch { bad++; }
  }
  const counts = db.prepare('SELECT (SELECT COUNT(*) FROM sessions) s, (SELECT COUNT(*) FROM editions) e, (SELECT COUNT(*) FROM audit) a').get();
  db.close(); rmSync(tmp, { recursive: true, force: true });
  const ok = Object.values(integrity)[0] === 'ok' && chain.ok && bad === 0;
  const live = openDb(cfg.dbFile);
  audit(live, null, 'sauvegarde.test_restauration', 'backup', last, { ok, integrity: Object.values(integrity)[0], journal: chain, documents: n, documents_ko: bad, ...counts });
  live.close();
  console.log(JSON.stringify({ sauvegarde: last, ok, integrity: Object.values(integrity)[0], journal: chain, documents: n, documents_ko: bad, ...counts }, null, 2));
  process.exit(ok ? 0 : 2);
} else {
  const name = 'echl-' + new Date().toISOString().replace(/[:.]/g, '-');
  const out = join(dir, name);
  mkdirSync(out);
  const db = openDb(cfg.dbFile);
  db.exec(`VACUUM INTO '${join(out, 'echl.sqlite').replace(/'/g, "''")}'`);
  try { cpSync(join(cfg.dataDir, 'archives'), join(out, 'archives'), { recursive: true }); } catch { /* pas encore d'archive */ }
  audit(db, null, 'sauvegarde', 'backup', name, { dossier: out });
  db.close();
  const keep = Number(process.env.BACKUP_KEEP || 35);
  readdirSync(dir).filter(d => /^echl-\d/.test(d)).sort().slice(0, -keep).forEach(d => rmSync(join(dir, d), { recursive: true, force: true }));
  console.log('Sauvegarde écrite :', out);
}
