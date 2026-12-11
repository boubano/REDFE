// Règles métier partagées entre la tablette (hors ligne) et le serveur.
// Module ES sans dépendance : chargé tel quel par le navigateur et par Node.

export const STATUS = Object.freeze({
  EN_COURS: 'en_cours',
  ATTENTE_PILOTE: 'attente_pilote',
  SIGNEE: 'signee',
  ENVOYEE: 'envoyee',
  VALIDEE: 'validee',
  RENVOYEE: 'renvoyee',
});

export const STATUS_LABEL = {
  en_cours: 'en cours', attente_pilote: 'attente signature pilote', signee: 'signée',
  envoyee: 'envoyée au RDFE', validee: 'validée', renvoyee: 'renvoyée',
};

export const ED_STATUS = Object.freeze(['brouillon', 'revue', 'approuvee', 'en_vigueur', 'archivee']);
export const ED_LABEL = { brouillon: 'Brouillon', revue: 'En revue RDFE', approuvee: 'Approuvée', en_vigueur: 'En vigueur', archivee: 'Archivée' };
export const ED_NEXT = { brouillon: 'revue', revue: 'approuvee', approuvee: 'en_vigueur' };

export const OPENING_CHECKS = [
  ['licence', 'Licence'],
  ['medical', 'Certificat médical'],
  ['carnet', 'Carnet de vol'],
  ['sade', 'SADE'],
  ['recency', 'Recency Air Maestro'],
  ['qrh', 'Check-list SAF et QRH SAF à bord / au FSTD'],
];

export const MODES = ['vol', 'simulé', 'sol', 'NC'];

export const DEFAULT_PARAMS = Object.freeze({
  cycleOrigin: 2025,          // année A1 du cycle de 3 ans
  partialPassMax: 5,          // seuil de partial pass (point ouvert : à fixer au Manex D)
  remotePilotSignatureHours: 0, // 0 = signature sur place obligatoire ; 48 = signature à distance sous 48 h
  retentionYears: 5,
  rdfeEmail: 'rdfe@saf-helicopteres.fr',
});

/** A1 / A2 / A3 déduit de l'année civile de la séance. */
export function cycleYear(dateISO, origin = DEFAULT_PARAMS.cycleOrigin) {
  const y = Number(String(dateISO).slice(0, 4));
  return (((y - origin) % 3) + 3) % 3 + 1;
}

export function isFstd(support) { return /fstd|ffs|fnpt|sim/i.test(support || ''); }

/**
 * Colonne de la grille à utiliser : année du cycle, puis Sim / Hel selon le support.
 * Renvoie null si l'édition n'a pas de colonne d'année (ex. cycle P / I de l'AS350) :
 * l'instructeur choisit alors la colonne.
 */
export function resolveColumn(edition, dateISO, support, origin) {
  const n = String(cycleYear(dateISO, origin));
  const keys = edition.columns.map(c => c.k);
  if (keys.includes(n)) return n;
  const k = n + (isFstd(support) ? 's' : 'h');
  return keys.includes(k) ? k : null;
}

export function columnLabel(edition, key) {
  const c = edition.columns.find(c => c.k === key);
  return c ? `${c.g}${c.l ? ' ' + c.l : ''}` : key || '';
}

const isMark = v => v && v !== 'NA' && v !== 'X';

/** Items obligatoires de la séance : colonne de l'année (+ colonne NVIS en variante NVIS). */
export function requiredItems(edition, session) {
  const cols = [session.column];
  if (session.variante === 'NVIS' && edition.columns.some(c => c.k === 'N')) cols.push('N');
  return edition.items.filter(it => it.kind === 'item' && cols.some(c => isMark(it.marks[c])));
}

export function isRequired(item, session) {
  if (item.kind !== 'item') return false;
  if (isMark(item.marks[session.column])) return true;
  return session.variante === 'NVIS' && isMark(item.marks.N);
}

export function isNotApplicable(item, session) {
  return item.marks[session.column] === 'NA';
}

