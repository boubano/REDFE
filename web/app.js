// Démarrage, connexion, navigation et routeur.
import * as store from './store.js';
import * as sync from './sync.js';
import * as V from './views.js';
import { S, $, esc, has, go, toast } from './ui.js';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

const NAV = [
  ['rdfe', 'À valider', ['rdfe']],
  ['seances', 'Mes séances', ['instructeur']],
  ['seances', 'Mes fiches', ['pilote'], ['instructeur', 'rdfe', 'rsc']],
  ['seances', 'Toutes les séances', ['rdfe', 'rsc'], ['instructeur']],
  ['tableau', 'Tableau de bord', ['rdfe', 'rsc']],
  ['biblio', 'Bibliothèque', ['instructeur', 'rdfe', 'rsc', 'admin']],
  ['audit', 'Journal', ['rsc', 'admin', 'rdfe']],
  ['admin', 'Administration', ['admin']],
];
const home = () => (has('rdfe') ? 'rdfe' : has('instructeur', 'pilote') ? 'seances' : has('rsc') ? 'tableau' : 'admin');

const ROUTES = {
  seances: () => V.seances(), nouvelle: () => V.nouvelle(), rdfe: () => V.rdfe(), tableau: () => V.tableau(), biblio: () => V.biblio(),
  audit: () => V.audit(), admin: () => V.admin(),
  seance: (id, sub) => (sub === 'cloture' ? V.cloture(id) : sub === 'signatures' ? V.signatures(id) : V.seance(id)),
  edition: id => V.editionView(id), diff: (a, b) => V.diffView(a, b),
};

function parse() {
  const [name, ...args] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { name: name || home(), args };
}

