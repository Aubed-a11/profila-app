// Sessions de connexion : jeton aléatoire de 256 bits dans un cookie HttpOnly,
// seule son empreinte SHA-256 est enregistrée en base. Un vol de la base ne
// donne donc aucun jeton utilisable.
import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'profila_session';
const DEFAULT_TTL_DAYS = 7;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const positiveInt = (v, fallback) => {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const sessionTtlMs = (env = process.env) => positiveInt(env.SESSION_TTL_DAYS, DEFAULT_TTL_DAYS) * 24 * 3600 * 1000;

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token) => createHash('sha256').update(String(token)).digest('hex');
export const isTokenShape = (token) => typeof token === 'string' && TOKEN_RE.test(token);

/** Lit les cookies d'un en-tête Cookie (sans dépendance). */
export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const name = part.slice(0, i).trim();
    if (!name || name in out) continue;
    let value = part.slice(i + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}

export function sessionTokenFrom(headers = {}) {
  const token = parseCookies(headers.cookie)[SESSION_COOKIE];
  return isTokenShape(token) ? token : null;
}

/**
 * Cookie Secure dès que la requête arrive en HTTPS (directement ou via le proxy :
 * X-Forwarded-Proto), ou si COOKIE_SECURE=true. En développement local (HTTP),
 * il reste utilisable.
 */
export function isSecureRequest(headers = {}, env = process.env) {
  if (String(env.COOKIE_SECURE || '').toLowerCase() === 'true') return true;
  if (String(env.COOKIE_SECURE || '').toLowerCase() === 'false') return false;
  return String(headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
}

export function sessionCookie(token, { secure, maxAgeMs }) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearedSessionCookie({ secure }) {
  return [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', ...(secure ? ['Secure'] : [])].join('; ');
}

// ── Accès base (requêtes paramétrées) ───────────────────────────────────────

export async function createSession(db, userId, { env = process.env, now = new Date() } = {}) {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + sessionTtlMs(env));
  await db.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
    [hashToken(token), userId, expiresAt],
  );
  // Ménage opportuniste des sessions expirées de cet utilisateur.
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()', [userId]);
  return { token, expiresAt };
}

/** Utilisateur de la session si elle existe et n'a pas expiré, sinon null. */
export async function getSessionUser(db, token) {
  if (!isTokenShape(token)) return null;
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.plan
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  return rows[0] || null;
}

export async function deleteSession(db, token) {
  if (!isTokenShape(token)) return;
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export async function deleteUserSessions(db, userId) {
  await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
}
