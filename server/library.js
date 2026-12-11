// Bibliothèque des annexes et scénarios : import, cycle de vie des éditions (F01, F02, F03).
import { createHash } from 'node:crypto';
import { parseGrille, ED_NEXT, diffEditions } from '../shared/domain.js';
import { audit, now, tx, uuid } from './db.js';
import { HttpError } from './http.js';

const J = s => JSON.parse(s);

export function editionRow(r) {
  return r && {
    id: r.id, annexe: r.annexe_code, numero: r.numero, date: r.date, status: r.status, title: r.title,
    consignes: r.consignes, columns: J(r.columns), decisions: J(r.decisions), thresholds: J(r.thresholds),
    changes: J(r.changes), authorId: r.author_id, approverId: r.approver_id, approvalRef: r.approval_ref,
    createdAt: r.created_at, submittedAt: r.submitted_at, approvedAt: r.approved_at, inForceAt: r.in_force_at, archivedAt: r.archived_at,
  };
}

export function getEdition(db, id, withItems = true) {
  const e = editionRow(db.prepare('SELECT * FROM editions WHERE id = ?').get(id));
  if (!e) throw new HttpError(404, 'Édition introuvable');
  const a = db.prepare('SELECT * FROM annexes WHERE code = ?').get(e.annexe);
  Object.assign(e, { nature: a.nature, helico: a.helico, annexeTitle: a.title });
  if (withItems) e.items = db.prepare('SELECT * FROM items WHERE edition_id = ? ORDER BY ord').all(id)
    .map(i => ({ id: i.id, ord: i.ord, kind: i.kind, rubrique: i.rubrique, numero: i.numero, libelle: i.libelle, marks: J(i.marks), observation: i.observation, mode: i.mode }));
  return e;
}

export function scenarioRow(r) {
  return r && {
    id: r.id, annexe: r.annexe_code, helico: r.helico, annee: r.annee, cycle: r.cycle, support: r.support, variante: r.variante,
    numero: r.numero, title: r.title, events: J(r.events), questions: J(r.questions), status: r.status,
    approvalRef: r.approval_ref, inForceAt: r.in_force_at,
  };
}

