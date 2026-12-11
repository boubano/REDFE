// Base SQLite (node:sqlite) : schéma, verrous d'intégrité et journal d'audit chaîné.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { canonical, DEFAULT_PARAMS } from '../shared/domain.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  roles TEXT NOT NULL,              -- liste séparée par des virgules : instructeur, pilote, rdfe, rsc, admin
  qualifs TEXT NOT NULL DEFAULT '[]', -- [{ "q": "TRI" | "TRE" | "CEL", "helico": "H145 D3", "expiry": "2028-01-31" }]
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), mfa INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS params (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS annexes (
  code TEXT PRIMARY KEY, title TEXT NOT NULL, helico TEXT NOT NULL, nature TEXT NOT NULL CHECK (nature IN ('CHL','EHL','CEL'))
);
CREATE TABLE IF NOT EXISTS editions (
  id TEXT PRIMARY KEY, annexe_code TEXT NOT NULL REFERENCES annexes(code), numero TEXT NOT NULL, date TEXT,
  status TEXT NOT NULL CHECK (status IN ('brouillon','revue','approuvee','en_vigueur','archivee')),
  title TEXT NOT NULL, consignes TEXT NOT NULL DEFAULT '', columns TEXT NOT NULL, decisions TEXT NOT NULL,
  thresholds TEXT NOT NULL DEFAULT '{}', changes TEXT NOT NULL DEFAULT '[]',
  author_id TEXT, approver_id TEXT, approval_ref TEXT, source_sha256 TEXT,
  created_at TEXT NOT NULL, submitted_at TEXT, approved_at TEXT, in_force_at TEXT, archived_at TEXT,
  UNIQUE (annexe_code, numero)
);
-- Une seule édition en vigueur par annexe (F02).
CREATE UNIQUE INDEX IF NOT EXISTS one_in_force ON editions(annexe_code) WHERE status = 'en_vigueur';
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, edition_id TEXT NOT NULL REFERENCES editions(id), ord INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('section','subsection','item')), rubrique TEXT NOT NULL DEFAULT '',
  numero TEXT NOT NULL DEFAULT '', libelle TEXT NOT NULL, marks TEXT NOT NULL DEFAULT '{}',
  observation TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS items_ed ON items(edition_id, ord);
CREATE TABLE IF NOT EXISTS scenarios (
  id TEXT PRIMARY KEY, annexe_code TEXT NOT NULL REFERENCES annexes(code), helico TEXT NOT NULL,
  annee TEXT NOT NULL, cycle INTEGER NOT NULL, support TEXT NOT NULL, variante TEXT NOT NULL, numero TEXT NOT NULL,
  title TEXT NOT NULL, events TEXT NOT NULL, questions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('brouillon','revue','approuvee','en_vigueur','archivee')),
  author_id TEXT, approver_id TEXT, approval_ref TEXT, created_at TEXT NOT NULL, in_force_at TEXT, archived_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_scenario_in_force ON scenarios(annexe_code, annee, cycle, support, variante) WHERE status = 'en_vigueur';

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, numero TEXT UNIQUE, edition_id TEXT NOT NULL REFERENCES editions(id), scenario_id TEXT REFERENCES scenarios(id),
  pilot_id TEXT NOT NULL REFERENCES users(id), instructor_id TEXT NOT NULL REFERENCES users(id),
  nature TEXT NOT NULL, kind TEXT NOT NULL, variante TEXT NOT NULL, support TEXT NOT NULL, aircraft TEXT NOT NULL DEFAULT '',
  tcm TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, col TEXT NOT NULL,
  opening TEXT NOT NULL DEFAULT '{}', times TEXT NOT NULL DEFAULT '{}', prev_expiry TEXT, events TEXT NOT NULL DEFAULT '[]',
  result_final TEXT, result_justif TEXT, verdict TEXT, next_expiry TEXT,
  status TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0, content_hash TEXT, locked_at TEXT,
  sent_at TEXT, read_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, purged_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_pilot ON sessions(pilot_id);
