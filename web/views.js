// Écrans de l'application. Chaque vue renvoie du HTML ; les actions passent par data-act (délégation).
import * as D from '/shared/domain.js';
import * as store from './store.js';
import * as sync from './sync.js';
import { pad } from './signature.js';
import { S, $, esc, fr, frdt, today, has, go, toast, uuid, device, loadList, loadSession, edition, scenario, editionOf, statusTag } from './ui.js';

// Séance ouverte
let cur = null, ced = null, csc = null;
const pads = {};
const locked = () => cur && cur.status !== 'en_cours';
const params = () => ({ ...D.DEFAULT_PARAMS, ...(S.params || {}), ...(ced && ced.thresholds || {}) });

async function openSession(id) {
  // La copie en mémoire fait foi pendant la saisie ; sinon (fiche signée, autre séance) on recharge.
  if (!cur || cur.id !== id || cur.status !== 'en_cours' || cur.instructorId !== S.me.id) {
    cur = await loadSession(id); ced = await edition(cur.editionId); csc = cur.scenarioId ? scenario(cur.scenarioId) : null;
  } else {
    const stored = await sync.localSession(id);
    if (stored && stored.numero && !cur.numero) cur.numero = stored.numero;
  }
  return cur;
}

let saveTimer = null;
function saveSoon(delay = 350) { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, delay); }
async function saveNow() {
  clearTimeout(saveTimer);
  if (!cur || locked()) return;
  await sync.saveSession(cur);
  const t = new Date().toLocaleTimeString('fr-FR');
  $('#saved').textContent = sync.reachable() ? `Enregistré à ${t}` : `Enregistré sur la tablette à ${t}`;
}
addEventListener('pagehide', () => { if (saveTimer) saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveNow(); });

// ================================================================== Séances
export async function seances() {
  const list = await loadList();
  const mine = has('rdfe', 'rsc') ? list : list.filter(s => s.instructorId === S.me.id || s.pilotId === S.me.id);
  const title = has('instructeur', 'rdfe', 'rsc') ? (has('rdfe', 'rsc') ? 'Toutes les séances' : 'Mes séances') : 'Mes fiches';
  const pend = await sync.queue();
  const y = D.cycleYear(today(), (S.params || D.DEFAULT_PARAMS).cycleOrigin);
  return `<div class="head"><div><h1>${title}</h1><div class="meta">Cycle en cours : année ${new Date().getFullYear()} = A${y} · éditions en vigueur sur la tablette : ${S.bundle.editions.length}</div></div>
  ${has('instructeur') ? '<a class="btn p" href="#/nouvelle">Nouvelle séance</a>' : ''}</div>
  ${mine.length ? '' : '<p class="card">Aucune séance.</p>'}
  <div class="list">${mine.map(s => {
    const pct = s.requiredCount ? Math.round(100 * s.doneCount / s.requiredCount) : null;
    const waiting = pend.some(o => o.id === s.id);
    return `<div class="card row"><div><h3>${esc(s.nature)} ${esc(s.helico || '')} · ${esc(s.kind || '')} · colonne ${esc(s.columnLabel || s.column || '')}</h3>
      <div class="meta">${esc(s.numero || 'numéro attribué à la synchronisation')} · ${esc(s.pilotName || '')} · ${esc(s.instructorName || '')} · ${fr(s.date)} · ${esc(s.support)} · annexe ${esc(s.annexe || '')} éd. ${esc(s.editionNumero || '')}</div>
      ${pct !== null ? `<div class="prog" title="Items M renseignés"><i style="width:${pct}%"></i></div><div class="meta">${s.doneCount} / ${s.requiredCount} items M renseignés${s.verdict ? ' · ' + esc(s.verdict) : ''}</div>` : '<div class="meta">Saisie sur la tablette</div>'}</div>
      <div style="display:grid;gap:6px;justify-items:end">${statusTag(s.status)}${waiting ? '<span class="tag warn">à synchroniser</span>' : ''}
      <a class="btn" href="#/seance/${esc(s.id)}">${s.status === 'en_cours' && s.instructorId === S.me.id ? 'Reprendre' : 'Ouvrir'}</a></div></div>`;
  }).join('')}</div>`;
}

// ================================================================== Nouvelle séance (F04)
export async function nouvelle() {
  if (!has('instructeur')) return '<p class="card">Réservé aux instructeurs et examinateurs.</p>';
  const pilots = S.users.filter(u => u.roles.includes('pilote') && u.id !== S.me.id);
  const eds = S.bundle.editions;
  const q = S.me.qualifs || [];
  const need = n => (n === 'CHL' ? ['TRE'] : n === 'CEL' ? ['CEL', 'TRE'] : ['TRI', 'TRE']);
  const ok = e => q.some(x => need(e.nature).includes(x.q) && (x.helico === e.helico || x.helico === '*') && (!x.expiry || x.expiry >= today()));
  return `<div class="head"><div><h1>Nouvelle séance</h1><div class="meta">Seules les éditions en vigueur sont proposées ; l’année du cycle et le scénario se déduisent de la date.</div></div><a class="btn" href="#/seances">Annuler</a></div>
  <div class="card"><div class="fs">
    <label class="f">Pilote contrôlé<select id="nPil"><option value="">— choisir —</option>${pilots.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
    <label class="f">Annexe (édition en vigueur)<select id="nEd">${eds.map(e => `<option value="${esc(e.id)}" ${ok(e) ? '' : 'disabled'}>${esc(e.annexe)} ${esc(e.title)} — éd. ${esc(e.numero)}${ok(e) ? '' : ' (habilitation requise)'}</option>`).join('')}</select></label>
    <label class="f">Type<select id="nKind"></select></label>
    <label class="f">Variante<select id="nVar">${['VFR', 'IFR', 'NVIS', 'HHO', 'SPO'].map(v => `<option>${v}</option>`).join('')}</select></label>
    <label class="f">Date<input id="nDate" type="date" value="${today()}"></label>
    <label class="f">Support<select id="nSup"><option>Vol réel</option><option>FSTD (FFS)</option><option>FSTD (FNPT)</option></select></label>
    <label class="f">Immatriculation / FSTD<input id="nAc" placeholder="F-HXXX ou FFS H145"></label>
    <label class="f">TCM (si présent)<input id="nTcm"></label>
    <label class="f" id="nColWrap" hidden>Colonne de la grille<select id="nCol"></select></label>
  </div>
  <p class="meta" id="nInfo"></p>
  <button class="btn p" data-act="create">Ouvrir la séance</button></div>`;
}
function nouvelleRefresh() {
  const e = S.bundle.editions.find(x => x.id === $('#nEd').value);
  if (!e) { $('#nInfo').textContent = 'Aucune édition en vigueur utilisable.'; return; }
  const kinds = e.nature === 'EHL' ? ['EHL'] : e.nature === 'CEL' ? ['CEL'] : ['CHL 1', 'CHL 2', 'Complément'];
  if ($('#nKind').dataset.n !== e.nature) { $('#nKind').innerHTML = kinds.map(k => `<option>${k}</option>`).join(''); $('#nKind').dataset.n = e.nature; }
  const date = $('#nDate').value, sup = $('#nSup').value, p = S.params || D.DEFAULT_PARAMS;
  const n = D.cycleYear(date, p.cycleOrigin), col = D.resolveColumn(e, date, sup, p.cycleOrigin);
  $('#nColWrap').hidden = !!col;
  if (!col) $('#nCol').innerHTML = e.columns.map(c => `<option value="${esc(c.k)}">${esc(D.columnLabel(e, c.k))}</option>`).join('');
  const sc = findScenario(e, date, sup, $('#nVar').value);
  $('#nInfo').innerHTML = `Année du cycle : <b>A${n}</b> (${date.slice(0, 4)}) · colonne : <b>${col ? esc(D.columnLabel(e, col)) : 'à choisir'}</b> · scénario : <b>${sc ? esc(sc.title) + ' éd. ' + esc(sc.numero) : 'aucun scénario en vigueur pour ces critères'}</b>`;
}
function findScenario(e, date, sup, variante) {
  const p = S.params || D.DEFAULT_PARAMS, an = 'A' + D.cycleYear(date, p.cycleOrigin), y = Number(date.slice(0, 4));
  return S.bundle.scenarios.find(s => s.annexe === e.annexe && s.annee === an && s.cycle === y && D.isFstd(s.support) === D.isFstd(sup) && s.variante === variante) || null;
}
async function create() {
  const e = S.bundle.editions.find(x => x.id === $('#nEd').value);
  const pilotId = $('#nPil').value, date = $('#nDate').value, support = $('#nSup').value, variante = $('#nVar').value;
  if (!e) return toast('Choisir une annexe en vigueur');
  if (!pilotId) return toast('Choisir le pilote');
  if (!date) return toast('Date obligatoire');
  const p = S.params || D.DEFAULT_PARAMS;
  const column = D.resolveColumn(e, date, support, p.cycleOrigin) || $('#nCol').value;
  const sc = findScenario(e, date, support, variante);
  const s = { id: uuid(), numero: '', editionId: e.id, scenarioId: sc ? sc.id : null, pilotId, instructorId: S.me.id, pilotName: S.users.find(u => u.id === pilotId).name, instructorName: S.me.name,
    nature: e.nature, kind: $('#nKind').value, variante, support, aircraft: $('#nAc').value.trim(), tcm: $('#nTcm').value.trim(), date, column, columnLabel: D.columnLabel(e, column),
    opening: {}, times: { vol: '', nuit: '', nvis: '', ifr: '' }, prevExpiry: '', events: [], results: {}, resultFinal: '', resultJustif: '',
    status: 'en_cours', rev: 0, signatures: [], avenants: [], validations: [], documents: [], annexe: e.annexe, editionNumero: e.numero, helico: e.helico, createdAt: new Date().toISOString() };
  await sync.saveSession(s);
  cur = null;
  go('/seance/' + s.id);
}