export function importEdition(db, user, text) {
  const { meta, items, errors } = parseGrille(text);
  if (errors.length) throw new HttpError(422, 'Grille invalide', { errors });
  return tx(db, () => {
    const a = db.prepare('SELECT * FROM annexes WHERE code = ?').get(meta.annexe);
    if (!a) db.prepare('INSERT INTO annexes (code, title, helico, nature) VALUES (?,?,?,?)').run(meta.annexe, meta.titre, meta.helico || '', meta.nature);
    else if (a.nature !== meta.nature) throw new HttpError(422, `Nature ${meta.nature} différente de celle de l’annexe (${a.nature})`);
    if (db.prepare('SELECT 1 FROM editions WHERE annexe_code = ? AND numero = ?').get(meta.annexe, meta.edition))
      throw new HttpError(409, `L’édition ${meta.edition} de ${meta.annexe} existe déjà`);
    const id = uuid();
    const thresholds = Number.isFinite(meta.partialPassMax) ? { partialPassMax: meta.partialPassMax } : {};
    db.prepare(`INSERT INTO editions (id, annexe_code, numero, date, status, title, consignes, columns, decisions, thresholds, changes, author_id, source_sha256, created_at)
      VALUES (?,?,?,?, 'brouillon', ?,?,?,?,?,?,?,?,?)`).run(id, meta.annexe, meta.edition, meta.date || null, meta.titre, meta.consignes || '',
      JSON.stringify(meta.columns), JSON.stringify(meta.decisions || ['+', '-']), JSON.stringify(thresholds),
      JSON.stringify(meta.modifications.map(m => ({ edition: meta.edition, text: m }))), user.id,
      createHash('sha256').update(text).digest('hex'), now());
    const ins = db.prepare('INSERT INTO items (id, edition_id, ord, kind, rubrique, numero, libelle, marks, observation, mode) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (const it of items) ins.run(uuid(), id, it.ord, it.kind, it.rubrique, it.numero, it.libelle, JSON.stringify(it.marks), it.observation, it.mode);
    audit(db, user.id, 'edition.import', 'edition', id, { annexe: meta.annexe, numero: meta.edition, items: items.length });
    return getEdition(db, id, false);
  });
}

/** brouillon → revue → approuvée → en vigueur (l'ancienne passe en archivée). */
export function transitionEdition(db, user, id, { to, approvalRef, date }) {
  return tx(db, () => {
    const e = editionRow(db.prepare('SELECT * FROM editions WHERE id = ?').get(id));
    if (!e) throw new HttpError(404, 'Édition introuvable');
    if (to === 'brouillon' && e.status === 'revue') { // renvoi en rédaction
      db.prepare("UPDATE editions SET status = 'brouillon', submitted_at = NULL WHERE id = ?").run(id);
    } else if (to === 'archivee' && ['brouillon', 'revue', 'approuvee'].includes(e.status)) {
      db.prepare("UPDATE editions SET status = 'archivee', archived_at = ? WHERE id = ?").run(now(), id);
    } else {
      if (ED_NEXT[e.status] !== to) throw new HttpError(409, `Transition ${e.status} → ${to} impossible`);
      if (to === 'revue') db.prepare("UPDATE editions SET status = 'revue', submitted_at = ? WHERE id = ?").run(now(), id);
      if (to === 'approuvee') {
        // L'application enregistre l'approbation obtenue par le circuit d'amendement ; elle n'approuve rien seule.
        if (!String(approvalRef || '').trim()) throw new HttpError(422, 'Référence de l’approbation (circuit d’amendement Manex D) obligatoire');
        const d = date || e.date;
        if (!d) throw new HttpError(422, 'Date de l’édition obligatoire');
        db.prepare("UPDATE editions SET status = 'approuvee', approver_id = ?, approval_ref = ?, approved_at = ?, date = ? WHERE id = ?").run(user.id, approvalRef.trim(), now(), d, id);
      }
      if (to === 'en_vigueur') {
        const old = db.prepare("SELECT id FROM editions WHERE annexe_code = ? AND status = 'en_vigueur'").get(e.annexe);
        if (old) {
          db.prepare("UPDATE editions SET status = 'archivee', archived_at = ? WHERE id = ?").run(now(), old.id);
          audit(db, user.id, 'edition.archivee', 'edition', old.id, { remplacee_par: id });
        }
        db.prepare("UPDATE editions SET status = 'en_vigueur', in_force_at = ? WHERE id = ?").run(now(), id);
      }
    }
    audit(db, user.id, 'edition.' + to, 'edition', id, { annexe: e.annexe, numero: e.numero, de: e.status, approvalRef });
    return getEdition(db, id, false);
  });
}

export function importScenario(db, user, s) {
  const errors = [];
  for (const k of ['annexe', 'titre', 'edition', 'annee', 'cycle', 'support', 'variante']) if (!s[k]) errors.push(`champ ${k} manquant`);
  if (!Array.isArray(s.evenements) || !s.evenements.length) errors.push('aucun événement');
  if (!['VFR', 'IFR', 'NVIS', 'HHO', 'SPO'].includes(s.variante)) errors.push('variante inconnue');
  if (errors.length) throw new HttpError(422, 'Scénario invalide', { errors });
  const a = db.prepare('SELECT * FROM annexes WHERE code = ?').get(s.annexe);
  if (!a) throw new HttpError(422, `Annexe ${s.annexe} inconnue : importer la grille d’abord`);
  // Les items rattachés doivent exister dans l'édition la plus récente de l'annexe.
  const ed = db.prepare("SELECT id FROM editions WHERE annexe_code = ? AND status <> 'archivee' ORDER BY created_at DESC LIMIT 1").get(s.annexe);
  if (ed) {
    const nums = new Set(db.prepare("SELECT numero FROM items WHERE edition_id = ? AND kind = 'item'").all(ed.id).map(r => r.numero));
    s.evenements.forEach((e, k) => (e.items || []).forEach(n => { if (!nums.has(n)) errors.push(`événement ${k + 1} : item ${n} absent de la grille`); }));
    if (errors.length) throw new HttpError(422, 'Scénario invalide', { errors });
  }
  return tx(db, () => {
    const id = uuid();
    const events = s.evenements.map(e => ({ temps: e.temps || '', nuit: !!e.nuit, phase: e.phase || '', position: e.position || '', actions: e.actions || '', items: e.items || [], conseils: e.conseils || '' }));
    db.prepare(`INSERT INTO scenarios (id, annexe_code, helico, annee, cycle, support, variante, numero, title, events, questions, status, author_id, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?, 'brouillon', ?, ?)`).run(id, s.annexe, s.helico || a.helico, s.annee, Number(s.cycle), s.support, s.variante,
      String(s.edition), s.titre, JSON.stringify(events), JSON.stringify(s.questions || []), user.id, now());
    audit(db, user.id, 'scenario.import', 'scenario', id, { annexe: s.annexe, titre: s.titre });
    return scenarioRow(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id));
  });
}

