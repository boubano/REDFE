// PDF au format de l'annexe (F11) et formulaire papier vierge du plan de reprise (F17).
import PDFDocument from 'pdfkit';
import { columnLabel, effectiveResults, isRequired, OPENING_CHECKS, STATUS_LABEL, stats } from '../shared/domain.js';

const RED = '#E82224', INK = '#222222', GREY = '#F2F2F2', LINE = '#999999';
const M = 28, W = 595.28 - 2 * M;
// Polices standard PDF (WinAnsi) : on remplace les quelques caractères hors jeu.
const txt = s => String(s ?? '').replace(/[≥]/g, '>=').replace(/[≤]/g, '<=').replace(/[→]/g, '->').replace(/[✓]/g, 'v')
  .replace(/[  ]/g, ' ').replace(/[^\x20-\x7E -ÿ‘’“”–—•…€Œœ\n]/g, '?');
const fr = d => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const frdt = d => (d ? new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' }) : '');

function header(doc, ed, title) {
  const y = M, h = 44;
  doc.lineWidth(0.8).strokeColor('#555').rect(M, y, W, h).stroke();
  doc.moveTo(M + 90, y).lineTo(M + 90, y + h).moveTo(M + W - 90, y).lineTo(M + W - 90, y + h).stroke();
  doc.font('Helvetica-Bold').fontSize(16).fillColor(RED).text('SAF', M, y + 8, { width: 90, align: 'center' });
  doc.font('Helvetica').fontSize(6.5).fillColor(INK).text('Hélicoptères', M, y + 27, { width: 90, align: 'center' });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(txt(`ANNEXE ${ed.annexe}`), M + 90, y + 7, { width: W - 180, align: 'center' });
  doc.font('Helvetica').fontSize(8.5).text(txt(title || ed.title), M + 90, y + 21, { width: W - 180, align: 'center', height: 20, ellipsis: true });
  doc.font('Helvetica-Bold').fontSize(9).text(txt(`Éd. ${ed.numero}`), M + W - 90, y + 9, { width: 90, align: 'center' });
  doc.font('Helvetica').fontSize(7).text(fr(ed.date), M + W - 90, y + 23, { width: 90, align: 'center' });
  doc.x = M; doc.y = y + h + 8;
}

function footer(doc, left) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // sinon écrire sous la marge basse ajoute une page
    const y = 842 - M + 6;
    doc.font('Helvetica').fontSize(6.5).fillColor('#555');
    doc.text(txt(left), M, y, { width: W - 60, lineBreak: false });
    doc.text(`Page ${i + 1} / ${range.count}`, M + W - 60, y, { width: 60, align: 'right', lineBreak: false });
  }
}

function infoGrid(doc, pairs) {
  const colW = W / 3, lh = 22;
  const rows = Math.ceil(pairs.length / 3);
  const y0 = doc.y;
  pairs.forEach(([k, v], i) => {
    const x = M + (i % 3) * colW, y = y0 + Math.floor(i / 3) * lh;
    doc.lineWidth(0.4).strokeColor(LINE).rect(x, y, colW, lh).stroke();
    doc.font('Helvetica').fontSize(6.5).fillColor('#555').text(txt(k), x + 4, y + 3, { width: colW - 8 });
    doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text(txt(v), x + 4, y + 11, { width: colW - 8, height: 10, ellipsis: true });
  });
  doc.x = M; doc.y = y0 + rows * lh + 8;
}