let renderSeq = 0;
async function render() {
  if (!S.me) return;
  const seq = ++renderSeq;
  const r = S.route = parse();
  const view = ROUTES[r.name] || ROUTES[home()];
  const nav = NAV.filter(([, , roles, not]) => has(...roles) && !(not && has(...not)));
  $('#nav').innerHTML = [...new Map(nav.map(n => [n[0] + n[1], n])).values()].map(([v, t]) => `<button data-nav="${v}" aria-current="${r.name === v || (v === 'seances' && ['seance', 'nouvelle'].includes(r.name))}">${t}</button>`).join('');
  try {
    const html = await view(...r.args);
    if (seq !== renderSeq) return; // un affichage plus récent a été demandé entre-temps
    $('#app').innerHTML = html;
    V.after(r.name);
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="banner red">${esc(e.message)}</div><a class="btn" href="#/">Retour</a>`;
  }
  header();
}
V.setRender(render);

async function header() {
  const n = await sync.pendingCount();
  const st = sync.state;
  $('#net').classList.toggle('off', !sync.reachable());
  $('#netTxt').textContent = st.authLost ? `Reconnexion requise · ${n} en attente` : !st.online ? `Hors ligne · ${n} modif. en attente` : st.forcedOffline ? `Hors ligne (forcé) · ${n} en attente` : st.syncing ? 'Synchronisation…' : n ? `En ligne · ${n} à envoyer` : 'En ligne';
  $('#who').innerHTML = S.me ? `${esc(S.me.name)} <button class="btn" style="min-height:0;padding:2px 8px" data-act-app="logout">Déconnexion</button>` : '';
}
let wasSyncing = false;
sync.onChange(() => {
  header();
  // Fin de synchronisation : rafraîchir les écrans de consultation (numéro, statut, PDF).
  // Jamais pendant une saisie : formulaire, zone de signature ou séance en cours.
  const busy = document.querySelector('main canvas, main textarea, #avText') || (V.current() && V.current().status === 'en_cours' && S.route.name === 'seance');
  if (wasSyncing && !sync.state.syncing && sync.state.synced > 0 && !busy && ['seances', 'seance'].includes(S.route.name)) render();
  wasSyncing = sync.state.syncing;
  if (sync.state.authLost) showRelogin();
});

function showRelogin() {
  if ($('#relogin')) return;
  const d = document.createElement('div');
  d.id = 'relogin'; d.className = 'banner red'; d.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:10';
  d.innerHTML = `Session expirée : les saisies restent enregistrées sur la tablette. <a href="${S.authMode === 'dev' ? '#/login' : '/auth/login'}" data-act-app="relogin">Se reconnecter</a> pour les synchroniser.`;
  document.body.append(d);
}

// ------------------------------------------------------------------ connexion
async function loginScreen(msg) {
  $('#nav').innerHTML = ''; $('#who').innerHTML = '';
  let dev = null;
  try { dev = await sync.api('GET', '/auth/dev-users'); } catch { /* SSO */ }
  $('#app').innerHTML = `<div class="center"><div class="card login"><h1>Connexion</h1>${msg ? `<p class="note">${esc(msg)}</p>` : ''}
    ${dev ? `<p class="note">Mode développement : comptes fictifs, sans mot de passe.</p>${dev.map(u => `<button class="btn" data-login="${esc(u.id)}">${esc(u.name)} <span class="note">· ${esc(u.roles)}</span></button>`).join('')}`
      : '<a class="btn p" href="/auth/login">Se connecter avec Microsoft 365</a><p class="note">Compte SAF ; double facteur exigé pour les profils RDFE et administrateur.</p>'}</div></div>`;
}

async function boot() {
  S.me = null;
  try {
    const r = await sync.api('GET', '/api/me');
    if (S.me && S.me.id !== r.user.id) await store.wipe();
    const prev = await store.get('me');
    if (prev && prev.id !== r.user.id) { if ((await sync.pendingCount()) > 0) { toast('Des saisies d’un autre utilisateur attendent sur cette tablette'); } else await store.wipe(); }
    S.me = r.user; S.params = r.params; S.authMode = r.authMode;
    sync.state.authLost = false; $('#relogin')?.remove();
    await store.put('me', { ...r.user, params: r.params, authMode: r.authMode });
    await V.refreshBundle();
    try { S.users = await sync.api('GET', '/api/users'); await store.put('users', S.users); } catch { /* cache */ }
  } catch (e) {
    const cached = await store.get('me');
    if (e.network && cached) { // hors connexion : l'application reste utilisable avec les données de la tablette
      S.me = cached; S.params = cached.params; S.authMode = cached.authMode;
    } else if (e.status === 401 && cached && (await sync.pendingCount()) > 0) {
      S.me = cached; S.params = cached.params; S.authMode = cached.authMode; sync.state.authLost = true; showRelogin();
    } else if (e.network) {
      $('#app').innerHTML = '<div class="center"><div class="card login"><h1>Hors connexion</h1><p>La première connexion nécessite le réseau pour charger les éditions en vigueur sur la tablette.</p></div></div>';
      return;
    } else return loginScreen();
  }
  if (!S.bundle.editions.length) S.bundle = (await store.get('bundle')) || S.bundle;
  if (!S.users.length) S.users = (await store.get('users')) || [];
  if (location.hash === '#/login') location.hash = '#/';
  await render();
  sync.schedule(0);
}

document.addEventListener('click', async e => {
  const t = e.target.closest('[data-nav],[data-login],[data-act],[data-act-app],#net');
  if (!t) return;
  if (t.dataset.nav) return go('/' + t.dataset.nav);
  if (t.dataset.login) {
    await sync.api('POST', '/auth/dev-login', { userId: t.dataset.login });
    return boot();
  }
  if (t.id === 'net') { sync.state.forcedOffline = !sync.state.forcedOffline; if (!sync.state.forcedOffline) sync.schedule(0); header(); toast(sync.state.forcedOffline ? 'Mode hors connexion forcé : les saisies restent sur la tablette' : 'Retour en ligne : synchronisation'); return; }
  if (t.dataset.actApp === 'logout') {
    const n = await sync.pendingCount();
    if (n && !confirm(`${n} opération(s) ne sont pas encore synchronisées et seront perdues. Se déconnecter quand même ?`)) return;
    try { await sync.api('POST', '/auth/logout', {}); } catch { /* hors ligne */ }
    await store.wipe(); S.me = null; V.resetCurrent(); location.hash = ''; return loginScreen('Déconnecté. Les données de la tablette ont été effacées.');
  }
  if (t.dataset.actApp === 'relogin' && S.authMode === 'dev') { e.preventDefault(); return loginScreen('Reconnectez-vous pour synchroniser.'); }
  if (t.dataset.act && V.actions[t.dataset.act]) {
    if (t.tagName === 'A') e.preventDefault();
    try { await V.actions[t.dataset.act](t, e); } catch (err) { console.error(err); toast(err.message); }
  }
});
const onChange = async e => {
  const t = e.target;
  if (!t.dataset || !t.dataset.ch || !V.changes[t.dataset.ch]) return;
  if (e.type === 'input' && t.dataset.ch !== 'obs') return; // saisie libre : enregistrée au fil de la frappe
  try { await V.changes[t.dataset.ch](t, e); } catch (err) { console.error(err); toast(err.message); }
};
document.addEventListener('change', onChange);
document.addEventListener('input', onChange);
window.addEventListener('hashchange', () => { if (S.me) render(); });
boot();
