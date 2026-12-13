// Opérations de gestion des comptes utilisées par les scripts npm (user:create,
// user:set-plan, user:usage). Logique séparée des scripts pour être testable.
import { withTransaction } from './pool.js';
import {
  ensureDefaultPreferences, getUserByEmail, getUserWithPlan, getWeeklyUsage, insertUser,
  isValidEmail, listPlans, normalizeEmail, planExists, setUserPlan,
} from './repositories.js';
import { defaultQuotas } from './usageGuard.js';

export class AccountError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function assertPlan(db, plan) {
  if (!(await planExists(db, plan))) {
    const known = (await listPlans(db)).map((p) => p.code).join(', ') || 'aucun';
    throw new AccountError('UNKNOWN_PLAN', `Plan « ${plan} » inconnu (plans disponibles : ${known}).`);
  }
}

/** Crée l'utilisateur ET sa ligne de préférences par défaut, dans une seule transaction. */
export async function createAccount(pool, { email, name = null, plan = 'free' }) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) throw new AccountError('INVALID_EMAIL', `Adresse email invalide : « ${email ?? ''} ».`);
  const displayName = name ? String(name).trim().slice(0, 120) || null : null;
  return withTransaction(pool, async (client) => {
    await assertPlan(client, plan);
    if (await getUserByEmail(client, cleanEmail)) {
      throw new AccountError('DUPLICATE', `Un compte existe déjà pour ${cleanEmail}.`);
    }
    let user;
    try {
      user = await insertUser(client, { email: cleanEmail, displayName, plan });
    } catch (e) {
      if (e?.code === '23505') throw new AccountError('DUPLICATE', `Un compte existe déjà pour ${cleanEmail}.`);
      throw e;
    }
    await ensureDefaultPreferences(client, user.id);
    return user;
  });
}

export async function changePlan(db, { email, plan }) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidEmail(cleanEmail)) throw new AccountError('INVALID_EMAIL', `Adresse email invalide : « ${email ?? ''} ».`);
  await assertPlan(db, plan);
  const user = await setUserPlan(db, cleanEmail, plan);
  if (!user) throw new AccountError('NOT_FOUND', `Aucun compte pour ${cleanEmail}.`);
  return user;
}

/** Usage de la semaine courante comparé au quota du plan. */
export async function weeklyReport(db, { email, env = process.env, now = new Date() }) {
  const cleanEmail = normalizeEmail(email);
  const found = await getUserByEmail(db, cleanEmail);
  if (!found) throw new AccountError('NOT_FOUND', `Aucun compte pour ${cleanEmail}.`);
  const user = await getUserWithPlan(db, found.id);
  const defaults = defaultQuotas(env);
  const usage = await getWeeklyUsage(db, found.id, now);
  return {
    id: found.id,
    email: found.email,
    plan: user.plan,
    quota: {
      tokens: user.weekly_token_quota ?? defaults.tokens,
      requests: user.weekly_request_quota ?? defaults.requests,
    },
    usage: { tokens: usage.tokens, requests: usage.requests },
    weekStart: usage.since.toISOString(),
    resetAt: usage.resetAt.toISOString(),
  };
}