/** Tableau des items, au format de la grille papier. */
function grid(doc, ed, session, res, blank) {
  const cols = ed.columns;
  const wNum = 32, wMk = 17, wT = 16, wMode = 32, wObs = blank ? 110 : 120;
  const wLab = W - wNum - cols.length * wMk - 2 * wT - wMode - wObs;
  const xs = [M]; [wNum, wLab, ...cols.map(() => wMk), wT, wT, wMode, wObs].forEach(w => xs.push(xs[xs.length - 1] + w));
  const widths = [wNum, wLab, ...cols.map(() => wMk), wT, wT, wMode, wObs];
  const headerRow = () => {
    const y = doc.y, h = 20;
    doc.rect(M, y, W, h).fill(GREY);
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(6.5);
    const labels = ['N°', 'Élément', ...cols.map(c => `${c.g}${c.l ? '\n' + c.l : ''}`), 'T1', 'T2', 'Mode', 'Observation'];
    labels.forEach((l, i) => {
      if (session && i >= 2 && i < 2 + cols.length && cols[i - 2].k === session.column) doc.save().rect(xs[i], y, widths[i], h).fill('#FADADA').restore();
      const mk = i >= 2 && i < 2 + cols.length;
      doc.fillColor(INK).fontSize(mk && l.length > 3 ? 5.5 : 6.5).text(txt(l), xs[i] + 1, y + 3, { width: widths[i] - 2, align: i < 2 || i === labels.length - 1 ? 'left' : 'center' });
    });
    doc.lineWidth(0.4).strokeColor(LINE).rect(M, y, W, h).stroke();
    doc.y = y + h;
  };
  headerRow();
  for (const it of ed.items) {
    doc.font('Helvetica').fontSize(7);
    if (it.kind !== 'item') {
      const t = txt(it.libelle + (it.observation ? ' – ' + it.observation : ''));
      const h = doc.heightOfString(t, { width: W - 8 }) + 5;
      if (doc.y + h > 842 - M - 10) { doc.addPage(); header(doc, ed); headerRow(); }
      const y = doc.y;
      doc.rect(M, y, W, h).fill(it.kind === 'section' ? '#E4E4E4' : '#F6F6F6');
      doc.fillColor(INK).font(it.kind === 'section' ? 'Helvetica-Bold' : 'Helvetica-Oblique').fontSize(7).text(t, M + 4, y + 2.5, { width: W - 8 });
      doc.lineWidth(0.4).strokeColor(LINE).rect(M, y, W, h).stroke();
      doc.y = y + h;
      continue;
    }
    const r = (res && res[it.id]) || {};
    const lab = txt(it.libelle + (it.observation ? `\n(${it.observation})` : ''));
    const obs = txt(blank ? '' : [r.obs, r.nr ? `NON RÉALISÉ : ${r.motif || ''}` : ''].filter(Boolean).join(' – '));
    doc.font('Helvetica').fontSize(7);
    const h = Math.max(doc.heightOfString(lab, { width: wLab - 4 }), doc.heightOfString(obs, { width: wObs - 4 }), 8) + 5;
    if (doc.y + h > 842 - M - 10) { doc.addPage(); header(doc, ed); headerRow(); }
    const y = doc.y;
    const req = session && isRequired(it, session);
    if (req) doc.save().rect(M, y, W, h).fill('#FFF5F5').restore();
    const cells = [it.numero, lab, ...cols.map(c => (it.marks[c.k] || '')), blank ? '' : r.t1 || (r.nr ? 'NR' : ''), blank ? '' : r.t2 || '', blank ? (it.mode || '') : r.mode || it.mode || '', obs];
    cells.forEach((c, i) => {
      const isMk = i >= 2 && i < 2 + cols.length;
      const bold = (isMk && /^M/.test(c)) || i === 2 + cols.length || i === 3 + cols.length;
      const color = (isMk && /^M/.test(c)) || c === '-' ? RED : INK;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(i === 2 + cols.length || i === 3 + cols.length ? 9 : 7).fillColor(color)
        .text(txt(c === '-' ? '–' : c), xs[i] + 2, y + 2.5, { width: widths[i] - 4, align: isMk || (i > 1 && i < cells.length - 1) ? 'center' : 'left' });
    });
    doc.lineWidth(0.4).strokeColor(LINE);
    xs.forEach(x => doc.moveTo(x, y).lineTo(x, y + h));
    doc.rect(M, y, W, h).stroke();
    doc.y = y + h;
  }
  doc.y += 8;
}

function ensure(doc, ed, h) { if (doc.y + h > 842 - M - 10) { doc.addPage(); header(doc, ed); } }