/** Résultats effectifs : résultats signés + corrections des avenants, dans l'ordre. */
export function effectiveResults(session) {
  const res = structuredCloneSafe(session.results || {});
  for (const av of session.avenants || []) {
    for (const [id, ch] of Object.entries(av.changes || {})) res[id] = { ...(res[id] || {}), ...ch };
  }
  return res;
}

function structuredCloneSafe(o) { return JSON.parse(JSON.stringify(o)); }

export function verdictLabel(nature, fails, max) {
  if (nature === 'EHL') return fails === 0 ? 'Objectifs atteints' : fails <= max ? 'Ré-entraînement d’items' : 'Vol complémentaire d’EHL';
  return fails === 0 ? 'Réussite' : fails <= max ? 'Partial pass' : 'Échec';
}

export function stats(edition, session, params = DEFAULT_PARAMS) {
  const res = effectiveResults(session);
  const M = requiredItems(edition, session);
  const done = M.filter(it => res[it.id] && (res[it.id].t1 || res[it.id].nr));
  const missing = M.filter(it => {
    const r = res[it.id];
    return !(r && (r.t1 || (r.nr && String(r.motif || '').trim())));
  });
  const fails = edition.items.filter(it => res[it.id] && res[it.id].t1 === '-' && res[it.id].t2 !== '+');
  const notDone = M.filter(it => res[it.id] && res[it.id].nr && !res[it.id].t1);
  return { required: M, done, missing, fails, notDone, verdict: verdictLabel(session.nature, fails.length, params.partialPassMax) };
}

// ---------------------------------------------------------------- durées
export function parseDuration(s) {
  if (s === undefined || s === null || String(s).trim() === '') return null;
  const m = String(s).trim().match(/^(\d{1,2})[:h](\d{2})$/);
  if (!m || Number(m[2]) > 59) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Contrôles avant signature (F09). Renvoie { blocking: [...], warnings: [...] }.
 */
export function closureChecks(edition, session, scenario, params = DEFAULT_PARAMS) {
  const blocking = [], warnings = [];
  const st = stats(edition, session, params);
  const t = session.times || {};
  if (!OPENING_CHECKS.every(([k]) => session.opening && session.opening[k])) blocking.push('Contrôles d’ouverture incomplets');
  if (st.missing.length) blocking.push(`${st.missing.length} item(s) M sans résultat ni motif de non-réalisation`);
  const vol = parseDuration(t.vol), nuit = parseDuration(t.nuit), nvis = parseDuration(t.nvis), ifr = parseDuration(t.ifr);
  if (vol === null) blocking.push('Temps de vol / séance non renseigné');
  for (const [k, v] of [['vol', vol], ['nuit', nuit], ['NVIS', nvis], ['IFR', ifr]]) if (Number.isNaN(v)) blocking.push(`Durée ${k} invalide (format h:mm)`);
  const nightEvents = scenario && scenario.events.some(e => e.nuit);
  if ((nightEvents || session.variante === 'NVIS') && !(nuit > 0)) blocking.push('Temps de nuit requis (scénario de nuit ou NVIS)');
  if (session.variante === 'NVIS' && !(nvis > 0)) blocking.push('Temps NVIS requis');
  if (session.variante === 'IFR' && !(ifr > 0)) blocking.push('Temps IFR requis');
  for (const [k, v] of [['nuit', nuit], ['NVIS', nvis], ['IFR', ifr]]) if (v > 0 && vol > 0 && v > vol) blocking.push(`Temps ${k} supérieur au temps total`);
  if (session.resultFinal && session.resultFinal !== st.verdict && !String(session.resultJustif || '').trim())
    blocking.push('Justification requise : résultat retenu différent du résultat proposé');
  if (st.fails.length) warnings.push(`${st.fails.length} item(s) en échec non repris en T2`);
  if (st.notDone.length) warnings.push(`${st.notDone.length} item(s) M non réalisé(s) : signalés au RDFE`);
  if ((session.nature === 'CHL' || session.nature === 'CEL') && !session.prevExpiry) warnings.push('Échéance précédente non renseignée : calcul depuis la date du contrôle');
  return { blocking, warnings, stats: st };
}

// ---------------------------------------------------------------- ORO.FC.230
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
/** Dernier jour du mois (m de 1 à 12, débordements acceptés). */
export function endOfMonth(y, m) {
  const yy = y + Math.floor((m - 1) / 12), mm = ((m - 1) % 12 + 12) % 12 + 1;
  const d = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return iso(yy, mm, d);
}

/**
 * Prochaine échéance d'un contrôle hors ligne (ORO.FC.230) :
 * validité de 6 mois civils comptés à partir de la fin du mois du contrôle ;
 * si le contrôle est fait dans les 3 derniers mois de validité du précédent,
 * la nouvelle période court à partir de l'ancienne échéance.
 * Renvoie { expiry, from: 'controle' | 'echeance_precedente' }.
 */
export function nextExpiry(checkDateISO, prevExpiryISO) {
  const [y, m] = checkDateISO.split('-').map(Number);
  if (prevExpiryISO) {
    const [py, pm] = prevExpiryISO.split('-').map(Number);
    const prevEnd = endOfMonth(py, pm);            // une échéance est toujours une fin de mois
    const windowStart = iso(py + Math.floor((pm - 3) / 12), ((pm - 3) % 12 + 12) % 12 + 1, 1); // 1er jour du 3e mois avant la fin
    if (checkDateISO >= windowStart && checkDateISO <= prevEnd) return { expiry: endOfMonth(py, pm + 6), from: 'echeance_precedente' };
  }
  return { expiry: endOfMonth(y, m + 6), from: 'controle' };
}

export function expiryFor(session, verdict) {
  if (session.nature === 'EHL') return null;
  if (verdict !== 'Réussite') return null;
  return nextExpiry(session.date, session.prevExpiry || null);
}

// ---------------------------------------------------------------- empreinte
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined && v[k] !== '' && v[k] !== null && v[k] !== false)
      .map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

