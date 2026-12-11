// Authentification : SSO Microsoft 365 (OpenID Connect, Entra ID) ; mode « dev » pour les postes de développement.
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { audit, now } from './db.js';
import { HttpError, parseCookies, readJson, send } from './http.js';

const COOKIE = 'echl_sid';
const pending = new Map(); // state -> { verifier, nonce, exp }
const b64u = b => b.toString('base64url');

function cookie(cfg, value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cfg.publicUrl.startsWith('https') ? '; Secure' : ''}`;
}

function openSession(db, cfg, res, user, mfa) {
  const token = b64u(randomBytes(32));
  const exp = new Date(Date.now() + cfg.sessionHours * 3600e3).toISOString();
  db.prepare('INSERT INTO auth_sessions (token, user_id, mfa, created_at, expires_at) VALUES (?,?,?,?,?)').run(createHash('sha256').update(token).digest('hex'), user.id, mfa ? 1 : 0, now(), exp);
  audit(db, user.id, 'auth.connexion', 'user', user.id, { mfa: !!mfa, mode: cfg.authMode });
  return cookie(cfg, token, cfg.sessionHours * 3600);
}

export function currentUser(db, req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = db.prepare('SELECT * FROM auth_sessions WHERE token = ? AND expires_at > ?').get(createHash('sha256').update(token).digest('hex'), now());
  if (!s) return null;
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(s.user_id);
  if (!u) return null;
  return { id: u.id, email: u.email, name: u.name, roles: u.roles.split(','), qualifs: JSON.parse(u.qualifs), mfa: !!s.mfa };
}

const needsMfa = roles => roles.some(r => r === 'rdfe' || r === 'admin');

export function authRoutes(router, db, cfg) {
  router.post('/auth/logout', async (req, res) => {
    const token = parseCookies(req)[COOKIE];
    if (token) db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(createHash('sha256').update(token).digest('hex'));
    send(res, 200, { ok: true }, { 'Set-Cookie': cookie(cfg, '', 0) });
  });

  if (cfg.authMode === 'dev') {
    router.get('/auth/dev-users', (req, res) => send(res, 200, db.prepare('SELECT id, name, roles FROM users WHERE active = 1 ORDER BY name').all()));
    router.post('/auth/dev-login', async (req, res) => {
      const { userId } = await readJson(req);
      const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(userId);
      if (!u) throw new HttpError(404, 'Utilisateur inconnu');
      send(res, 200, { ok: true }, { 'Set-Cookie': openSession(db, cfg, res, u, true) });
    });
    return;
  }

  const authority = `https://login.microsoftonline.com/${cfg.oidc.tenant}`;
  const jwks = createRemoteJWKSet(new URL(`${authority}/discovery/v2.0/keys`));
  const redirectUri = `${cfg.publicUrl}/auth/callback`;

  router.get('/auth/login', (req, res) => {
    const state = b64u(randomBytes(16)), nonce = b64u(randomBytes(16)), verifier = b64u(randomBytes(32));
    pending.set(state, { verifier, nonce, exp: Date.now() + 10 * 60e3 });
    for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k);
    const u = new URL(`${authority}/oauth2/v2.0/authorize`);
    Object.entries({ client_id: cfg.oidc.clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: 'openid profile email',
      state, nonce, code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' }).forEach(([k, v]) => u.searchParams.set(k, v));
    res.writeHead(302, { Location: u.toString() }); res.end();
  });

  router.get('/auth/callback', async (req, res) => {
    const q = new URL(req.url, 'http://x').searchParams;
    const p = pending.get(q.get('state'));
    pending.delete(q.get('state'));
    if (!p || p.exp < Date.now()) throw new HttpError(400, 'Connexion expirée, recommencer');
    if (q.get('error')) throw new HttpError(401, q.get('error_description') || 'Connexion refusée');
    const tok = await fetch(`${authority}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.oidc.clientId, client_secret: cfg.oidc.clientSecret, grant_type: 'authorization_code', code: q.get('code'), redirect_uri: redirectUri, code_verifier: p.verifier }) });
    if (!tok.ok) throw new HttpError(401, 'Échec de l’échange du code d’autorisation');
    const { id_token } = await tok.json();
    const { payload } = await jwtVerify(id_token, jwks, { issuer: `${authority}/v2.0`, audience: cfg.oidc.clientId });
    if (payload.nonce !== p.nonce) throw new HttpError(401, 'Jeton invalide (nonce)');
    const email = String(payload.preferred_username || payload.email || '').toLowerCase();
    const u = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND active = 1').get(email);
    if (!u) { audit(db, null, 'auth.refus', 'user', null, { email, motif: 'compte non référencé' }); throw new HttpError(403, 'Compte non référencé dans e-CHL : contacter l’administrateur'); }
    const mfa = Array.isArray(payload.amr) && payload.amr.includes('mfa');
    if (needsMfa(u.roles.split(',')) && cfg.oidc.requireMfaClaim && !mfa) {
      audit(db, u.id, 'auth.refus', 'user', u.id, { motif: 'double facteur absent' });
      throw new HttpError(403, 'Double facteur obligatoire pour ce profil');
    }
    res.writeHead(302, { Location: '/', 'Set-Cookie': openSession(db, cfg, res, u, mfa) }); res.end();
  });
}
