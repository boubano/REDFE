// État de l'application, accès aux données (serveur ou tablette) et utilitaires d'affichage.
import * as store from './store.js';
import * as sync from './sync.js';

export const S = { me: null, params: null, authMode: 'oidc', bundle: { editions: [], scenarios: [] }, users: [], list: [], onlyM: false, route: { name: '', args: [] } };

export const $ = s => document.querySelector(s);
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fr = d => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
export const frdt = d => (d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const has = (...r) => !!S.me && r.some(x => S.me.roles.includes(x));
export const go = hash => { if (location.hash === '#' + hash) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = hash; };

export function toast(m, ms = 2800) {
  const t = $('#toast'); t.textContent = m; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, ms);
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function device() {
  const ua = navigator.userAgent;
  const kind = /iPad|Macintosh.*Mobile|Macintosh.*Safari.*(?!Chrome)/.test(ua) && 'ontouchend' in document ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'PC Windows' : /Mac/.test(ua) ? 'Mac' : 'navigateur';
  return `${kind} · ${navigator.onLine ? 'en ligne' : 'hors ligne'}`;
}

// ------------------------------------------------------------------ données
/** Liste des séances : copie serveur (en cache) complétée par les séances de la tablette. */
export async function loadList() {
  if (sync.reachable()) {
    try { S.list = await sync.api('GET', '/api/sessions'); await store.put('list', S.list); } catch (e) { if (!e.network && e.status !== 401) throw e; S.list = (await store.get('list')) || []; }
  } else S.list = (await store.get('list')) || [];
  const locals = await Promise.all((await store.keys('session:')).map(k => store.get(k)));
  const byId = new Map(S.list.map(s => [s.id, s]));
  for (const l of locals.filter(Boolean)) {
    const srv = byId.get(l.id);
    if (!srv || (l.rev || 0) >= (srv.rev || 0) || (l.localSigs && l.localSigs.length)) byId.set(l.id, { ...srv, ...l, local: true });
  }
  return [...byId.values()].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
}

/** Séance complète : la copie de la tablette si elle est au moins aussi récente, sinon le serveur. */
export async function loadSession(id) {
  const local = await sync.localSession(id);
  if (sync.reachable()) {
    try {
      const srv = await sync.api('GET', '/api/sessions/' + id);
      const pending = (await sync.queue()).some(o => o.id === id);
      if (local && (pending || (local.rev || 0) > srv.rev || (local.localSigs && local.localSigs.length))) return local;
      // On garde une copie locale des séances de l'instructeur (reprise hors ligne).
      if (srv.instructorId === S.me.id || local) await store.put('session:' + id, srv);
      return srv;
    } catch (e) { if (!local && !e.network) throw e; }
  }
  if (!local) throw new Error('Séance non disponible hors connexion');
  return local;
}

export async function edition(id) {
  const inForce = S.bundle.editions.find(e => e.id === id);
  if (inForce) return inForce;
  const cached = await store.get('edition:' + id);
  if (cached) return cached;
  const e = await sync.api('GET', '/api/editions/' + id);
  await store.put('edition:' + id, e);
  return e;
}

export const scenario = id => S.bundle.scenarios.find(s => s.id === id) || null;
export const userName = id => (S.users.find(u => u.id === id) || {}).name || '';
export const editionOf = annexe => S.bundle.editions.find(e => e.annexe === annexe);

export function statusTag(st) {
  const cls = { en_cours: 'warn', attente_pilote: 'warn', signee: 'warn', envoyee: 'red', validee: 'ok', renvoyee: 'red' }[st] || '';
  const lab = { en_cours: 'en cours', attente_pilote: 'attente signature pilote', signee: 'signée', envoyee: 'envoyée', validee: 'validée', renvoyee: 'renvoyée' }[st] || st;
  return `<span class="tag ${cls}">${esc(lab)}</span>`;
}