CREATE INDEX IF NOT EXISTS sessions_instr ON sessions(instructor_id);
CREATE TABLE IF NOT EXISTS item_results (
  session_id TEXT NOT NULL REFERENCES sessions(id), item_id TEXT NOT NULL REFERENCES items(id),
  t1 TEXT, t2 TEXT, mode TEXT, obs TEXT, nr INTEGER NOT NULL DEFAULT 0, motif TEXT,
  PRIMARY KEY (session_id, item_id)
);
CREATE TABLE IF NOT EXISTS signatures (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), avenant_id TEXT,
  signer_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL CHECK (role IN ('instructeur','pilote')),
  image TEXT NOT NULL, signed_at TEXT NOT NULL, received_at TEXT NOT NULL, device TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL, content_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS avenants (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), numero INTEGER NOT NULL, author_id TEXT NOT NULL,
  text TEXT NOT NULL, changes TEXT NOT NULL DEFAULT '{}', content_hash TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS validations (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), rdfe_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('validee','renvoyee')), motif TEXT, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), version INTEGER NOT NULL,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (session_id, version)
);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY, session_id TEXT, document_id TEXT, recipients TEXT NOT NULL, cc TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'a_envoyer', attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT, message_id TEXT, created_at TEXT NOT NULL, sent_at TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL,
  object_type TEXT NOT NULL, object_id TEXT, details TEXT NOT NULL DEFAULT '{}', prev_hash TEXT NOT NULL, hash TEXT NOT NULL
);

-- T05 : journal non modifiable.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'journal d''audit non modifiable'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'journal d''audit non modifiable'); END;
-- T06 / F10 : fiche verrouillée après signature.
CREATE TRIGGER IF NOT EXISTS results_locked_ins BEFORE INSERT ON item_results
  WHEN (SELECT locked_at FROM sessions WHERE id = NEW.session_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'fiche verrouillée : correction par avenant uniquement'); END;
CREATE TRIGGER IF NOT EXISTS results_locked_upd BEFORE UPDATE ON item_results
  WHEN (SELECT locked_at FROM sessions WHERE id = OLD.session_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'fiche verrouillée : correction par avenant uniquement'); END;
CREATE TRIGGER IF NOT EXISTS results_locked_del BEFORE DELETE ON item_results
  WHEN (SELECT locked_at FROM sessions WHERE id = OLD.session_id) IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'fiche verrouillée : correction par avenant uniquement'); END;
CREATE TRIGGER IF NOT EXISTS session_locked BEFORE UPDATE ON sessions
  WHEN OLD.locked_at IS NOT NULL AND (
    NEW.edition_id IS NOT OLD.edition_id OR NEW.scenario_id IS NOT OLD.scenario_id OR NEW.pilot_id IS NOT OLD.pilot_id
    OR NEW.instructor_id IS NOT OLD.instructor_id OR NEW.nature IS NOT OLD.nature OR NEW.kind IS NOT OLD.kind
    OR NEW.variante IS NOT OLD.variante OR NEW.support IS NOT OLD.support OR NEW.aircraft IS NOT OLD.aircraft
    OR NEW.date IS NOT OLD.date OR NEW.col IS NOT OLD.col OR NEW.opening IS NOT OLD.opening OR NEW.times IS NOT OLD.times
    OR NEW.prev_expiry IS NOT OLD.prev_expiry OR NEW.events IS NOT OLD.events OR NEW.result_final IS NOT OLD.result_final
    OR NEW.result_justif IS NOT OLD.result_justif OR NEW.content_hash IS NOT OLD.content_hash OR NEW.locked_at IS NOT OLD.locked_at)
  BEGIN SELECT RAISE(ABORT, 'fiche verrouillée : correction par avenant uniquement'); END;