/** Contenu signé d'une fiche : ce que l'instructeur et le pilote attestent. */
export function signedContent(session) {
  const results = {};
  for (const [id, r] of Object.entries(session.results || {})) {
    const c = { t1: r.t1, t2: r.t2, mode: r.mode, obs: r.obs, nr: r.nr, motif: r.nr ? r.motif : undefined };
    if (canonical(c) !== '{}') results[id] = c;
  }
  return {
    id: session.id, editionId: session.editionId, scenarioId: session.scenarioId, pilotId: session.pilotId,
    instructorId: session.instructorId, nature: session.nature, kind: session.kind, variante: session.variante,
    support: session.support, aircraft: session.aircraft, date: session.date, column: session.column,
    opening: session.opening, times: session.times, prevExpiry: session.prevExpiry, events: [...(session.events || [])].sort((a, b) => a - b),
    resultFinal: session.resultFinal, resultJustif: session.resultJustif, results,
  };
}

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function contentHash(session) { return sha256Hex(canonical(signedContent(session))); }

export function contentHashAvenant(session, avenant) {
  return sha256Hex(canonical({ base: session.contentHash, text: avenant.text, changes: avenant.changes, id: avenant.id }));
}

// ---------------------------------------------------------------- import des grilles
/**
 * Lit une grille au format texte structuré (une ligne par item, marques par colonne).
 *   @annexe D.5.2.13           @colonnes 1s=A1:Sim | 1h=A1:Hel | N=NVIS
 *   § Rubrique | note          §§ Sous-rubrique | note
 *   1.1 | Libellé | 1s=M 1h=M | observation type | mode imposé
 */
