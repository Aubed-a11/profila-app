// Hachage des mots de passe avec scrypt (module crypto de Node, aucune dépendance).
// Format stocké : scrypt$N$r$p$<sel base64>$<empreinte base64>.
// Les paramètres sont stockés avec l'empreinte : on peut les durcir plus tard sans
// invalider les comptes existants.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
const MAX_MEM = 64 * 1024 * 1024;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const scrypt = (password, salt, n, r, p) => new Promise((resolve, reject) => {
  scryptCb(password, salt, KEY_LEN, { N: n, r, p, maxmem: MAX_MEM }, (err, key) => (err ? reject(err) : resolve(key)));
});

/** Message d'erreur si le mot de passe ne respecte pas la règle, sinon null. */
export function passwordProblem(password) {
  if (typeof password !== 'string') return 'Mot de passe manquant.';
  if (password.length < PASSWORD_MIN) return `Le mot de passe doit contenir au moins ${PASSWORD_MIN} caractères.`;
  if (password.length > PASSWORD_MAX) return `Le mot de passe ne doit pas dépasser ${PASSWORD_MAX} caractères.`;
  if (!/[A-Za-zÀ-ɏ]/.test(password) || !/\d/.test(password)) {
    return 'Le mot de passe doit contenir au moins une lettre et un chiffre.';
  }
  return null;
}

export async function hashPassword(password) {
  const salt = randomBytes(SALT_LEN);
  const key = await scrypt(password.normalize('NFKC'), salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Comparaison en temps constant. Renvoie false pour toute empreinte mal formée. */
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map((v) => Number.parseInt(v, 10));
  if (![n, r, p].every((v) => Number.isInteger(v) && v > 0) || n > 1048576) return false;
  const salt = Buffer.from(parts[4], 'base64');
  const expected = Buffer.from(parts[5], 'base64');
  if (!salt.length || expected.length !== KEY_LEN) return false;
  try {
    const key = await scrypt(password.normalize('NFKC'), salt, n, r, p);
    return timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Empreinte factice : quand l'email est inconnu, on calcule quand même un scrypt
// pour que la réponse prenne le même temps (pas de devinette des comptes par chronométrage).
let dummyHash = null;
export async function burnPasswordCheck(password) {
  if (!dummyHash) dummyHash = await hashPassword('profila-compte-inexistant-0');
  await verifyPassword(String(password || ''), dummyHash);
  return false;
}