function sigBox(doc, x, y, w, title, sig) {
  doc.lineWidth(0.5).strokeColor('#555').rect(x, y, w, 92).stroke();
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK).text(txt(title), x + 4, y + 4, { width: w - 8 });
  if (sig) {
    try { doc.image(Buffer.from(sig.image.split(',')[1], 'base64'), x + 8, y + 16, { fit: [w - 16, 56], align: 'center' }); } catch { /* image illisible */ }
    doc.font('Helvetica').fontSize(6.5).fillColor('#555').text(txt(`Signé le ${frdt(sig.signedAt)} · ${sig.device || ''}`), x + 4, y + 78, { width: w - 8, height: 10, ellipsis: true });
  }
}

function collect(doc) {
  return new Promise(resolve => { const chunks = []; doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); });
}

export async function sessionPdf(ed, s, scenario, params) {
  const created = new Date(s.lockedAt || s.updatedAt || Date.now());
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${ed.annexe} ${s.numero}`, Author: 'SAF Hélicoptères – e-CHL', Creator: 'e-CHL', CreationDate: created, ModDate: created } });
  const done = collect(doc);
  header(doc, ed);
  const sigs = s.signatures.filter(x => !x.avenantId);
  infoGrid(doc, [
    ['Pilote contrôlé', s.pilotName], ['Instructeur / examinateur', s.instructorName], ['Date', fr(s.date)],
    ['Nature', `${s.nature} · ${s.kind}`], ['Support', s.support], ['Immatriculation / FSTD', s.aircraft || ''],
    ['Colonne de la grille', columnLabel(ed, s.column)], ['Variante', s.variante], ['Scénario', scenario ? `${scenario.title} éd. ${scenario.numero}` : '—'],
    ['Temps vol / séance', s.times.vol || ''], ['Dont nuit', s.times.nuit || ''], ['NVIS / IFR', `${s.times.nvis || '—'} / ${s.times.ifr || '—'}`],
    ['Fiche', s.numero], ['TCM', s.tcm || '—'], ['Statut', STATUS_LABEL[s.status] || s.status],
  ]);
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK).text('Contrôles d’ouverture : ', M, doc.y, { continued: true })
    .font('Helvetica').text(txt(OPENING_CHECKS.map(([k, l]) => `${s.opening[k] ? '[x]' : '[ ]'} ${l}`).join('   ')));
  doc.moveDown(0.6);
  grid(doc, ed, s, s.results, false);

  const st = stats(ed, { ...s, avenants: [] }, params);
  ensure(doc, ed, 200);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text('Bilan', M, doc.y);
  doc.font('Helvetica').fontSize(8).moveDown(0.3);
  const lines = [
    `Items M : ${st.done.length} / ${st.required.length} renseignés · items en échec non repris : ${st.fails.length} · items M non réalisés : ${st.notDone.length}`,
    `Résultat proposé : ${st.verdict}${s.resultFinal && s.resultFinal !== st.verdict ? ` · Résultat retenu par l’instructeur : ${s.resultFinal} (${s.resultJustif || ''})` : ''}`,
    s.nature !== 'EHL' ? `Prochaine échéance (ORO.FC.230) : ${s.nextExpiry ? fr(s.nextExpiry) : 'sans objet (contrôle non réussi)'}${s.prevExpiry ? ` · échéance précédente ${fr(s.prevExpiry)}` : ''}` : 'Entraînement suivi par année du cycle (ORO.FC.130).',
  ];
  for (const l of lines) doc.text(txt(l), { width: W });
  if (st.notDone.length) {
    doc.moveDown(0.3).font('Helvetica-Bold').text('Items M non réalisés (signalés au RDFE) :');
    doc.font('Helvetica');
    for (const it of st.notDone) doc.text(txt(`• ${it.numero} ${it.libelle} — motif : ${s.results[it.id].motif || ''}`), { width: W });
  }
  doc.moveDown(0.8);
  ensure(doc, ed, 110);
  const y = doc.y, w = (W - 12) / 2;
  sigBox(doc, M, y, w, `Instructeur / examinateur — ${s.instructorName}`, sigs.find(x => x.role === 'instructeur'));
  sigBox(doc, M + w + 12, y, w, `Pilote — ${s.pilotName}`, sigs.find(x => x.role === 'pilote'));
  doc.y = y + 100;
  doc.font('Helvetica').fontSize(6.5).fillColor('#555').text(txt(`Empreinte SHA-256 du contenu signé : ${s.contentHash || ''}`), M, doc.y, { width: W });

  for (const av of s.avenants) {
    doc.addPage(); header(doc, ed, `Avenant n° ${av.numero} à la fiche ${s.numero}`);
    const v = [...s.validations].reverse().find(x => x.decision === 'renvoyee' && x.at <= av.createdAt);
    if (v) doc.font('Helvetica-Bold').fontSize(8).fillColor(INK).text(txt(`Renvoi RDFE du ${frdt(v.at)} (${v.by}) : `), M, doc.y, { continued: true, width: W }).font('Helvetica').text(txt(v.motif || ''));
    doc.moveDown(0.5).font('Helvetica-Bold').fontSize(8).text('Texte de l’avenant :').font('Helvetica').text(txt(av.text), { width: W });
    doc.moveDown(0.5).font('Helvetica-Bold').text('Corrections tracées (la fiche initiale reste inchangée) :').font('Helvetica');
    const byId = new Map(ed.items.map(i => [i.id, i]));
    for (const [id, c] of Object.entries(av.changes)) {
      const it = byId.get(id); const old = s.results[id] || {};
      const parts = Object.entries(c).map(([k, v2]) => `${k} : « ${old[k] ?? ''} » → « ${v2} »`);
      doc.text(txt(`• ${it ? it.numero + ' ' + it.libelle : id} — ${parts.join(' ; ')}`), { width: W });
    }
    const eff = stats(ed, { ...s, avenants: s.avenants.filter(a => a.numero <= av.numero) }, params);
    doc.moveDown(0.5).font('Helvetica-Bold').text(txt(`Résultat après avenant : ${eff.verdict}`));
    doc.moveDown(0.8);
    const sig = s.signatures.find(x => x.avenantId === av.id);
    sigBox(doc, M, doc.y, (W - 12) / 2, `Instructeur — ${s.instructorName}`, sig);
    doc.y += 100;
    doc.font('Helvetica').fontSize(6.5).fillColor('#555').text(txt(`Empreinte SHA-256 de l’avenant : ${av.contentHash}`), M, doc.y, { width: W });
  }
  footer(doc, `Annexe ${ed.annexe} éd. ${ed.numero} · fiche ${s.numero} · document généré par e-CHL le ${frdt(created)} · original électronique archivé`);
  doc.end();
  return done;
}

export async function blankPdf(ed, column) {
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${ed.annexe} éd. ${ed.numero} – formulaire vierge`, Creator: 'e-CHL' } });
  const done = collect(doc);
  header(doc, ed);
  infoGrid(doc, [['Pilote contrôlé', ''], ['Instructeur / examinateur', ''], ['Date', ''], ['Nature', ''], ['Support', ''], ['Immatriculation / FSTD', ''],
    ['Colonne de la grille', column ? columnLabel(ed, column) : ''], ['Temps vol / séance', ''], ['Dont nuit / NVIS / IFR', '']]);
  doc.font('Helvetica').fontSize(7.5).fillColor(INK).text(txt('Contrôles d’ouverture : ' + OPENING_CHECKS.map(([, l]) => `[ ] ${l}`).join('   ')));
  doc.moveDown(0.6);
  grid(doc, ed, column ? { column, variante: '' } : null, null, true);
  ensure(doc, ed, 130);
  doc.font('Helvetica-Bold').fontSize(9).text('Résultat :  [ ] Réussite   [ ] Partial pass   [ ] Échec        Prochaine échéance : ____ / ____ / ________');
  doc.moveDown(0.8);
  const y = doc.y, w = (W - 12) / 2;
  sigBox(doc, M, y, w, 'Instructeur / examinateur', null); sigBox(doc, M + w + 12, y, w, 'Pilote', null);
  footer(doc, `Annexe ${ed.annexe} éd. ${ed.numero} (en vigueur) · formulaire papier du plan de reprise – à ressaisir dans e-CHL au retour du service`);
  doc.end();
  return done;
}
