// Conservation (T07, ORO.MLR.115) : purge tracée des fiches au-delà de la durée paramétrée.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { audit, getParams, withDeleteGuardsLifted } from './db.js';

export function purgeExpired(db, cfg, today = new Date().toISOString().slice(0, 10)) {
  const years = getParams(db).retentionYears;
  const limit = `${Number(today.slice(0, 4)) - years}${today.slice(4)}`;
  const rows = db.prepare("SELECT id, numero, date FROM sessions WHERE purged_at IS NULL AND status = 'validee' AND date < ?").all(limit);
  if (!rows.length) return [];
  return withDeleteGuardsLifted(db, () => {
    for (const s of rows) {
      const docs = db.prepare('SELECT path FROM documents WHERE session_id = ?').all(s.id);
      for (const t of ['item_results', 'signatures', 'avenants', 'validations', 'documents', 'outbox']) db.prepare(`DELETE FROM ${t} WHERE session_id = ?`).run(s.id);
      db.prepare("UPDATE sessions SET opening = '{}', times = '{}', events = '[]', result_justif = NULL, aircraft = '', tcm = '', purged_at = ? WHERE id = ?").run(new Date().toISOString(), s.id);
      for (const d of docs) rmSync(join(cfg.dataDir, d.path), { force: true });
      audit(db, null, 'conservation.purge', 'session', s.id, { numero: s.numero, date: s.date, duree_ans: years, documents: docs.length });
    }
    return rows.map(r => r.numero);
  });
}
