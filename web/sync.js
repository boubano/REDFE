// Accès serveur et synchronisation de la file locale (F07, T02).
// Chaque modification est d'abord écrite sur la tablette, puis rejouée dans l'ordre vers le serveur.
// Une séance n'a qu'un instructeur : la dernière révision de la tablette fait foi, pas de conflit possible.
import * as store from './store.js';

export const state = { online: navigator.onLine, forcedOffline: false, syncing: false, authLost: false, lastSync: null, errors: [] };
const listeners = new Set();
export const onChange = fn => listeners.add(fn);
const emit = () => listeners.forEach(fn => fn());

export class ApiError extends Error { constructor(status, body) { super(body.error || 'Erreur ' + status); this.status = status; this.body = body; } }

export function reachable() { return state.online && !state.forcedOffline && !state.authLost; }

export async function api(method, path, body, { raw = false } = {}) {
  let res;
  try {
    res = await fetch(path, { method, credentials: 'same-origin', headers: { 'x-echl': '1', ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  } catch (e) { const err = new ApiError(0, { error: 'Réseau indisponible' }); err.network = true; throw err; }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.blob();
  if (res.status === 401 && !path.startsWith('/api/me')) { state.authLost = true; emit(); }
  if (!res.ok) throw new ApiError(res.status, data instanceof Blob ? {} : data);
  return data;
}

// ------------------------------------------------------------------ file d'attente
export async function queue() { return (await store.get('queue')) || []; }
let qlock = Promise.resolve();
function withQueue(fn) { const p = qlock.then(async () => { const q = await queue(); const r = await fn(q); await store.put('queue', q); emit(); return r; }); qlock = p.catch(() => {}); return p; }

/** Enregistre la séance sur la tablette et planifie son envoi. */
export async function saveSession(s) {
  const prev = await store.get('session:' + s.id);
  if (prev && prev.numero && !s.numero) s.numero = prev.numero; // numéro attribué par le serveur entre-temps
  s.rev = Math.max(s.rev || 0, prev ? prev.rev || 0 : 0) + 1;
  s.savedAt = new Date().toISOString();
  await store.put('session:' + s.id, s);
  await withQueue(q => { if (!q.some(o => o.type === 'put' && o.id === s.id)) q.push({ type: 'put', id: s.id }); });
  schedule();
  return s;
}

export async function enqueue(op) { await withQueue(q => { q.push({ ...op, at: new Date().toISOString() }); }); schedule(); }
export async function localSession(id) { return store.get('session:' + id); }
export async function pendingCount() { return (await queue()).length; }

let timer = null;
export function schedule(delay = 400) { clearTimeout(timer); timer = setTimeout(syncNow, delay); }

export async function syncNow() {
  if (state.syncing || !reachable()) return;
  state.syncing = true; state.synced = 0; emit();
  try {
    for (;;) {
      const q = await queue();
      if (!q.length) break;
      const op = q[0];
      try {
        const done = await runOp(op);
        // Si la séance a encore été modifiée pendant l'envoi, l'opération reste en tête et repart.
        if (done !== false) await withQueue(qq => { if (qq[0] && qq[0].type === op.type && qq[0].id === op.id) qq.shift(); });
        if (done !== false) state.synced++;
      } catch (e) {
        if (e.network || e.status === 401 || e.status >= 500) break; // on réessaiera
        // Refus métier : l'opération est retirée, la version serveur fait foi et l'erreur est signalée.
        state.errors.push({ id: op.id, type: op.type, message: e.message, details: e.body && (e.body.blocking || e.body.errors) });
        await withQueue(qq => { qq.shift(); });
        try { const srv = await api('GET', '/api/sessions/' + op.id); const loc = await localSession(op.id); await store.put('session:' + op.id, { ...srv, rev: Math.max(srv.rev, loc ? loc.rev : 0) }); } catch { /* séance inconnue du serveur */ }
      }
    }
    state.lastSync = new Date();
  } finally { state.syncing = false; emit(); }
}

async function runOp(op) {
  if (op.type === 'put') {
    const s = await localSession(op.id);
    if (!s) return;
    const r = await api('PUT', '/api/sessions/' + s.id, s);
    const cur = await localSession(op.id);
    if (cur.rev > s.rev) { await store.put('session:' + s.id, { ...cur, numero: r.session.numero, column: r.session.column }); return false; }
    // Signatures faites hors ligne et pas encore transmises : l'état local (verrouillé) est conservé.
    const signedLocally = cur.localSigs && cur.localSigs.length;
    await store.put('session:' + s.id, signedLocally
      ? { ...cur, numero: r.session.numero, column: r.session.column, pilotName: r.session.pilotName, instructorName: r.session.instructorName }
      : { ...r.session, rev: Math.max(r.session.rev, cur.rev) });
  } else if (op.type === 'sign') {
    const r = await api('POST', `/api/sessions/${op.id}/sign`, { role: op.role, image: op.image, signedAt: op.signedAt, device: op.device, contentHash: op.contentHash });
    const cur = await localSession(op.id);
    await store.put('session:' + op.id, { ...r, rev: Math.max(r.rev, cur ? cur.rev : 0), localSigs: (cur && cur.localSigs || []).filter(x => x.role !== op.role) });
  } else if (op.type === 'avenant') {
    const r = await api('POST', `/api/sessions/${op.id}/avenants`, op.body);
    await store.put('session:' + op.id, { ...r, localSigs: [] });
  }
}

addEventListener('online', () => { state.online = true; emit(); schedule(0); });
addEventListener('offline', () => { state.online = false; emit(); });
setInterval(() => schedule(0), 30000);