// ================================================================== Grille de saisie (F05 à F08)
function pmButtons(it, r, t, dis) {
  return `<div class="pm">${['+', '-'].map(v => `<button aria-label="${t.toUpperCase()} ${v === '+' ? 'plus' : 'moins'} ${esc(it.numero)}" data-act="pm" data-i="${esc(it.id)}" data-t="${t}" data-v="${v}" class="${r[t] === v ? 'on ' + (v === '+' ? 'plus' : 'minus') : ''}" ${dis ? 'disabled' : ''}>${v === '+' ? '+' : '−'}</button>`).join('')}</div>`;
}

function rowHtml(it, s, e, ro) {
  const ncol = e.columns.length + 5;
  if (it.kind !== 'item') return `<tr class="${it.kind === 'section' ? 'sec' : 'sub'}"><td colspan="${ncol}">${esc(it.libelle)}${it.observation ? ` <span style="font-weight:400">– ${esc(it.observation)}</span>` : ''}</td></tr>`;
  const req = s && D.isRequired(it, s), na = s && D.isNotApplicable(it, s);
  if (S.onlyM && s && !req) return '';
  const res = s ? D.effectiveResults(s) : {};
  const r = res[it.id] || {};
  const dis = ro || na;
  const marks = e.columns.map(c => { const v = it.marks[c.k]; return `<td class="mk ${s && c.k === s.column ? 'cur' : s ? 'hidem hidet' : 'hidem'} ${v === 'NA' ? 'na' : ''}" title="${esc(D.columnLabel(e, c.k))}">${v && v !== 'NA' ? esc(v) : ''}</td>`; }).join('');
  const inputs = s ? `<td>${pmButtons(it, r, 't1', dis)}${r.nr && !r.t1 ? '<div class="note err">non réalisé</div>' : ''}</td><td class="hidem">${pmButtons(it, r, 't2', dis || r.t1 !== '-')}</td>
    <td class="hidem"><select data-ch="mode" data-i="${esc(it.id)}" aria-label="Mode ${esc(it.numero)}" ${dis || it.mode ? 'disabled' : ''}>${['', ...D.MODES].map(m => `<option ${(r.mode || (r.t1 ? it.mode : '')) === m ? 'selected' : ''}>${m}</option>`).join('')}</select></td>
    <td><input data-ch="obs" data-i="${esc(it.id)}" value="${esc(r.obs)}" placeholder="Observation" aria-label="Observation ${esc(it.numero)}" ${dis ? 'disabled' : ''}></td>` : '<td colspan="4"></td>';
  return `<tr data-row="${esc(it.id)}" data-num="${esc(it.numero)}" class="${req ? 'm' : s ? 'dim' : ''}"><td class="lab"><b>${esc(it.numero)}</b> ${esc(it.libelle)}${it.observation ? `<div class="note">${esc(it.observation)}</div>` : ''}${na ? '<div class="note">NA pour ce support</div>' : ''}</td>${marks}${inputs}</tr>`;
}

export function gridTable(e, s, ro) {
  const head = `<tr><th>Élément</th>${e.columns.map(c => `<th class="${s && c.k === s.column ? '' : s ? 'hidem hidet' : 'hidem'}" style="text-align:center">${esc(c.g)}<br>${esc(c.l)}</th>`).join('')}<th>T1</th><th class="hidem">T2</th><th class="hidem">Mode</th><th>Observation</th></tr>`;
  return `<div class="tblwrap"><table><thead>${head}</thead><tbody id="gridBody">${e.items.map(it => rowHtml(it, s, e, ro)).join('')}</tbody></table></div>`;
}

function progressHtml() {
  const st = D.stats(ced, cur, params());
  const pct = st.required.length ? Math.round(100 * st.done.length / st.required.length) : 100;
  return `<div class="prog" style="width:min(420px,80vw)"><i style="width:${pct}%"></i></div><div class="meta">${st.done.length} / ${st.required.length} items M renseignés${locked() ? ' · fiche verrouillée' : ''}</div>`;
}

function scenarioPanel() {
  if (!csc) return '';
  return `<aside class="card side noprint"><h2>Scénario</h2><div class="meta">${esc(csc.title)} · éd. ${esc(csc.numero)}</div><p class="note">Cocher un événement joué met « + » en T1 sur ses items encore vides ; corriger ensuite si besoin.</p>
    ${csc.events.map((ev, k) => `<div class="ev ${ev.nuit ? 'n' : ''} ${cur.events.includes(k) ? 'done' : ''}"><label><input type="checkbox" data-ch="ev" data-k="${k}" ${cur.events.includes(k) ? 'checked' : ''} ${locked() ? 'disabled' : ''}>${esc(ev.temps)} · ${esc(ev.phase)}${ev.nuit ? ' (nuit)' : ''}</label>
      <small>${esc(ev.position)} — ${esc(ev.actions)}</small>${ev.conseils ? `<small><b>Instructeur :</b> ${esc(ev.conseils)}</small>` : ''}<div class="chips">${ev.items.map(n => `<button data-act="goto" data-num="${esc(n)}">${esc(n)}</button>`).join('')}</div></div>`).join('')}</aside>`;
}

