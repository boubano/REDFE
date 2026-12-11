// Envoi du PDF au RDFE par le serveur de messagerie SAF (F12, T08), via une file d'envoi persistante.
import nodemailer from 'nodemailer';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit, getParams, now, uuid } from './db.js';

export function makeTransport(cfg) {
  if (cfg.smtp.host) {
    return nodemailer.createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.port === 465,
      auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined, requireTLS: cfg.smtp.port !== 465 });
  }
  // Sans SMTP configuré (poste de développement) : le message complet est écrit dans data/outbox/*.eml.
  mkdirSync(cfg.outboxDir, { recursive: true });
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  return { sendMail: async m => { const r = await t.sendMail(m); writeFileSync(join(cfg.outboxDir, `${Date.now()}-${m.messageId || uuid()}.eml`), r.message); return { messageId: r.messageId }; } };
}

/** Destinataires autorisés : comptes actifs et adresse RDFE paramétrée, rien d'autre. */
export function allowedRecipient(db, email) {
  const p = getParams(db);
  if (email.toLowerCase() === String(p.rdfeEmail).toLowerCase()) return true;
  return !!db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE AND active = 1').get(email);
}

export function enqueueSessionMail(db, cfg, s, doc) {
  const p = getParams(db);
  const instr = db.prepare('SELECT email FROM users WHERE id = ?').get(s.instructorId);
  const pil = db.prepare('SELECT email FROM users WHERE id = ?').get(s.pilotId);
  const av = s.avenants.length ? ` – avenant n° ${s.avenants.length}` : '';
  const subject = `[${s.nature}] ${s.pilotName} – ${s.annexe} – ${s.date.split('-').reverse().join('/')} – ${s.numero}${av}`;
  const body = [
    'Bonjour,', '',
    `Fiche ${s.numero}${av} signée par l’instructeur et le pilote.`,
    `Annexe ${s.annexe} éd. ${s.editionNumero} · ${s.support} · colonne ${s.column}`,
    `Résultat : ${s.verdict}${s.nextExpiry ? ` · prochaine échéance ${s.nextExpiry.split('-').reverse().join('/')}` : ''}`,
    `Empreinte SHA-256 du PDF : ${doc.sha256}`, '',
    `Valider ou renvoyer dans l’application : ${cfg.publicUrl}/#/seance/${s.id}`, '',
    'Message envoyé automatiquement par e-CHL – ne pas répondre.',
  ].join('\n');
  db.prepare('INSERT INTO outbox (id, session_id, document_id, recipients, cc, subject, body, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(uuid(), s.id, doc.id, JSON.stringify([p.rdfeEmail]), JSON.stringify([instr.email, pil.email]), subject, body, now());
}

const running = new WeakMap();
/** Un seul traitement de la file à la fois ; un appel concurrent attend la fin du traitement en cours. */
export function processOutbox(db, cfg, transport) {
  if (!running.has(db)) running.set(db, drain(db, cfg, transport).finally(() => running.delete(db)));
  return running.get(db);
}

async function drain(db, cfg, transport) {
  const p = getParams(db);
  const due = db.prepare("SELECT * FROM outbox WHERE status = 'a_envoyer' AND attempts < 10 ORDER BY created_at LIMIT 20").all();
  for (const m of due) {
    const to = JSON.parse(m.recipients), cc = JSON.parse(m.cc);
    const refused = [...to, ...cc].filter(e => !allowedRecipient(db, e));
    if (refused.length) {
      db.prepare("UPDATE outbox SET status = 'refuse', last_error = ? WHERE id = ?").run('Adresse non référencée : ' + refused.join(', '), m.id);
      audit(db, null, 'mail.refuse', 'outbox', m.id, { refused });
      continue;
    }
    // Réservation atomique : un message n'est jamais envoyé deux fois.
    if (db.prepare("UPDATE outbox SET status = 'en_cours' WHERE id = ? AND status = 'a_envoyer'").run(m.id).changes !== 1) continue;
    try {
      const doc = m.document_id ? db.prepare('SELECT * FROM documents WHERE id = ?').get(m.document_id) : null;
      const sess = m.session_id ? db.prepare('SELECT numero FROM sessions WHERE id = ?').get(m.session_id) : null;
      const info = await transport.sendMail({
        from: cfg.smtp.from, to, cc, subject: m.subject, text: m.body,
        headers: { 'Disposition-Notification-To': p.rdfeEmail === to[0] ? cfg.smtp.from : undefined, 'X-eCHL-Fiche': sess ? sess.numero : undefined },
        attachments: doc ? [{ filename: `${sess.numero}_v${doc.version}.pdf`, content: readFileSync(join(cfg.dataDir, doc.path)), contentType: 'application/pdf' }] : [],
      });
      db.prepare("UPDATE outbox SET status = 'envoye', attempts = attempts + 1, sent_at = ?, message_id = ? WHERE id = ?").run(now(), info.messageId || null, m.id);
      if (m.session_id) db.prepare("UPDATE sessions SET status = CASE WHEN status = 'signee' THEN 'envoyee' ELSE status END, sent_at = ? WHERE id = ?").run(now(), m.session_id);
      audit(db, null, 'mail.envoye', 'session', m.session_id, { to, cc, message_id: info.messageId });
    } catch (e) {
      db.prepare("UPDATE outbox SET status = 'a_envoyer', attempts = attempts + 1, last_error = ? WHERE id = ?").run(String(e.message).slice(0, 500), m.id);
    }
  }
}
