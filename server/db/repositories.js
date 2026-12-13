// Accès aux données. Toutes les requêtes sont PARAMÉTRÉES ($1, $2...) : aucune
// valeur n'est jamais concaténée dans le SQL. `db` est un pool ou un client pg
// (tout objet exposant query(text, values)).

const PREF_FIELDS = ['template', 'font', 'color', 'language', 'ai_model'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
export const normalizeEmail = (v) => String(v || '').trim().toLowerCase();
export const isValidEmail = (v) => EMAIL_RE.test(normalizeEmail(v)) && normalizeEmail(v).length <= 254;

const toInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 2147483647) : 0;
};

/** Début de la semaine courante : lundi 00:00 UTC (équivalent de date_trunc('week', ...) en UTC). */
export function weekStartUtc(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return d;
}

/** Prochaine remise à zéro : lundi suivant 00:00 UTC. */
export function nextWeekResetUtc(now = new Date()) {
  const d = weekStartUtc(now);
  d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

// ── Utilisateurs ────────────────────────────────────────────────────────────

/** Crée l'utilisateur ou met à jour son nom (l'email est la clé naturelle). */
export async function upsertUser(db, { email, displayName = null, plan = null }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, display_name, plan)
     VALUES ($1, $2, COALESCE($3, 'free'))
     ON CONFLICT (email) DO UPDATE
       SET display_name = COALESCE(EXCLUDED.display_name, users.display_name)
     RETURNING id, email, display_name, plan, created_at`,
    [normalizeEmail(email), displayName, plan],
  );
  return rows[0];
}

/** Création stricte (échoue si l'email existe déjà : code 23505). */
export async function insertUser(db, { email, displayName = null, plan = 'free' }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, display_name, plan) VALUES ($1, $2, $3)
     RETURNING id, email, display_name, plan, created_at`,
    [normalizeEmail(email), displayName, plan],
  );
  return rows[0];
}

export async function getUserByEmail(db, email) {
  const { rows } = await db.query(
    'SELECT id, email, display_name, plan, created_at FROM users WHERE email = $1',
    [normalizeEmail(email)],
  );
  return rows[0] || null;
}

/** Utilisateur et quotas de son plan (null si l'identifiant est inconnu). */
export async function getUserWithPlan(db, userId) {
  if (!isUuid(userId)) return null;
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.plan, p.weekly_token_quota, p.weekly_request_quota
       FROM users u LEFT JOIN plans p ON p.code = u.plan
      WHERE u.id = $1`,
    [userId],
  );
  return rows[0] || null;
}

export async function planExists(db, code) {
  const { rows } = await db.query('SELECT 1 FROM plans WHERE code = $1', [code]);
  return rows.length > 0;
}

export async function listPlans(db) {
  const { rows } = await db.query('SELECT code, weekly_token_quota, weekly_request_quota FROM plans ORDER BY weekly_token_quota');
  return rows;
}

export async function setUserPlan(db, email, plan) {
  const { rows } = await db.query(
    'UPDATE users SET plan = $2 WHERE email = $1 RETURNING id, email, plan',
    [normalizeEmail(email), plan],
  );
  return rows[0] || null;
}

// ── Préférences ─────────────────────────────────────────────────────────────

export async function getPreferences(db, userId) {
  const { rows } = await db.query(
    'SELECT user_id, template, font, color, language, ai_model, updated_at FROM user_preferences WHERE user_id = $1',
    [userId],
  );
  return rows[0] || null;
}

/** Ligne de préférences par défaut (ne modifie rien si elle existe déjà). */
export async function ensureDefaultPreferences(db, userId) {
  await db.query('INSERT INTO user_preferences (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
}

/**
 * Enregistre les préférences fournies (les champs absents sont conservés).
 * Seuls les champs connus sont acceptés : les noms de colonnes viennent d'une liste fixe.
 */
export async function savePreferences(db, userId, prefs = {}) {
  const values = PREF_FIELDS.map((f) => (f in prefs ? prefs[f] ?? null : null));
  const provided = PREF_FIELDS.map((f) => f in prefs);
  const { rows } = await db.query(
    `INSERT INTO user_preferences (user_id, template, font, color, language, ai_model, updated_at)
     VALUES ($1, $2, $3, $4, COALESCE($5, 'fr'), $6, now())
     ON CONFLICT (user_id) DO UPDATE SET
       template   = CASE WHEN $7  THEN EXCLUDED.template ELSE user_preferences.template END,
       font       = CASE WHEN $8  THEN EXCLUDED.font     ELSE user_preferences.font END,
       color      = CASE WHEN $9  THEN EXCLUDED.color    ELSE user_preferences.color END,
       language   = CASE WHEN $10 THEN EXCLUDED.language ELSE user_preferences.language END,
       ai_model   = CASE WHEN $11 THEN EXCLUDED.ai_model ELSE user_preferences.ai_model END,
       updated_at = now()
     RETURNING user_id, template, font, color, language, ai_model, updated_at`,
    [userId, ...values, ...provided],
  );
  return rows[0];
}

// ── Consommation ────────────────────────────────────────────────────────────

export async function recordTokenUsage(db, { userId, feature, model, promptTokens = 0, outputTokens = 0 }) {
  await db.query(
    `INSERT INTO token_usage (user_id, feature, model, prompt_tokens, output_tokens)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, feature, model, toInt(promptTokens), toInt(outputTokens)],
  );
}

async function usageSince(db, userId, since) {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(prompt_tokens + output_tokens), 0)::bigint AS tokens,
            COUNT(*)::int AS requests
       FROM token_usage
      WHERE user_id = $1 AND created_at >= $2`,
    [userId, since],
  );
  const r = rows[0] || {};
  return { tokens: Number(r.tokens) || 0, requests: Number(r.requests) || 0 };
}

/** Usage du mois civil courant (UTC). */
export async function getMonthlyUsage(db, userId, now = new Date()) {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return { since, ...(await usageSince(db, userId, since)) };
}

/**
 * Usage de la semaine courante : tokens (prompt + sortie) et nombre de requêtes
 * depuis lundi 00:00 UTC. La borne est calculée ici (même valeur que
 * date_trunc('week', now() AT TIME ZONE 'UTC'), vérifié par le test d'intégration)
 * pour être indépendante du fuseau de la session PostgreSQL.
 */
export async function getWeeklyUsage(db, userId, now = new Date()) {
  const since = weekStartUtc(now);
  return { since, resetAt: nextWeekResetUtc(now), ...(await usageSince(db, userId, since)) };
}

// ── Authentification ────────────────────────────────────────────────────────

/** Compte avec son empreinte de mot de passe (usage interne : jamais renvoyé au client). */
export async function getUserAuthByEmail(db, email) {
  const { rows } = await db.query(
    'SELECT id, email, display_name, plan, password_hash FROM users WHERE email = $1',
    [normalizeEmail(email)],
  );
  return rows[0] || null;
}

export async function setPasswordHash(db, userId, passwordHash) {
  const { rows } = await db.query(
    'UPDATE users SET password_hash = $2, password_updated_at = now() WHERE id = $1 RETURNING id, email',
    [userId, passwordHash],
  );
  return rows[0] || null;
}
