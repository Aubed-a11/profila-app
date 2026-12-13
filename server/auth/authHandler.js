// Routes d'authentification /api/auth/* (même code pour Vercel, Vite et le
// serveur de production Docker) :
//   POST /api/auth/register  { email, password, name? }  → crée le compte + session
//   POST /api/auth/login     { email, password }         → ouvre une session
//   POST /api/auth/logout                                 → ferme la session
//   GET  /api/auth/me                                     → compte connecté (ou user: null), plan et usage
//
// Nécessite DATABASE_URL ; sans base, /me répond { authEnabled: false } et les autres
// routes 503 AUTH_DISABLED et le reste du site fonctionne exactement comme avant.
// Protections : origine vérifiée sur les POST (anti-CSRF, en plus de SameSite),
// limitation des tentatives par IP, mêmes messages et même durée pour « compte
// inconnu » et « mauvais mot de passe », jeton jamais stocké en clair.
import { isDbEnabled } from '../db/pool.js';
import { isAllowedOrigin } from '../geminiProxy.js';
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './password.js';
import {
  clearedSessionCookie, createSession, deleteSession, getSessionUser, isSecureRequest,
  sessionCookie, sessionTokenFrom, sessionTtlMs,
} from './session.js';

export const AUTH_ACTIONS = ['register', 'login', 'logout', 'me'];
const MAX_BODY_BYTES = 8 * 1024;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const ATTEMPT_MAX = 10;

const attempts = new Map();

export function tooManyAttempts(ip, now = Date.now()) {
  const key = ip || 'inconnu';
  const recent = (attempts.get(key) || []).filter((t) => now - t < ATTEMPT_WINDOW_MS);
  recent.push(now);
  attempts.set(key, recent);
  if (attempts.size > 5000) attempts.clear();
  return recent.length > ATTEMPT_MAX;
}
export function resetAuthAttempts() { attempts.clear(); }

const clientIp = (headers = {}) => String(headers['x-forwarded-for'] || headers['x-real-ip'] || '').split(',')[0].trim();

const fail = (status, code, message, headers) => ({
  status,
  json: { error: { code: status, status: code, message } },
  ...(headers ? { headers } : {}),
});

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.display_name || null, plan: u.plan });

const signupAllowed = (env) => String(env.AUTH_ALLOW_SIGNUP ?? 'true').toLowerCase() !== 'false';

// Modules base chargés à la demande (comme le garde-fou de quotas).
async function defaultLoadDb(env) {
  const [{ getPool }, repos, accounts] = await Promise.all([
    import('../db/pool.js'),
    import('../db/repositories.js'),
    import('../db/accounts.js'),
  ]);
  return { db: await getPool(env), repos, accounts };
}

/**
 * Traite /api/auth/<action>. Renvoie { status, json, headers? } ; `headers`
 * peut contenir Set-Cookie.
 */