CREATE TRIGGER IF NOT EXISTS signatures_ro_upd BEFORE UPDATE ON signatures BEGIN SELECT RAISE(ABORT, 'signature non modifiable'); END;
CREATE TRIGGER IF NOT EXISTS avenants_ro_upd BEFORE UPDATE ON avenants BEGIN SELECT RAISE(ABORT, 'avenant non modifiable'); END;
CREATE TRIGGER IF NOT EXISTS documents_ro_upd BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT, 'document archivé non modifiable'); END;
-- Une édition n'est plus modifiable une fois soumise.
CREATE TRIGGER IF NOT EXISTS items_frozen_upd BEFORE UPDATE ON items
  WHEN (SELECT status FROM editions WHERE id = OLD.edition_id) <> 'brouillon'
  BEGIN SELECT RAISE(ABORT, 'édition figée'); END;
CREATE TRIGGER IF NOT EXISTS items_frozen_ins BEFORE INSERT ON items
  WHEN (SELECT status FROM editions WHERE id = NEW.edition_id) <> 'brouillon'
  BEGIN SELECT RAISE(ABORT, 'édition figée'); END;
`;

// Triggers de suppression : levés uniquement le temps d'une purge de conservation tracée (T07).
const DELETE_GUARDS = ['signatures', 'avenants', 'validations', 'documents', 'sessions'].map(t =>
  `CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, 'enregistrement conservé (ORO.MLR.115)'); END;`).join('\n');

export const now = () => new Date().toISOString();
export const uuid = () => randomUUID();
const sha = s => createHash('sha256').update(s).digest('hex');

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  db.exec(DELETE_GUARDS);
  db.deleteGuards = DELETE_GUARDS;
  for (const [k, v] of Object.entries(DEFAULT_PARAMS)) {
    db.prepare('INSERT OR IGNORE INTO params (key, value) VALUES (?, ?)').run(k, JSON.stringify(v));
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function getParams(db) {
  const p = { ...DEFAULT_PARAMS };
  for (const r of db.prepare('SELECT key, value FROM params').all()) p[r.key] = JSON.parse(r.value);
  return p;
}

/** Ajoute une entrée au journal chaîné : chaque empreinte couvre la précédente. */
export function audit(db, userId, action, objectType, objectId, details = {}) {
  const last = db.prepare('SELECT hash FROM audit ORDER BY seq DESC LIMIT 1').get();
  const prev = last ? last.hash : '0'.repeat(64);
  const at = now();
  const d = JSON.stringify(details);
  const hash = sha(prev + canonical({ at, userId, action, objectType, objectId, d }));
  db.prepare('INSERT INTO audit (at, user_id, action, object_type, object_id, details, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)')
    .run(at, userId ?? null, action, objectType, objectId ?? null, d, prev, hash);
}

export function verifyAudit(db) {
  let prev = '0'.repeat(64), n = 0;
  for (const r of db.prepare('SELECT * FROM audit ORDER BY seq').iterate()) {
    const h = sha(prev + canonical({ at: r.at, userId: r.user_id ?? undefined, action: r.action, objectType: r.object_type, objectId: r.object_id ?? undefined, d: r.details }));
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, brokenAt: r.seq, checked: n };
    prev = r.hash; n++;
  }
  return { ok: true, checked: n };
}

const LIFTED = ['results_locked_del', 'session_locked', 'signatures_no_delete', 'avenants_no_delete', 'validations_no_delete', 'documents_no_delete', 'sessions_no_delete'];
/** Purge de conservation (T07) : lève les verrous de suppression le temps d'une transaction tracée, puis les rétablit. */
export function withDeleteGuardsLifted(db, fn) {
  return tx(db, () => {
    for (const t of LIFTED) db.exec(`DROP TRIGGER IF EXISTS ${t}`);
    const r = fn();
    db.exec(SCHEMA.replace(/PRAGMA[^;]+;/g, ''));
    db.exec(DELETE_GUARDS);
    return r;
  });
}