export function transitionScenario(db, user, id, { to, approvalRef }) {
  return tx(db, () => {
    const s = db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id);
    if (!s) throw new HttpError(404, 'Scénario introuvable');
    if (ED_NEXT[s.status] !== to) throw new HttpError(409, `Transition ${s.status} → ${to} impossible`);
    if (to === 'approuvee') {
      if (!String(approvalRef || '').trim()) throw new HttpError(422, 'Référence de l’approbation obligatoire');
      db.prepare("UPDATE scenarios SET status = 'approuvee', approver_id = ?, approval_ref = ? WHERE id = ?").run(user.id, approvalRef.trim(), id);
    } else if (to === 'en_vigueur') {
      const old = db.prepare("SELECT id FROM scenarios WHERE annexe_code = ? AND annee = ? AND cycle = ? AND support = ? AND variante = ? AND status = 'en_vigueur'")
        .get(s.annexe_code, s.annee, s.cycle, s.support, s.variante);
      if (old) db.prepare("UPDATE scenarios SET status = 'archivee', archived_at = ? WHERE id = ?").run(now(), old.id);
      db.prepare("UPDATE scenarios SET status = 'en_vigueur', in_force_at = ? WHERE id = ?").run(now(), id);
    } else db.prepare('UPDATE scenarios SET status = ? WHERE id = ?').run(to, id);
    audit(db, user.id, 'scenario.' + to, 'scenario', id, { approvalRef });
    return scenarioRow(db.prepare('SELECT * FROM scenarios WHERE id = ?').get(id));
  });
}

export function library(db) {
  const annexes = db.prepare('SELECT * FROM annexes ORDER BY code').all();
  const eds = db.prepare('SELECT * FROM editions ORDER BY annexe_code, created_at DESC').all().map(editionRow);
  const counts = new Map(db.prepare("SELECT edition_id, COUNT(*) n FROM items WHERE kind = 'item' GROUP BY edition_id").all().map(r => [r.edition_id, r.n]));
  const scen = db.prepare('SELECT * FROM scenarios ORDER BY annexe_code, cycle DESC, annee').all().map(scenarioRow);
  return {
    annexes: annexes.map(a => ({ ...a, editions: eds.filter(e => e.annexe === a.code).map(e => ({ ...e, nbItems: counts.get(e.id) || 0 })) })),
    scenarios: scen,
  };
}

/** Éditions et scénarios en vigueur, avec leurs items : ce que la tablette garde hors ligne. */
export function offlineBundle(db) {
  const eds = db.prepare("SELECT id FROM editions WHERE status = 'en_vigueur'").all().map(r => getEdition(db, r.id));
  const scen = db.prepare("SELECT * FROM scenarios WHERE status = 'en_vigueur'").all().map(scenarioRow);
  return { editions: eds, scenarios: scen, at: now() };
}

export function diff(db, a, b) {
  const A = getEdition(db, a), B = getEdition(db, b);
  if (A.annexe !== B.annexe) throw new HttpError(422, 'Les deux éditions doivent appartenir à la même annexe');
  return { from: { id: A.id, numero: A.numero }, to: { id: B.id, numero: B.numero }, changes: diffEditions(A, B) };
}