export async function seance(id) {
  await openSession(id);
  if (cur.status !== 'en_cours' || cur.instructorId !== S.me.id) return fiche();
  const e = ced, allOpen = D.OPENING_CHECKS.every(([k]) => cur.opening[k]);
  const archived = e.status && e.status !== 'en_vigueur';
  return `<div class="head"><div><h1>${esc(cur.nature + ' · ' + cur.pilotName)}</h1>
    <div class="meta">${esc(cur.numero || 'numéro attribué à la synchronisation')} · annexe ${esc(e.annexe)} éd. ${esc(e.numero)} · colonne <b>${esc(D.columnLabel(e, cur.column))}</b> · ${esc(cur.kind)} · ${esc(cur.variante)} · ${esc(cur.support)} ${esc(cur.aircraft)} · ${fr(cur.date)}</div>
    <div id="prog">${progressHtml()}</div></div>
    <div class="actions noprint"><label class="pill"><input type="checkbox" data-ch="onlyM" ${S.onlyM ? 'checked' : ''}> Items M seulement</label>
    <a class="btn p" href="#/seance/${esc(cur.id)}/cloture">Clôturer</a></div></div>
  ${archived ? `<div class="banner">L’édition ${esc(e.numero)} n’est plus en vigueur depuis l’ouverture de cette séance : la fiche reste liée à l’édition utilisée.</div>` : ''}
  ${syncErrors(cur.id)}
  <div class="card" style="margin-bottom:14px"><b>Contrôles d’ouverture</b> <span class="note">· obligatoires avant signature${allOpen ? ' · tous cochés' : ''}</span>
    <div class="checks">${D.OPENING_CHECKS.map(([k, l]) => `<label><input type="checkbox" data-ch="opening" data-k="${k}" ${cur.opening[k] ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div></div>
  ${csc ? `<div class="grid2"><div>${gridTable(e, cur, false)}</div>${scenarioPanel()}</div>` : `<p class="note">Aucun scénario en vigueur pour cette annexe, cette année du cycle, ce support et cette variante.</p>${gridTable(e, cur, false)}`}`;
}

function refreshRow(itemId) {
  const it = ced.items.find(i => i.id === itemId), tr = document.querySelector(`tr[data-row="${CSS.escape(itemId)}"]`);
  if (tr) { const html = rowHtml(it, cur, ced, locked()); if (html) tr.outerHTML = html; }
  const p = $('#prog'); if (p) p.innerHTML = progressHtml();
}

function setResult(itemId, t, v) {
  const it = ced.items.find(i => i.id === itemId);
  const r = cur.results[itemId] = cur.results[itemId] || {};
  r[t] = r[t] === v ? '' : v;
  if (t === 't1') { if (r.t1 !== '-') r.t2 = ''; if (r.t1) { r.nr = false; r.motif = ''; if (it.mode && !r.mode) r.mode = it.mode; } }
}

// ================================================================== Clôture (F09)
export async function cloture(id) {
  await openSession(id);
  if (cur.status !== 'en_cours') return fiche();
  const chk = D.closureChecks(ced, cur, csc, params()), st = chk.stats;
  const verdicts = cur.nature === 'EHL' ? ['Objectifs atteints', 'Ré-entraînement d’items', 'Vol complémentaire d’EHL'] : ['Réussite', 'Partial pass', 'Échec'];
  const retained = cur.resultFinal || st.verdict;
  const exp = D.expiryFor(cur, retained);
  const nrDone = st.required.filter(it => { const r = cur.results[it.id]; return r && r.nr && !r.t1; });
  const motifRows = [...st.missing, ...nrDone];
  const color = chk.blocking.length ? 'var(--warn)' : st.fails.length ? 'var(--red)' : 'var(--ok)';
  return `<div class="head"><div><h1>Clôture de la séance</h1><div class="meta">${esc(cur.numero || 'numéro attribué à la synchronisation')} · ${esc(cur.pilotName)} · ${esc(ced.annexe)} éd. ${esc(ced.numero)} · colonne ${esc(D.columnLabel(ced, cur.column))}</div></div>
  <div class="actions"><a class="btn" href="#/seance/${esc(cur.id)}">Retour à la grille</a><a class="btn p" id="toSig" href="#/seance/${esc(cur.id)}/signatures" ${chk.blocking.length ? 'aria-disabled="true" style="opacity:.45;pointer-events:none"' : ''}>Signatures</a></div></div>
  <div class="grid2"><div class="list">
  <div class="card"><h2>Items M sans résultat : ${st.missing.length}</h2><p class="note">Chaque item M doit avoir un résultat, ou être déclaré « non réalisé » avec un motif (signalé au RDFE).</p>
  ${motifRows.length ? `<div class="tblwrap"><table><tbody>${motifRows.map(it => { const r = cur.results[it.id] || {}; return `<tr><td><b>${esc(it.numero)}</b> ${esc(it.libelle)}</td><td style="width:44%"><input data-ch="motif" data-i="${esc(it.id)}" value="${esc(r.motif)}" placeholder="Motif de non-réalisation" aria-label="Motif ${esc(it.numero)}"></td></tr>`; }).join('')}</tbody></table></div>` : '<p class="tag ok">Tous les items M sont renseignés</p>'}</div>
  <div class="card"><h2>Temps et durées</h2><div class="fs">
    <label class="f">Temps de vol / séance (h:mm)<input data-ch="time" data-k="vol" value="${esc(cur.times.vol)}" placeholder="1:20" inputmode="numeric"></label>
    <label class="f">Dont nuit<input data-ch="time" data-k="nuit" value="${esc(cur.times.nuit)}" placeholder="0:40" inputmode="numeric"></label>
    <label class="f">Dont NVIS<input data-ch="time" data-k="nvis" value="${esc(cur.times.nvis)}" placeholder="0:00" inputmode="numeric"></label>
    <label class="f">Dont IFR<input data-ch="time" data-k="ifr" value="${esc(cur.times.ifr)}" placeholder="0:00" inputmode="numeric"></label>
    ${cur.nature !== 'EHL' ? `<label class="f">Échéance précédente<input type="date" data-ch="prev" value="${esc(cur.prevExpiry)}"></label>` : ''}</div>
    <p class="note">Nuit : durée minimale selon le Manex D §2.2.5.3.</p></div>
  <div class="card"><h2>Résultat retenu</h2><div class="fs">
    <label class="f">Résultat<select data-ch="resultFinal">${verdicts.map(v => `<option ${retained === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    <label class="f" style="grid-column:span 2">Justification (si différent du résultat proposé)<input data-ch="justif" value="${esc(cur.resultJustif)}"></label></div></div>
  </div>
  <aside class="card"><h2>Résultat proposé</h2><p style="font:700 26px Montserrat,sans-serif;margin:8px 0;color:${color}">${st.missing.length ? 'Saisie incomplète' : esc(st.verdict)}</p>
  <p class="meta">${st.fails.length} item(s) en échec non repris · ${st.notDone.length} item(s) M non réalisé(s)</p>
  <p class="meta"><b>Prochaine échéance :</b> ${cur.nature === 'EHL' ? 'non applicable (EHL : suivi par année du cycle)' : exp ? `${fr(exp.expiry)} (ORO.FC.230, ${exp.from === 'echeance_precedente' ? 'comptée depuis l’échéance précédente' : 'comptée depuis la fin du mois du contrôle'})` : 'aucune (contrôle non réussi)'}</p>
  <p class="note">Règle : 1 à ${params().partialPassMax} items en échec → ${cur.nature === 'EHL' ? 'ré-entraînement' : 'partial pass'} ; plus de ${params().partialPassMax} → ${cur.nature === 'EHL' ? 'vol complémentaire' : 'échec'}. L’instructeur confirme ou corrige avant de signer.</p>
  ${chk.blocking.length ? `<div class="banner"><b>À compléter avant signature</b><ul>${chk.blocking.map(b => `<li>${esc(b)}</li>`).join('')}</ul></div>` : '<div class="banner ok">Contrôles avant clôture satisfaits.</div>'}
  ${chk.warnings.length ? `<ul class="note">${chk.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}</aside></div>`;
}

// ================================================================== Signatures (F10)
function sigOf(s, role) {
  const local = (s.localSigs || []).find(x => x.role === role);
  if (local) return { ...local, local: true };
  return (s.signatures || []).find(x => x.role === role && !x.avenantId);
}

export async function signatures(id) {
  await openSession(id);
  if (!['en_cours', 'attente_pilote'].includes(cur.status) || cur.instructorId !== S.me.id) return fiche();
  const chk = D.closureChecks(ced, cur, csc, params());
  const si = sigOf(cur, 'instructeur'), sp = sigOf(cur, 'pilote');
  const remote = params().remotePilotSignatureHours > 0;
  const box = (role, title, sig, enabled) => `<div class="card"><h3>${esc(title)}</h3>
    ${sig ? `<div class="sigdone">${sig.image ? `<img alt="Signature ${role}" src="${sig.image}">` : '<b>Signé ✓</b>'}</div><p class="meta">Signé le ${frdt(sig.signedAt)}${sig.local ? ' · sur la tablette, en attente de synchronisation' : ''}</p>`
      : `<p class="note">${enabled ? 'Signer avec le doigt ou le stylet' : role === 'pilote' ? 'Après la signature de l’instructeur' : ''}</p><canvas class="sig" id="pad-${role}" ${enabled ? '' : 'style="opacity:.35;pointer-events:none"'}></canvas>
      <div class="actions" style="margin-top:8px"><button class="btn" data-act="clearpad" data-r="${role}" ${enabled ? '' : 'disabled'}>Effacer</button><button class="btn p" data-act="sign" data-r="${role}" ${enabled ? '' : 'disabled'}>Signer${role === 'instructeur' ? ' et verrouiller' : ''}</button></div>`}</div>`;
  return `<div class="head"><div><h1>Signatures</h1><div class="meta">${esc(cur.numero || 'numéro attribué à la synchronisation')} · l’instructeur signe en premier, puis le pilote ; la fiche est verrouillée dès la première signature</div></div>
  <div class="actions"><a class="btn" href="#/seance/${esc(cur.id)}/cloture">Retour</a></div></div>
  ${chk.blocking.length && !si ? `<div class="banner red">Signature impossible : ${esc(chk.blocking.join(' · '))}</div>` : ''}
  ${cur.contentHash ? `<p class="tag ok">Fiche verrouillée · empreinte du contenu ${esc(cur.contentHash.slice(0, 8))}…${esc(cur.contentHash.slice(-6))}</p>` : ''}
  <div class="fs" style="grid-template-columns:repeat(auto-fit,minmax(280px,1fr));margin-top:12px">
  ${box('instructeur', 'Instructeur / examinateur — ' + cur.instructorName, si, !si && !chk.blocking.length)}
  ${box('pilote', 'Pilote — ' + cur.pilotName, sp, !!si && !sp)}</div>
  ${si && !sp && remote ? `<p class="note">Pilote absent : il peut signer depuis son compte dans les ${params().remotePilotSignatureHours} h (paramètre Manex D). <a href="#/seance/${esc(cur.id)}">Laisser en attente</a></p>` : ''}`;
}

async function doSign(role) {
  const p = pads[role];
  if (!p || !p.isSigned()) return toast('Signature manuscrite requise');
  if (role === 'instructeur') {
    await saveNow();
    const chk = D.closureChecks(ced, cur, csc, params());
    if (chk.blocking.length) return toast(chk.blocking[0]);
    const h = await D.contentHash(cur);
    const sig = { role, image: p.toDataURL(), signedAt: new Date().toISOString(), device: device() };
    const st = chk.stats, retained = cur.resultFinal || st.verdict, exp = D.expiryFor(cur, retained);
    cur = { ...cur, status: 'attente_pilote', lockedAt: sig.signedAt, contentHash: h, verdict: st.verdict, nextExpiry: exp ? exp.expiry : null, localSigs: [...(cur.localSigs || []), sig] };
    await store.put('session:' + cur.id, cur);
    await sync.enqueue({ type: 'sign', id: cur.id, ...sig, contentHash: h });
    toast('Fiche signée par l’instructeur et verrouillée');
  } else {
    const sig = { role, image: p.toDataURL(), signedAt: new Date().toISOString(), device: device() };
    cur = { ...cur, status: 'signee', localSigs: [...(cur.localSigs || []), sig] };
    await store.put('session:' + cur.id, cur);
    await sync.enqueue({ type: 'sign', id: cur.id, ...sig });
    toast(sync.reachable() ? 'Fiche signée : PDF et envoi au RDFE en cours' : 'Fiche signée sur la tablette : envoi au RDFE au retour du réseau');
    return go('/seance/' + cur.id);
  }
  render();
}

// ================================================================== Fiche signée : statut, envoi, validation, avenant (F11 à F13)
function syncErrors(id) {
  const errs = sync.state.errors.filter(e => e.id === id);
  return errs.length ? `<div class="banner red"><b>Refus du serveur à la synchronisation</b><ul>${errs.map(e => `<li>${esc(e.message)}${e.details ? ' : ' + esc([].concat(e.details).join(' · ')) : ''}</li>`).join('')}</ul></div>` : '';
}

export async function fiche() {
  const s = cur, e = ced;
  const pending = (await sync.queue()).filter(o => o.id === s.id);
  const sigs = (s.signatures || []).filter(x => !x.avenantId);
  const si = sigOf(s, 'instructeur'), sp = sigOf(s, 'pilote');
  const st = D.stats(e, s, params());
  const lastVal = (s.validations || []).slice(-1)[0];
  const doc = (s.documents || []).slice(-1)[0];
  const steps = [
    [!!si, `Signée par l’instructeur ${si ? frdt(si.signedAt) : ''}`],
    [!!sp, `Signée par le pilote ${sp ? frdt(sp.signedAt) : ''}`],
    [!!doc, doc ? `PDF archivé (v${doc.version}) · empreinte <span class="mono">${esc(doc.sha256)}</span>` : 'PDF au format de l’annexe et empreinte'],
    [!!s.sentAt, s.sentAt ? `Envoyée au RDFE par mail le ${frdt(s.sentAt)} (copie instructeur et pilote)` : 'Envoi au RDFE par mail'],
    [!!s.readAt, s.readAt ? `Lue par le RDFE le ${frdt(s.readAt)}` : 'Lecture par le RDFE'],
    [s.status === 'validee', s.status === 'validee' ? `Validée le ${frdt(lastVal.at)} par ${esc(lastVal.by)}` : 'Validation RDFE'],
  ];
  const canValidate = has('rdfe') && ['signee', 'envoyee'].includes(s.status);
  const remoteSign = s.status === 'attente_pilote' && S.me.id === s.pilotId && params().remotePilotSignatureHours > 0;
  const avenantForm = s.status === 'renvoyee' && S.me.id === s.instructorId;
  const exp = s.nextExpiry;
  return `<div class="head"><div><h1>${esc(s.nature)} · ${esc(s.pilotName)} ${statusTag(s.status)}</h1>
    <div class="meta">${esc(s.numero)} · annexe ${esc(e.annexe)} éd. ${esc(e.numero)} · colonne ${esc(D.columnLabel(e, s.column))} · ${esc(s.kind)} · ${esc(s.variante)} · ${esc(s.support)} ${esc(s.aircraft)} · ${fr(s.date)} · instructeur ${esc(s.instructorName)}</div></div>
    <div class="actions">${s.status === 'attente_pilote' && S.me.id === s.instructorId ? `<a class="btn p" href="#/seance/${esc(s.id)}/signatures">Signature du pilote</a>` : ''}<a class="btn" href="#/seances">Retour</a></div></div>
  ${pending.length ? `<div class="banner">${pending.length} opération(s) enregistrée(s) sur la tablette, envoyée(s) au retour du réseau.</div>` : ''}
  ${syncErrors(s.id)}
  ${s.status === 'renvoyee' ? `<div class="banner red"><b>Renvoyée par le RDFE</b> le ${frdt(lastVal.at)} : ${esc(lastVal.motif)}</div>` : ''}
  <div class="grid2"><div class="list">
    <div class="card"><h2>Bilan</h2>
      <p><b>${esc(s.verdict || st.verdict)}</b>${s.resultFinal && s.resultFinal !== (s.verdict || st.verdict) ? ` · résultat retenu : <b>${esc(s.resultFinal)}</b> (${esc(s.resultJustif)})` : ''}</p>
      <p class="meta">${st.done.length} / ${st.required.length} items M · ${st.fails.length} échec(s) non repris · ${st.notDone.length} item(s) M non réalisé(s) · temps ${esc(s.times.vol)} dont nuit ${esc(s.times.nuit || '0:00')}${s.times.nvis ? ' · NVIS ' + esc(s.times.nvis) : ''}${s.times.ifr ? ' · IFR ' + esc(s.times.ifr) : ''}</p>
      ${s.nature !== 'EHL' ? `<p class="meta"><b>Prochaine échéance (ORO.FC.230) :</b> ${exp ? fr(exp) : 'aucune'}</p>` : ''}
      ${st.notDone.length ? `<ul>${st.notDone.map(it => `<li>${esc(it.numero)} ${esc(it.libelle)} — <i>${esc((D.effectiveResults(s)[it.id] || {}).motif)}</i></li>`).join('')}</ul>` : ''}
      ${(s.avenants || []).map(a => `<div class="banner ok"><b>Avenant n° ${a.numero}</b> du ${frdt(a.createdAt)} : ${esc(a.text)} <span class="note">(${Object.keys(a.changes).length} item(s) corrigé(s))</span></div>`).join('')}
    </div>
    <details class="card"><summary>Grille saisie (${esc(e.items.filter(i => i.kind === 'item').length)} items)</summary><div style="margin-top:10px">${gridTable(e, s, true)}</div></details>
    ${avenantForm ? avenantHtml(s, e) : ''}
    ${has('rdfe', 'rsc') ? `<details class="card" data-audit="${esc(s.id)}"><summary>Journal de la fiche</summary><div id="ficheAudit" class="note">…</div></details>` : ''}
  </div>
  <aside class="list">
    <div class="card"><h2>Parcours</h2><ul class="timeline">${steps.map(([d, t]) => `<li class="${d ? 'done' : ''}"><span>${t}</span></li>`).join('')}
      ${(s.validations || []).filter(v => v.decision === 'renvoyee').map(v => `<li class="bad"><span>Renvoyée le ${frdt(v.at)} par ${esc(v.by)} : ${esc(v.motif)}</span></li>`).join('')}</ul></div>
    ${(s.documents || []).length ? `<div class="card"><h2>Fiche PDF</h2>${s.documents.map(d => `<p><a href="/api/sessions/${esc(s.id)}/pdf/${d.version}" target="_blank" rel="noopener">Ouvrir la version ${d.version}${d.version > 1 ? ' (avec avenant)' : ''}</a><br><span class="mono">${esc(d.sha256)}</span></p>`).join('')}
      <button class="btn" data-act="verify" data-id="${esc(s.id)}">Vérifier l’empreinte</button> <span id="verifyOut" class="note"></span></div>` : ''}
    ${canValidate ? `<div class="card"><h2>Décision RDFE</h2><label class="f">Motif en cas de renvoi<textarea id="motifRenvoi" rows="3"></textarea></label>
      <div class="actions" style="margin-top:8px"><button class="btn" data-act="renvoyer" data-id="${esc(s.id)}">Renvoyer à l’instructeur</button><button class="btn p" data-act="valider" data-id="${esc(s.id)}">Valider</button></div></div>` : ''}
    ${remoteSign ? `<div class="card"><h2>Votre signature</h2><p class="note">Signature à distance, dans les ${params().remotePilotSignatureHours} h suivant la signature de l’instructeur.</p><canvas class="sig" id="pad-pilote"></canvas>
      <div class="actions" style="margin-top:8px"><button class="btn" data-act="clearpad" data-r="pilote">Effacer</button><button class="btn p" data-act="remotesign">Signer</button></div></div>` : ''}
  </aside></div>`;
}

function avenantHtml(s, e) {
  const items = e.items.filter(i => i.kind === 'item');
  return `<div class="card"><h2>Avenant</h2><p class="note">La fiche signée n’est jamais réécrite : l’avenant décrit et trace les corrections, il est signé puis la fiche repart au RDFE.</p>
    <label class="f">Texte de l’avenant<textarea id="avText" rows="3"></textarea></label>
    <div id="avChanges" class="list" style="margin-top:8px"></div>
    <div class="fs" style="margin-top:8px"><label class="f">Item à corriger<select id="avItem"><option value="">—</option>${items.map(i => `<option value="${esc(i.id)}">${esc(i.numero)} ${esc(i.libelle.slice(0, 70))}</option>`).join('')}</select></label>
      <label class="f">T1<select id="avT1"><option value="">inchangé</option><option>+</option><option>-</option></select></label>
      <label class="f">T2<select id="avT2"><option value="">inchangé</option><option>+</option><option>-</option></select></label>
      <label class="f">Observation<input id="avObs" placeholder="inchangée si vide"></label></div>
    <button class="btn" data-act="avadd" style="margin-top:8px">Ajouter la correction</button>
    <h3 style="margin-top:14px">Signature de l’instructeur</h3><canvas class="sig" id="pad-avenant"></canvas>
    <div class="actions" style="margin-top:8px"><button class="btn" data-act="clearpad" data-r="avenant">Effacer</button><button class="btn p" data-act="avsign">Signer l’avenant et renvoyer au RDFE</button></div></div>`;
}
let avChanges = {};

// ================================================================== RDFE (F13, F15)
export async function rdfe() {
  if (!sync.reachable()) return '<div class="banner">La validation se fait en ligne.</div>';
  const [d, list] = await Promise.all([sync.api('GET', '/api/dashboard'), sync.api('GET', '/api/sessions')]);
  const q = list.filter(s => ['signee', 'envoyee'].includes(s.status));
  return `<div class="head"><div><h1>À valider</h1><div class="meta">Fiches signées reçues par mail et dans l’application</div></div><a class="btn" href="#/tableau">Tableau de bord</a></div>
  <div class="kpis"><div class="card kpi"><b>${q.length}</b>fiche(s) à valider</div><div class="card kpi"><b>${d.unread}</b>non lue(s)</div><div class="card kpi"><b>${d.byStatus.validee || 0}</b>validée(s)</div><div class="card kpi"><b>${d.partial.length}</b>avec item(s) en échec</div><div class="card kpi"><b>${d.notDone.length}</b>item(s) M non réalisé(s)</div></div>
  <div class="list">${q.length ? q.map(s => `<div class="card"><div class="row"><div><h3>${esc(s.nature)} · ${esc(s.pilotName)} · ${esc(s.annexe)} éd. ${esc(s.editionNumero)}</h3>
    <div class="meta">${esc(s.numero)} · ${fr(s.date)} · ${esc(s.instructorName)} · ${s.sentAt ? 'reçue le ' + frdt(s.sentAt) : 'envoi en cours'} · ${esc(s.verdict || '')}${s.nextExpiry ? ' · prochaine échéance ' + fr(s.nextExpiry) : ''} · ${s.notDoneCount} M non réalisé(s)${s.readAt ? '' : ' · <b>non lue</b>'}</div></div>${statusTag(s.status)}</div>
    <div class="actions" style="margin-top:10px"><a class="btn" href="#/seance/${esc(s.id)}">Voir la fiche</a>${s.documents && s.documents.length ? `<a class="btn" target="_blank" rel="noopener" href="/api/sessions/${esc(s.id)}/pdf/${s.documents[s.documents.length - 1].version}">PDF</a>` : ''}
    <input id="mot-${esc(s.id)}" placeholder="Motif en cas de renvoi" style="flex:1 1 220px;border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--bg)">
    <button class="btn" data-act="renvoyer" data-id="${esc(s.id)}">Renvoyer</button><button class="btn p" data-act="valider" data-id="${esc(s.id)}">Valider</button></div></div>`).join('') : '<p class="card">Aucune fiche en attente.</p>'}</div>`;
}

export async function tableau() {
  if (!sync.reachable()) return '<div class="banner">Le tableau de bord nécessite le réseau.</div>';
  const d = await sync.api('GET', '/api/dashboard');
  return `<div class="head"><div><h1>Tableau de bord</h1><div class="meta">Cycle ${d.cycle.start}–${d.cycle.end} · année en cours ${d.cycle.annee}</div></div>
  <div class="actions"><a class="btn" href="/api/export.csv">Export CSV</a></div></div>
  <div class="kpis"><div class="card kpi"><b>${d.total}</b>séance(s)</div><div class="card kpi"><b>${d.toValidate}</b>à valider</div><div class="card kpi"><b>${d.partial.length}</b>partial pass / ré-entraînement</div><div class="card kpi"><b>${d.notDone.length}</b>item(s) M non réalisé(s)</div><div class="card kpi"><b>${d.expiries.length}</b>échéance(s) à 90 jours</div>
  <div class="card kpi"><b>${d.mailDelayHours ? d.mailDelayHours.over24 : 0}</b>fiche(s) reçue(s) en plus de 24 h</div></div>
  <div class="grid2"><div class="list">
    <div class="card"><h2>Échéances à 90 jours</h2>${d.expiries.length ? `<table><thead><tr><th>Pilote</th><th>Annexe</th><th>Échéance</th></tr></thead><tbody>${d.expiries.map(x => `<tr><td>${esc(x.pilot)}</td><td>${esc(x.annexe)}</td><td>${x.expired ? '<span class="tag red">échue</span> ' : ''}${fr(x.expiry)}</td></tr>`).join('')}</tbody></table>` : '<p class="note">Aucune.</p>'}</div>
    <div class="card"><h2>Couverture des items sur le cycle</h2>${d.coverage.length ? `<table><thead><tr><th>Pilote</th><th>Annexe</th><th>Items réalisés</th><th></th></tr></thead><tbody>${d.coverage.map(c => `<tr><td>${esc(c.pilot)}</td><td>${esc(c.annexe)}</td><td>${c.done} / ${c.total}</td><td><div class="bar"><i style="width:${c.pct}%"></i></div></td></tr>`).join('')}</tbody></table>` : '<p class="note">Aucune séance signée sur le cycle.</p>'}</div>
    <div class="card"><h2>Items M non réalisés</h2>${d.notDone.length ? `<table><tbody>${d.notDone.map(x => `<tr><td><a href="#/seance/${esc(x.id)}">${esc(x.numero)}</a></td><td>${esc(x.pilot)}</td><td>${esc(x.item)}</td><td><i>${esc(x.motif)}</i></td></tr>`).join('')}</tbody></table>` : '<p class="note">Aucun.</p>'}</div>
  </div><aside class="list">
    <div class="card"><h2>Partial pass / ré-entraînement</h2>${d.partial.length ? d.partial.map(x => `<p><a href="#/seance/${esc(x.id)}">${esc(x.numero)}</a> · ${esc(x.pilot)} · ${esc(x.verdict)}</p>`).join('') : '<p class="note">Aucun.</p>'}</div>
    <div class="card"><h2>Vérifier un PDF reçu</h2><p class="note">Retrouve la fiche dont l’empreinte correspond au fichier.</p><input type="file" accept="application/pdf" data-ch="verifyfile"><p id="vfOut" class="note"></p></div>
    <div class="card"><h2>Par statut</h2>${Object.entries(d.byStatus).map(([k, v]) => `<p>${statusTag(k)} ${v}</p>`).join('')}</div>
  </aside></div>`;
}

// ================================================================== Bibliothèque (F01, F02, F03, F17)
export async function biblio() {
  let lib;
  if (sync.reachable()) lib = await sync.api('GET', '/api/library');
  else lib = { annexes: S.bundle.editions.map(e => ({ code: e.annexe, title: e.annexeTitle || e.title, editions: [{ ...e, nbItems: e.items.filter(i => i.kind === 'item').length }] })), scenarios: S.bundle.scenarios };
  const steps = { brouillon: 'Soumettre en revue', revue: 'Enregistrer l’approbation', approuvee: 'Mettre en vigueur' };
  const edRow = (a, e, i) => {
    const prev = a.editions[i + 1];
    return `<tr><td><b>${esc(a.code)}</b><div class="note">${esc(e.title)}</div></td><td>${esc(e.numero)}<div class="note">${fr(e.date)}${e.approvalRef ? ' · ' + esc(e.approvalRef) : ''}</div></td><td class="hidem">${e.nbItems}</td>
      <td>${D.ED_LABEL[e.status] ? `<span class="tag ${e.status === 'en_vigueur' ? 'ok' : e.status === 'archivee' ? '' : 'warn'}">${D.ED_LABEL[e.status]}</span>` : ''}</td>
      <td class="actions"><a class="btn" href="#/edition/${esc(e.id)}">Voir</a>${prev ? `<a class="btn" href="#/diff/${esc(prev.id)}/${esc(e.id)}">Comparer à ${esc(prev.numero)}</a>` : ''}
      ${e.status === 'en_vigueur' ? `<a class="btn" target="_blank" rel="noopener" href="/api/editions/${esc(e.id)}/vierge.pdf">Formulaire vierge PDF</a>` : ''}
      ${has('rdfe') && steps[e.status] ? `<button class="btn p" data-act="edstep" data-id="${esc(e.id)}" data-st="${e.status}">${steps[e.status]}</button>` : ''}
      ${has('rdfe') && e.status === 'revue' ? `<button class="btn" data-act="edback" data-id="${esc(e.id)}">Renvoyer en brouillon</button>` : ''}</td></tr>`;
  };
  return `<div class="head"><div><h1>Bibliothèque</h1><div class="meta">Une seule édition en vigueur par annexe ; les séances n’utilisent que celle-ci. L’application enregistre l’approbation obtenue par le circuit d’amendement, elle n’approuve rien seule.</div></div></div>
  ${sync.reachable() ? '' : '<div class="banner">Hors connexion : seules les éditions en vigueur gardées sur la tablette sont affichées.</div>'}
  <div class="tblwrap"><table><thead><tr><th>Annexe</th><th>Édition</th><th class="hidem">Items</th><th>Statut</th><th></th></tr></thead><tbody>
  ${lib.annexes.map(a => a.editions.map((e, i) => edRow(a, e, i)).join('')).join('')}</tbody></table></div>
  <div id="approve" class="card" hidden style="margin-top:12px"><h3>Enregistrer l’approbation</h3><div class="fs"><label class="f">Référence de l’approbation (amendement Manex D)<input id="apRef"></label><label class="f">Date de l’édition<input id="apDate" type="date"></label></div>
    <div class="actions" style="margin-top:8px"><button class="btn p" data-act="apok">Enregistrer</button><button class="btn" data-act="apcancel">Annuler</button></div></div>
  <h2 style="margin:22px 0 8px">Scénarios</h2>
  <div class="list">${lib.scenarios.length ? lib.scenarios.map(s => `<div class="card row"><div><b>${esc(s.title)}</b><div class="meta">éd. ${esc(s.numero)} · annexe ${esc(s.annexe)} · ${esc(s.annee)} / ${s.cycle} · ${esc(s.support)} · ${esc(s.variante)} · ${s.events.length} événements${s.approvalRef ? ' · ' + esc(s.approvalRef) : ''}</div></div>
    <div class="actions">${D.ED_LABEL[s.status] ? `<span class="tag ${s.status === 'en_vigueur' ? 'ok' : 'warn'}">${D.ED_LABEL[s.status]}</span>` : ''}${has('rdfe') && steps[s.status] ? `<button class="btn p" data-act="scstep" data-id="${esc(s.id)}" data-st="${s.status}">${steps[s.status]}</button>` : ''}</div></div>`).join('') : '<p class="card">Aucun scénario.</p>'}</div>
  ${has('rdfe', 'admin') && sync.reachable() ? `<h2 style="margin:22px 0 8px">Importer</h2><div class="fs" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))">
    <div class="card"><h3>Grille (texte structuré)</h3><p class="note">Une ligne par item : <span class="mono">1.1 | Libellé | 1s=M 1h=M | observation | mode</span>. L’édition est créée en brouillon.</p><input type="file" accept=".txt,text/plain" data-ch="impfile" data-t="grille"><textarea id="impGrille" rows="5" style="width:100%;margin-top:6px" placeholder="@annexe D.5.2.13 …"></textarea><button class="btn p" data-act="impgrille" style="margin-top:6px">Importer la grille</button><div id="impGrilleOut" class="note"></div></div>
    <div class="card"><h3>Scénario (JSON)</h3><p class="note">annexe, titre, edition, annee, cycle, support, variante, evenements[].</p><input type="file" accept=".json,application/json" data-ch="impfile" data-t="scen"><textarea id="impScen" rows="5" style="width:100%;margin-top:6px"></textarea><button class="btn p" data-act="impscen" style="margin-top:6px">Importer le scénario</button><div id="impScenOut" class="note"></div></div></div>` : ''}`;
}

export async function editionView(id) {
  const e = await edition(id);
  const col = S.editionCol && e.columns.some(c => c.k === S.editionCol) ? S.editionCol : null;
  const fake = col ? { column: col, variante: '', results: {} } : null;
  return `<div class="printhead"><div><b style="color:#e82224">SAF</b></div><div><b>ANNEXE ${esc(e.annexe)}</b><br>${esc(e.title)}</div><div>Éd. ${esc(e.numero)}<br>${fr(e.date)}</div></div>
  <div class="head noprint"><div><h1>${esc(e.annexe)} — ${esc(e.title)}</h1><div class="meta">Édition ${esc(e.numero)} · ${D.ED_LABEL[e.status] || ''}${e.approvalRef ? ' · ' + esc(e.approvalRef) : ''} · ${e.items.filter(i => i.kind === 'item').length} items</div>
    ${(e.changes || []).map(c => `<div class="note">${esc(c.text)}</div>`).join('')}</div>
  <div class="actions"><label class="pill">Colonne <select data-ch="edcol"><option value="">toutes</option>${e.columns.map(c => `<option value="${esc(c.k)}" ${col === c.k ? 'selected' : ''}>${esc(D.columnLabel(e, c.k))}</option>`).join('')}</select></label>
    <button class="btn" data-act="print">Imprimer le formulaire vierge</button><a class="btn" href="#/biblio">Retour</a></div></div>
  <p class="note noprint">Plan de reprise : le formulaire vierge de l’édition en vigueur s’imprime depuis la tablette, même sans réseau.</p>
  ${fake ? gridBlank(e, fake) : gridTable(e, null, true)}
  <div class="printhead" style="margin-top:10px;grid-template-columns:1fr 1fr"><div style="height:80px;text-align:left">Instructeur / examinateur :</div><div style="height:80px;text-align:left">Pilote :</div></div>`;
}
function gridBlank(e, s) {
  return `<div class="tblwrap"><table><thead><tr><th>Élément</th>${e.columns.map(c => `<th style="text-align:center">${esc(c.g)}<br>${esc(c.l)}</th>`).join('')}<th>T1</th><th>T2</th><th>Mode</th><th style="width:28%">Observation</th></tr></thead><tbody>
  ${e.items.map(it => it.kind !== 'item' ? `<tr class="${it.kind === 'section' ? 'sec' : 'sub'}"><td colspan="${e.columns.length + 5}">${esc(it.libelle)}</td></tr>`
    : `<tr class="${D.isRequired(it, s) ? 'm' : 'dim'}"><td class="lab"><b>${esc(it.numero)}</b> ${esc(it.libelle)}</td>${e.columns.map(c => `<td class="mk ${c.k === s.column ? 'cur' : ''}">${esc(it.marks[c.k] && it.marks[c.k] !== 'NA' ? it.marks[c.k] : '')}</td>`).join('')}<td></td><td></td><td>${esc(it.mode)}</td><td></td></tr>`).join('')}</tbody></table></div>`;
}

export async function diffView(a, b) {
  const d = await sync.api('GET', `/api/editions/${b}/diff/${a}`);
  const lab = { ajout: 'Ajouté', suppression: 'Supprimé', modif: 'Modifié' };
  return `<div class="head"><div><h1>Comparaison des éditions ${esc(d.from.numero)} → ${esc(d.to.numero)}</h1><div class="meta">${d.changes.length} modification(s)</div></div><a class="btn" href="#/biblio">Retour</a></div>
  <div class="tblwrap"><table><thead><tr><th>Type</th><th>Item</th><th>Avant</th><th>Après</th></tr></thead><tbody>
  ${d.changes.map(c => `<tr class="diff-${c.type}"><td>${lab[c.type]}${c.fields ? `<div class="note">${esc(c.fields.join(', '))}</div>` : ''}</td><td><b>${esc(c.item.numero)}</b></td>
    <td>${c.old ? esc(c.old.libelle) + `<div class="note">${esc(JSON.stringify(c.old.marks))}</div>` : c.type === 'suppression' ? esc(c.item.libelle) : ''}</td><td>${c.type !== 'suppression' ? esc(c.item.libelle) + `<div class="note">${esc(JSON.stringify(c.item.marks))}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="4">Aucune différence.</td></tr>'}</tbody></table></div>`;
}

// ================================================================== Journal (T05) et administration
export async function audit() {
  const a = await sync.api('GET', '/api/audit');
  return `<div class="head"><div><h1>Journal d’audit</h1><div class="meta">${a.integrity.ok ? `<span class="tag ok">chaîne intègre</span> ${a.integrity.checked} entrées vérifiées` : `<span class="tag red">chaîne rompue à l’entrée ${a.integrity.brokenAt}</span>`} · 300 dernières entrées</div></div></div>
  <div class="tblwrap"><table><thead><tr><th>#</th><th>Date</th><th>Utilisateur</th><th>Action</th><th>Objet</th><th>Détails</th></tr></thead><tbody>
  ${a.entries.map(x => `<tr><td>${x.seq}</td><td>${frdt(x.at)}</td><td>${esc(x.user)}</td><td>${esc(x.action)}</td><td class="mono">${x.objectType === 'session' ? `<a href="#/seance/${esc(x.objectId)}">${esc((x.objectId || '').slice(0, 8))}</a>` : esc((x.objectId || '').slice(0, 8))}</td><td class="mono">${esc(JSON.stringify(x.details)).slice(0, 220)}</td></tr>`).join('')}</tbody></table></div>`;
}

export async function admin() {
  const users = await sync.api('GET', '/api/users');
  const p = S.params;
  const R = ['instructeur', 'pilote', 'rdfe', 'rsc', 'admin'];
  return `<div class="head"><div><h1>Administration</h1><div class="meta">Comptes, rôles, habilitations TRI / TRE / CEL et paramètres</div></div></div>
  <div class="grid2"><div class="tblwrap"><table><thead><tr><th>Nom</th><th>Adresse</th><th>Rôles</th><th>Habilitations</th><th></th></tr></thead><tbody>
  ${users.map(u => `<tr><td>${esc(u.name)}${u.active ? '' : ' <span class="tag">inactif</span>'}</td><td>${esc(u.email)}</td><td>${esc(u.roles.join(', '))}</td><td class="note">${(u.qualifs || []).map(q => `${esc(q.q)} ${esc(q.helico)} → ${fr(q.expiry)}`).join('<br>')}</td><td><button class="btn" data-act="uedit" data-id="${esc(u.id)}">Modifier</button></td></tr>`).join('')}</tbody></table></div>
  <aside class="list"><div class="card" id="uform"><h2>Compte</h2><input type="hidden" id="uId">
    <label class="f">Nom<input id="uName"></label><label class="f">Adresse Microsoft 365<input id="uEmail" type="email"></label>
    <div class="checks">${R.map(r => `<label><input type="checkbox" class="uRole" value="${r}"> ${r}</label>`).join('')}</div>
    <label class="f" style="margin-top:8px">Habilitations (une par ligne : TRI | H145 D3 | 2028-01-31)<textarea id="uQual" rows="3"></textarea></label>
    <label class="checks"><input type="checkbox" id="uActive" checked> actif</label>
    <div class="actions" style="margin-top:8px"><button class="btn p" data-act="usave">Enregistrer</button><button class="btn" data-act="unew">Nouveau</button></div></div>
  <div class="card"><h2>Paramètres</h2>
    <label class="f">Année A1 du cycle<input id="pCycle" type="number" value="${p.cycleOrigin}"></label>
    <label class="f">Seuil de partial pass (items en échec)<input id="pPP" type="number" value="${p.partialPassMax}"></label>
    <label class="f">Signature pilote à distance (heures, 0 = sur place)<input id="pRemote" type="number" value="${p.remotePilotSignatureHours}"></label>
    <label class="f">Durée de conservation (ans)<input id="pRet" type="number" value="${p.retentionYears}"></label>
    <label class="f">Adresse du RDFE<input id="pRdfe" type="email" value="${esc(p.rdfeEmail)}"></label>
    <button class="btn p" data-act="psave" style="margin-top:8px">Enregistrer les paramètres</button></div></aside></div>`;
}

// ================================================================== actions
export const actions = {
  create,
  async pm(t) { if (locked()) return; setResult(t.dataset.i, t.dataset.t, t.dataset.v); refreshRow(t.dataset.i); saveSoon(0); },
  goto(t) {
    const tr = document.querySelector(`tr[data-num="${CSS.escape(t.dataset.num)}"]`);
    if (!tr) return toast('Item masqué par le filtre « items M seulement »');
    tr.scrollIntoView({ behavior: 'smooth', block: 'center' }); tr.classList.remove('flash'); void tr.offsetWidth; tr.classList.add('flash');
  },
  clearpad(t) { const p = pads[t.dataset.r]; if (p) p.clear(); },
  sign(t) { return doSign(t.dataset.r); },
  async remotesign() {
    const p = pads.pilote; if (!p || !p.isSigned()) return toast('Signature manuscrite requise');
    try { cur = await sync.api('POST', `/api/sessions/${cur.id}/sign`, { role: 'pilote', image: p.toDataURL(), device: device(), signedAt: new Date().toISOString() }); toast('Fiche signée'); render(); } catch (e) { toast(e.message); }
  },
  async verify(t) {
    const r = await sync.api('GET', `/api/sessions/${t.dataset.id}/verify`);
    $('#verifyOut').innerHTML = r.ok ? '<span class="tag ok">empreinte conforme</span>' : '<span class="tag red">fichier modifié ou absent</span>';
  },
  async valider(t) {
    try { await sync.api('POST', `/api/sessions/${t.dataset.id}/validate`, { decision: 'validee' }); cur = null; toast('Fiche validée et archivée'); render(); } catch (e) { toast(e.message); }
  },
  async renvoyer(t) {
    const m = ($('#mot-' + CSS.escape(t.dataset.id)) || $('#motifRenvoi')).value.trim();
    if (!m) return toast('Saisir un motif de renvoi');
    try { await sync.api('POST', `/api/sessions/${t.dataset.id}/validate`, { decision: 'renvoyee', motif: m }); cur = null; toast('Fiche renvoyée à l’instructeur'); render(); } catch (e) { toast(e.message); }
  },
  avadd() {
    const id = $('#avItem').value; if (!id) return toast('Choisir un item');
    const c = {}; if ($('#avT1').value) c.t1 = $('#avT1').value; if ($('#avT2').value) c.t2 = $('#avT2').value; if ($('#avObs').value.trim()) c.obs = $('#avObs').value.trim();
    if (!Object.keys(c).length) return toast('Aucune correction saisie');
    avChanges[id] = { ...(avChanges[id] || {}), ...c };
    const items = new Map(ced.items.map(i => [i.id, i]));
    $('#avChanges').innerHTML = Object.entries(avChanges).map(([k, v]) => `<div class="note">• ${esc(items.get(k).numero)} : ${esc(Object.entries(v).map(([f, x]) => `${f} → ${x}`).join(', '))}</div>`).join('');
  },
  async avsign() {
    const text = $('#avText').value.trim(); if (!text) return toast('Texte de l’avenant obligatoire');
    const p = pads.avenant; if (!p || !p.isSigned()) return toast('Signature manuscrite requise');
    const body = { id: uuid(), text, changes: avChanges, image: p.toDataURL(), signedAt: new Date().toISOString(), device: device() };
    cur = { ...cur, status: 'signee', avenants: [...cur.avenants, { ...body, numero: cur.avenants.length + 1, createdAt: body.signedAt }] };
    await store.put('session:' + cur.id, cur);
    await sync.enqueue({ type: 'avenant', id: cur.id, body });
    avChanges = {}; toast('Avenant signé : la fiche repart au RDFE'); render();
  },
  async edstep(t) {
    if (t.dataset.st === 'revue') { const a = $('#approve'); a.hidden = false; a.dataset.id = t.dataset.id; a.dataset.kind = 'edition'; a.scrollIntoView({ behavior: 'smooth' }); return; }
    try { await sync.api('POST', `/api/editions/${t.dataset.id}/transition`, { to: D.ED_NEXT[t.dataset.st] }); toast('Statut de l’édition mis à jour'); await refreshBundle(); render(); } catch (e) { toast(e.message); }
  },
  async edback(t) { try { await sync.api('POST', `/api/editions/${t.dataset.id}/transition`, { to: 'brouillon' }); render(); } catch (e) { toast(e.message); } },
  async scstep(t) {
    if (t.dataset.st === 'revue') { const a = $('#approve'); a.hidden = false; a.dataset.id = t.dataset.id; a.dataset.kind = 'scenario'; a.scrollIntoView({ behavior: 'smooth' }); return; }
    try { await sync.api('POST', `/api/scenarios/${t.dataset.id}/transition`, { to: D.ED_NEXT[t.dataset.st] }); toast('Statut du scénario mis à jour'); await refreshBundle(); render(); } catch (e) { toast(e.message); }
  },
  async apok() {
    const a = $('#approve');
    try { await sync.api('POST', `/api/${a.dataset.kind === 'scenario' ? 'scenarios' : 'editions'}/${a.dataset.id}/transition`, { to: 'approuvee', approvalRef: $('#apRef').value, date: $('#apDate').value || undefined }); toast('Approbation enregistrée'); render(); } catch (e) { toast(e.message); }
  },
  apcancel() { $('#approve').hidden = true; },
  async impgrille() {
    try { const e = await sync.api('POST', '/api/editions/import', $('#impGrille').value, { raw: true }); toast(`Édition ${e.numero} de ${e.annexe} importée en brouillon`); render(); }
    catch (e) { $('#impGrilleOut').innerHTML = `<span class="err">${esc(e.message)}</span>${e.body.errors ? '<ul>' + e.body.errors.slice(0, 20).map(x => `<li>${esc(x)}</li>`).join('') + '</ul>' : ''}`; }
  },
  async impscen() {
    let j; try { j = JSON.parse($('#impScen').value); } catch { return toast('JSON invalide'); }
    try { const s = await sync.api('POST', '/api/scenarios/import', j); toast(`Scénario « ${s.title} » importé en brouillon`); render(); }
    catch (e) { $('#impScenOut').innerHTML = `<span class="err">${esc(e.message)}</span>${e.body.errors ? '<ul>' + e.body.errors.slice(0, 20).map(x => `<li>${esc(x)}</li>`).join('') + '</ul>' : ''}`; }
  },
  print() { window.print(); },
  async uedit(t) {
    const u = (await sync.api('GET', '/api/users')).find(x => x.id === t.dataset.id);
    $('#uId').value = u.id; $('#uName').value = u.name; $('#uEmail').value = u.email; $('#uActive').checked = u.active;
    document.querySelectorAll('.uRole').forEach(c => { c.checked = u.roles.includes(c.value); });
    $('#uQual').value = (u.qualifs || []).map(q => `${q.q} | ${q.helico} | ${q.expiry || ''}`).join('\n');
    $('#uform').scrollIntoView({ behavior: 'smooth' });
  },
  unew() { ['#uId', '#uName', '#uEmail', '#uQual'].forEach(s => { $(s).value = ''; }); document.querySelectorAll('.uRole').forEach(c => { c.checked = false; }); },
  async usave() {
    const qualifs = $('#uQual').value.split('\n').map(l => l.split('|').map(x => x.trim())).filter(x => x[0]).map(([q, helico, expiry]) => ({ q, helico, expiry }));
    try {
      await sync.api('POST', '/api/users', { id: $('#uId').value || undefined, name: $('#uName').value, email: $('#uEmail').value, roles: [...document.querySelectorAll('.uRole:checked')].map(c => c.value), qualifs, active: $('#uActive').checked });
      toast('Compte enregistré'); render();
    } catch (e) { toast(e.message); }
  },
  async psave() {
    try {
      S.params = await sync.api('PUT', '/api/params', { cycleOrigin: Number($('#pCycle').value), partialPassMax: Number($('#pPP').value), remotePilotSignatureHours: Number($('#pRemote').value), retentionYears: Number($('#pRet').value), rdfeEmail: $('#pRdfe').value.trim() });
      toast('Paramètres enregistrés');
    } catch (e) { toast(e.message); }
  },
};

export const changes = {
  onlyM(t) { S.onlyM = t.checked; const b = $('#gridBody'); if (b) b.innerHTML = ced.items.map(it => rowHtml(it, cur, ced, locked())).join(''); },
  opening(t) { cur.opening[t.dataset.k] = t.checked; saveSoon(0); },
  mode(t) { (cur.results[t.dataset.i] = cur.results[t.dataset.i] || {}).mode = t.value; saveSoon(0); },
  obs(t) { (cur.results[t.dataset.i] = cur.results[t.dataset.i] || {}).obs = t.value; saveSoon(); },
  ev(t) {
    const k = Number(t.dataset.k), ev = csc.events[k];
    if (t.checked) {
      cur.events = [...new Set([...cur.events, k])];
      for (const n of ev.items) { const it = ced.items.find(i => i.kind === 'item' && i.numero === n); if (it && !(cur.results[it.id] || {}).t1 && !D.isNotApplicable(it, cur)) { setResult(it.id, 't1', '+'); refreshRow(it.id); } }
    } else cur.events = cur.events.filter(z => z !== k);
    t.closest('.ev').classList.toggle('done', t.checked);
    saveSoon(0); toast('Événement enregistré', 1200);
  },
  motif(t) { const r = cur.results[t.dataset.i] = cur.results[t.dataset.i] || {}; r.motif = t.value; r.nr = !!t.value.trim(); if (r.nr) { r.t1 = ''; r.t2 = ''; } saveSoon(0); rerenderSoon(); },
  time(t) { cur.times[t.dataset.k] = t.value.trim(); saveSoon(0); rerenderSoon(); },
  prev(t) { cur.prevExpiry = t.value; saveSoon(0); rerenderSoon(); },
  resultFinal(t) { cur.resultFinal = t.value; saveSoon(0); rerenderSoon(); },
  justif(t) { cur.resultJustif = t.value; saveSoon(0); rerenderSoon(); },
  edcol(t) { S.editionCol = t.value; render(); },
  async impfile(t) { const f = t.files[0]; if (!f) return; $(t.dataset.t === 'grille' ? '#impGrille' : '#impScen').value = await f.text(); },
  async verifyfile(t) {
    const f = t.files[0]; if (!f) return;
    const r = await sync.api('POST', '/api/verify-pdf', await f.arrayBuffer(), { raw: true });
    $('#vfOut').innerHTML = r.match ? `<span class="tag ok">conforme</span> fiche ${esc(r.match.numero)}, version ${r.match.version}` : `<span class="tag red">aucune fiche archivée ne correspond</span> <span class="mono">${esc(r.sha256)}</span>`;
  },
};
let rr = null;
function rerenderSoon() { clearTimeout(rr); rr = setTimeout(() => { const a = document.activeElement; const sel = a && a.dataset && a.dataset.ch ? `[data-ch="${a.dataset.ch}"]${a.dataset.k ? `[data-k="${a.dataset.k}"]` : ''}${a.dataset.i ? `[data-i="${a.dataset.i}"]` : ''}` : null; render().then(() => { const el = sel && document.querySelector(sel); if (el) el.focus(); }); }, 50); }

// ================================================================== après affichage
let poll = null;
export function after(name) {
  clearTimeout(poll);
  // Fiche signée en attente d'envoi : on suit l'envoi du mail au RDFE.
  if (name === 'seance' && cur && cur.status === 'signee' && sync.reachable() && !document.querySelector('main canvas, main textarea')) {
    const id = cur.id;
    poll = setTimeout(() => { if (S.route.name === 'seance' && S.route.args[0] === id) render(); }, 4000);
  }
  if (name === 'nouvelle' && $('#nEd')) { nouvelleRefresh(); ['#nEd', '#nDate', '#nSup', '#nVar'].forEach(s => $(s).addEventListener('change', nouvelleRefresh)); }
  for (const r of ['instructeur', 'pilote', 'avenant']) { const c = document.getElementById('pad-' + r); pads[r] = c ? pad(c) : null; }
  const det = document.querySelector('details[data-audit]');
  if (det) det.addEventListener('toggle', async () => {
    if (!det.open) return;
    const a = await sync.api('GET', '/api/audit?objet=' + encodeURIComponent(det.dataset.audit));
    $('#ficheAudit').innerHTML = `<table>${a.entries.map(x => `<tr><td>${frdt(x.at)}</td><td>${esc(x.user)}</td><td>${esc(x.action)}</td></tr>`).join('')}</table>`;
  }, { once: true });
}

export async function refreshBundle() {
  if (!sync.reachable()) return;
  try { S.bundle = await sync.api('GET', '/api/library/offline'); await store.put('bundle', S.bundle); } catch { /* garde la copie locale */ }
}

export function resetCurrent() { cur = null; ced = null; csc = null; }
export const current = () => cur;
let render = async () => {};
export function setRender(fn) { render = fn; }