export function parseGrille(text) {
  const meta = { modifications: [] }, items = [], errors = [];
  let rubrique = '', ord = 0;
  text.split(/\r?\n/).forEach((raw, ln) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    if (line.startsWith('@')) {
      const sp = line.indexOf(' ');
      const k = sp < 0 ? line.slice(1) : line.slice(1, sp), v = sp < 0 ? '' : line.slice(sp + 1).trim();
      if (k === 'colonnes') meta.columns = v.split('|').map(s => s.trim()).filter(Boolean).map(s => {
        const [key, rest = ''] = s.split('='); const [g, l = ''] = rest.split(':');
        return { k: key.trim(), g: g.trim(), l: l.trim() };
      });
      else if (k === 'decisions') meta.decisions = v.split('|').map(s => s.trim()).filter(Boolean);
      else if (k === 'modifications') meta.modifications.push(v);
      else if (k === 'consignes') meta.consignes = (meta.consignes ? meta.consignes + '\n' : '') + v;
      else if (k === 'seuil_partial_pass') meta.partialPassMax = Number(v);
      else meta[k] = v;
      return;
    }
    if (line.startsWith('§')) {
      const sub = line.startsWith('§§');
      const [title, note = ''] = line.replace(/^§§?\s*/, '').split('|').map(s => s.trim());
      if (!sub) rubrique = title;
      items.push({ ord: ord++, kind: sub ? 'subsection' : 'section', rubrique, numero: '', libelle: title, marks: {}, observation: note, mode: '' });
      return;
    }
    const f = line.split('|').map(s => s.trim());
    if (f.length < 2 || !f[0]) { errors.push(`ligne ${ln + 1} : format invalide`); return; }
    const marks = {};
    for (const tok of (f[2] || '').split(/\s+/).filter(Boolean)) {
      const [k, v] = tok.split('=');
      if (!v || !['M', 'M*', 'X', 'P', 'I', 'NA'].includes(v)) errors.push(`ligne ${ln + 1} : marque invalide « ${tok} »`);
      else marks[k] = v;
    }
    if (f[4] && !MODES.includes(f[4])) errors.push(`ligne ${ln + 1} : mode imposé invalide « ${f[4]} »`);
    items.push({ ord: ord++, kind: 'item', rubrique, numero: f[0], libelle: f[1], marks, observation: f[3] || '', mode: f[4] || '' });
  });
  for (const k of ['annexe', 'titre', 'nature', 'edition', 'columns']) if (!meta[k]) errors.push(`en-tête @${k === 'columns' ? 'colonnes' : k} manquant`);
  if (meta.nature && !['CHL', 'EHL', 'CEL'].includes(meta.nature)) errors.push('@nature doit valoir CHL, EHL ou CEL');
  if (meta.columns) {
    const keys = new Set(meta.columns.map(c => c.k));
    items.forEach(it => Object.keys(it.marks).forEach(k => { if (!keys.has(k)) errors.push(`item ${it.numero} : colonne inconnue « ${k} »`); }));
  }
  const nums = items.filter(i => i.kind === 'item').map(i => i.numero);
  const dup = nums.filter((n, i) => nums.indexOf(n) !== i);
  if (dup.length) errors.push('numéros d’item en double : ' + [...new Set(dup)].join(', '));
  return { meta, items, errors };
}

/** Comparaison de deux éditions (F03) : items ajoutés, supprimés, modifiés, par numéro. */
export function diffEditions(a, b) {
  const key = it => it.kind === 'item' ? 'i:' + it.numero : 's:' + it.libelle;
  const A = new Map(a.items.map(i => [key(i), i])), B = new Map(b.items.map(i => [key(i), i]));
  const out = [];
  for (const it of b.items) {
    const old = A.get(key(it));
    if (!old) out.push({ type: 'ajout', item: it });
    else {
      const fields = ['libelle', 'observation', 'mode'].filter(f => (old[f] || '') !== (it[f] || ''));
      if (canonical(old.marks) !== canonical(it.marks)) fields.push('marks');
      if (fields.length) out.push({ type: 'modif', item: it, old, fields });
    }
  }
  for (const it of a.items) if (!B.has(key(it))) out.push({ type: 'suppression', item: it });
  return out;
}