export async function handleAuthRequest({
  action, method, headers = {}, rawBody = '', env = process.env, loadDb = defaultLoadDb, now = new Date(),
}) {
  if (!AUTH_ACTIONS.includes(action)) return fail(404, 'NOT_FOUND', 'Route d’authentification inconnue.');
  // GET /api/auth/me répond toujours 200 quand il n'y a pas d'erreur serveur : le site
  // l'appelle à chaque chargement, et un 401/503 apparaîtrait comme une erreur dans la console.
  if (action === 'me' && method === 'GET' && !isDbEnabled(env)) {
    return { status: 200, json: { authEnabled: false, user: null } };
  }
  if (!isDbEnabled(env)) {
    return fail(503, 'AUTH_DISABLED', 'Les comptes ne sont pas activés sur ce serveur.');
  }
  const expected = action === 'me' ? 'GET' : 'POST';
  if (method !== expected) return fail(405, 'METHOD_NOT_ALLOWED', 'Méthode non autorisée.');
  if (method === 'POST' && !isAllowedOrigin(headers, env)) return fail(403, 'FORBIDDEN_ORIGIN', 'Origine non autorisée.');
  if (Buffer.byteLength(rawBody || '') > MAX_BODY_BYTES) return fail(413, 'TOO_LARGE', 'Requête trop volumineuse.');

  const secure = isSecureRequest(headers, env);
  const token = sessionTokenFrom(headers);

  let ctx;
  try {
    ctx = await loadDb(env);
  } catch (e) {
    console.error(`[auth] base indisponible (${e?.code || 'ERR'})`);
    return fail(503, 'DB_UNAVAILABLE', 'Service de comptes momentanément indisponible. Réessaie dans quelques minutes.');
  }
  const { db, repos, accounts } = ctx;

  try {
    if (action === 'me') {
      const user = token ? await getSessionUser(db, token) : null;
      if (!user) return { status: 200, json: { authEnabled: true, user: null } };
      const full = await repos.getUserWithPlan(db, user.id);
      const weekly = await repos.getWeeklyUsage(db, user.id, now);
      return {
        status: 200,
        json: {
          authEnabled: true,
          user: publicUser(user),
          quota: { tokens: full?.weekly_token_quota ?? null, requests: full?.weekly_request_quota ?? null },
          usage: { tokens: weekly.tokens, requests: weekly.requests, resetAt: weekly.resetAt.toISOString() },
        },
      };
    }

    if (action === 'logout') {
      if (token) await deleteSession(db, token);
      return { status: 200, json: { ok: true }, headers: { 'Set-Cookie': clearedSessionCookie({ secure }) } };
    }

    // register / login : corps JSON + limitation des tentatives.
    if (tooManyAttempts(clientIp(headers))) {
      return fail(429, 'TOO_MANY_ATTEMPTS', 'Trop de tentatives. Réessaie dans 15 minutes.', { 'Retry-After': '900' });
    }
    let body;
    try { body = JSON.parse(rawBody || '{}'); } catch { return fail(400, 'INVALID_JSON', 'Requête JSON invalide.'); }
    const email = repos.normalizeEmail(body?.email);
    const password = typeof body?.password === 'string' ? body.password : '';

    if (action === 'register') {
      if (!signupAllowed(env)) return fail(403, 'SIGNUP_CLOSED', 'Les inscriptions sont fermées sur ce serveur.');
      if (!repos.isValidEmail(email)) return fail(400, 'INVALID_EMAIL', 'Adresse email invalide.');
      const problem = passwordProblem(password);
      if (problem) return fail(400, 'WEAK_PASSWORD', problem);
      const passwordHash = await hashPassword(password);
      let user;
      try {
        user = await accounts.createAccount(db, { email, name: body?.name || null, plan: 'free', passwordHash });
      } catch (e) {
        if (e?.code === 'DUPLICATE') return fail(409, 'EMAIL_TAKEN', 'Un compte existe déjà avec cette adresse. Connecte-toi.');
        throw e;
      }
      const session = await createSession(db, user.id, { env, now });
      return {
        status: 201,
        json: { user: publicUser(user) },
        headers: { 'Set-Cookie': sessionCookie(session.token, { secure, maxAgeMs: sessionTtlMs(env) }) },
      };
    }

    // login
    const invalid = fail(401, 'INVALID_CREDENTIALS', 'Email ou mot de passe incorrect.');
    if (!repos.isValidEmail(email) || !password || password.length > 1024) {
      await burnPasswordCheck(password);
      return invalid;
    }
    const found = await repos.getUserAuthByEmail(db, email);
    if (!found || !found.password_hash) {
      await burnPasswordCheck(password);
      return invalid;
    }
    if (!(await verifyPassword(password, found.password_hash))) return invalid;
    // Nouvelle session à chaque connexion (pas de fixation de session) ; l'ancienne est supprimée.
    if (token) await deleteSession(db, token);
    const session = await createSession(db, found.id, { env, now });
    return {
      status: 200,
      json: { user: publicUser(found) },
      headers: { 'Set-Cookie': sessionCookie(session.token, { secure, maxAgeMs: sessionTtlMs(env) }) },
    };
  } catch (e) {
    console.error(`[auth] erreur ${action} (${e?.code || 'ERR'})`);
    return fail(503, 'DB_UNAVAILABLE', 'Service de comptes momentanément indisponible. Réessaie dans quelques minutes.');
  }
}

/** Extrait l'action de /api/auth/<action> (ou null). */
export function authActionFromPath(path) {
  const m = /^\/api\/auth\/([a-z]+)\/?$/.exec(String(path || '').split('?')[0]);
  return m && AUTH_ACTIONS.includes(m[1]) ? m[1] : null;
}
