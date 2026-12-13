// Limite hebdomadaire d'utilisation de l'IA (chargé UNIQUEMENT si DATABASE_URL est définie).
//
// Avant l'appel Gemini : identifie l'utilisateur, lit son plan et son usage de la
// semaine, et refuse (401 / 429 / 503) sans jamais appeler Gemini si on ne peut pas compter.
// Après l'appel : enregistre l'usage réel ; un échec d'écriture n'affecte jamais la réponse.
import { getPool, safeErrorCode } from './pool.js';
import { getUserWithPlan, getWeeklyUsage, isUuid, recordTokenUsage } from './repositories.js';
import { getSessionUser, sessionTokenFrom } from '../auth/session.js';

export const USER_HEADER = 'x-profila-user';
export const FEATURES = ['import_pdf', 'assistant', 'job_coach', 'optimize', 'other'];
const FALLBACK_TOKEN_QUOTA = 50000;
const FALLBACK_REQUEST_QUOTA = 30;

const positiveInt = (v, fallback) => {
  const n = Number.parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function defaultQuotas(env = process.env) {
  return {
    tokens: positiveInt(env.WEEKLY_TOKEN_QUOTA, FALLBACK_TOKEN_QUOTA),
    requests: positiveInt(env.WEEKLY_REQUEST_QUOTA, FALLBACK_REQUEST_QUOTA),
  };
}

export function normalizeFeature(value) {
  return FEATURES.includes(value) ? value : 'other';
}

const fail = (status, code, message, extra = {}, headers) => ({
  status,
  json: { error: { code: status, status: code, message, ...extra } },
  ...(headers ? { headers } : {}),
});

const frDate = (d) => new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
}).format(d);

/**
 * Vérifie le quota. Renvoie { ok: true, user, quota, usage } ou { ok: false, response }.
 * `db` : pool pg (ou objet simulé en test).
 */
export async function checkQuota({ db, userId, env = process.env, now = new Date() }) {
  if (!isUuid(userId)) {
    return { ok: false, response: fail(401, 'UNAUTHENTICATED', 'Connecte-toi ou crée un compte pour utiliser l’assistant IA.') };
  }
  try {
    const user = await getUserWithPlan(db, userId);
    if (!user) {
      return { ok: false, response: fail(401, 'UNAUTHENTICATED', 'Compte utilisateur inconnu : l’assistant IA est réservé aux comptes enregistrés.') };
    }
    const defaults = defaultQuotas(env);
    const quota = {
      plan: user.plan,
      tokens: user.weekly_token_quota ?? defaults.tokens,
      requests: user.weekly_request_quota ?? defaults.requests,
    };
    const weekly = await getWeeklyUsage(db, userId, now);
    const usage = { tokens: weekly.tokens, requests: weekly.requests };
    if (usage.tokens >= quota.tokens || usage.requests >= quota.requests) {
      const retryAfter = Math.max(1, Math.ceil((weekly.resetAt.getTime() - now.getTime()) / 1000));
      const which = usage.requests >= quota.requests
        ? `${quota.requests} requêtes`
        : `${quota.tokens.toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} tokens`;
      return {
        ok: false,
        response: fail(
          429,
          'QUOTA_EXCEEDED',
          `Quota hebdomadaire de l’assistant IA atteint (plan ${quota.plan} : ${which} par semaine). `
            + `Il sera remis à zéro le ${frDate(weekly.resetAt)} (UTC).`,
          { quota, usage, resetAt: weekly.resetAt.toISOString() },
          { 'Retry-After': String(retryAfter) },
        ),
      };
    }
    return { ok: true, user, quota, usage };
  } catch (e) {
    console.error(`[db] vérification du quota impossible (${safeErrorCode(e)})`);
    return { ok: false, response: fail(503, 'DB_UNAVAILABLE', 'Service de comptes momentanément indisponible. Réessaie dans quelques minutes.') };
  }
}

/** Enregistre l'usage réel renvoyé par Gemini. Ne lève jamais d'exception. */
export async function recordUsage({ db, userId, feature, model, usageMetadata }) {
  try {
    await recordTokenUsage(db, {
      userId,
      feature: normalizeFeature(feature),
      model,
      promptTokens: usageMetadata?.promptTokenCount,
      outputTokens: usageMetadata?.candidatesTokenCount,
    });
    return true;
  } catch (e) {
    console.error(`[db] enregistrement de l'usage impossible (${safeErrorCode(e)})`);
    return false;
  }
}

/**
 * L'en-tête x-profila-user (identifiant brut, sans preuve) n'est accepté que si
 * AUTH_ALLOW_USER_HEADER=true : utile pour les scripts et les tests, jamais en production.
 */
export const userHeaderAllowed = (env = process.env) => String(env.AUTH_ALLOW_USER_HEADER || '').toLowerCase() === 'true';

/**
 * Identifie l'auteur de la requête : d'abord la session (cookie HttpOnly posé à la
 * connexion), sinon l'en-tête x-profila-user si autorisé. Renvoie '' si inconnu.
 * Lève une exception si la base ne répond pas (le relais répond alors 503).
 */
export async function resolveUserId({ db, headers = {}, env = process.env }) {
  const token = sessionTokenFrom(headers);
  if (token) {
    const user = await getSessionUser(db, token);
    if (user) return user.id;
  }
  if (userHeaderAllowed(env)) return String(headers[USER_HEADER] || '').trim();
  return '';
}

/** Fabrique le garde-fou branché sur le pool partagé (utilisé par geminiProxy). */
export async function createUsageGuard(env = process.env) {
  let db;
  try {
    db = await getPool(env);
  } catch (e) {
    console.error(`[db] initialisation impossible (${safeErrorCode(e)})`);
    db = null;
  }
  const unavailable = { ok: false, response: fail(503, 'DB_UNAVAILABLE', 'Service de comptes momentanément indisponible. Réessaie dans quelques minutes.') };
  return {
    resolveUserId: async (headers) => {
      if (!db) throw Object.assign(new Error('base indisponible'), { code: 'DB_UNAVAILABLE' });
      return resolveUserId({ db, headers, env });
    },
    check: (args) => (db ? checkQuota({ db, env, ...args }) : Promise.resolve(unavailable)),
    record: (args) => (db ? recordUsage({ db, ...args }) : Promise.resolve(false)),
  };
}
