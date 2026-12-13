// Test d'intégration minimal contre une VRAIE base PostgreSQL (job CI db-integration).
// Lancé par `npm run test:db` (node:test), jamais par `npm test` : il exige DATABASE_URL
// et pointe sur une base jetable (il crée et supprime ses propres données de test).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { closePool, getPool, isDbEnabled } from '../pool.js';
import { runMigrations } from '../migrate.js';
import { createAccount, changePlan, weeklyReport } from '../accounts.js';
import {
  getPreferences, getWeeklyUsage, recordTokenUsage, savePreferences, weekStartUtc,
} from '../repositories.js';
import { checkQuota } from '../usageGuard.js';

const EMAIL = `integration-${Date.now()}@example.test`;
let pool;

before(async () => {
  assert.ok(isDbEnabled(), 'DATABASE_URL doit être définie pour ce test.');
  pool = await getPool();
  const client = await pool.connect();
  try { await runMigrations(client); } finally { client.release(); }
});

after(async () => {
  if (pool) await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  await closePool();
});

test('schéma : tables, plans et clé étrangère users.plan', async () => {
  const { rows } = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
  );
  const names = rows.map((r) => r.table_name);
  for (const t of ['plans', 'schema_migrations', 'token_usage', 'user_preferences', 'users']) assert.ok(names.includes(t), t);
  const plans = await pool.query('SELECT code, weekly_token_quota, weekly_request_quota FROM plans ORDER BY code');
  assert.deepEqual(plans.rows, [
    { code: 'free', weekly_token_quota: 50000, weekly_request_quota: 30 },
    { code: 'pro', weekly_token_quota: 500000, weekly_request_quota: 300 },
  ]);
  await assert.rejects(
    pool.query("INSERT INTO users (email, plan) VALUES ('fk-check@example.test', 'inexistant')"),
    (e) => e.code === '23503',
  );
});

test('migrations rejouées : rien à appliquer', async () => {
  const client = await pool.connect();
  try { assert.deepEqual(await runMigrations(client), []); } finally { client.release(); }
});

test('compte, préférences, usage et quota de bout en bout', async () => {
  const user = await createAccount(pool, { email: EMAIL, name: 'Intégration', plan: 'free' });
  assert.match(user.id, /^[0-9a-f-]{36}$/);
  await assert.rejects(createAccount(pool, { email: EMAIL }), /existe déjà/);
  assert.equal((await getPreferences(pool, user.id)).language, 'fr');
  const prefs = await savePreferences(pool, user.id, { template: 'moderne', color: '#112233' });
  assert.equal(prefs.template, 'moderne');
  assert.equal(prefs.language, 'fr');

  for (let i = 0; i < 29; i += 1) {
    await recordTokenUsage(pool, { userId: user.id, feature: 'assistant', model: 'gemini-test', promptTokens: 10, outputTokens: 5 });
  }
  let verdict = await checkQuota({ db: pool, userId: user.id, env: {} });
  assert.equal(verdict.ok, true);
  await recordTokenUsage(pool, { userId: user.id, feature: 'assistant', model: 'gemini-test', promptTokens: 10, outputTokens: 5 });
  verdict = await checkQuota({ db: pool, userId: user.id, env: {} });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.response.status, 429);
  assert.deepEqual(verdict.response.json.error.usage, { tokens: 450, requests: 30 });

  // Un usage de la semaine précédente n'est pas compté.
  await pool.query(
    "UPDATE token_usage SET created_at = $2::timestamptz - interval '1 second' WHERE user_id = $1",
    [user.id, weekStartUtc()],
  );
  assert.deepEqual(
    (({ tokens, requests }) => ({ tokens, requests }))(await getWeeklyUsage(pool, user.id)),
    { tokens: 0, requests: 0 },
  );

  await changePlan(pool, { email: EMAIL, plan: 'pro' });
  const report = await weeklyReport(pool, { email: EMAIL });
  assert.equal(report.plan, 'pro');
  assert.equal(report.quota.requests, 300);
});

test('début de semaine identique à date_trunc(\'week\') en UTC', async () => {
  const { rows } = await pool.query("SELECT date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS start");
  assert.equal(new Date(rows[0].start).toISOString(), weekStartUtc().toISOString());
});

test('authentification : inscription, session, connexion, déconnexion sur une vraie base', async () => {
  const { handleAuthRequest, resetAuthAttempts } = await import('../../auth/authHandler.js');
  const { hashToken } = await import('../../auth/session.js');
  const { resolveUserId } = await import('../usageGuard.js');
  resetAuthAttempts();
  const email = `auth-${Date.now()}@example.test`;
  const headers = { origin: 'https://profila.test', host: 'profila.test', 'x-forwarded-proto': 'https' };
  const call = (action, body, extra = {}) => handleAuthRequest({
    action, method: action === 'me' ? 'GET' : 'POST', headers: { ...headers, ...extra }, rawBody: body ? JSON.stringify(body) : '',
  });
  const tokenOf = (res) => /profila_session=([^;]*)/.exec(res.headers['Set-Cookie'])[1];
  try {
    const reg = await call('register', { email, password: 'motdepasse42' });
    assert.equal(reg.status, 201);
    const token = tokenOf(reg);
    const stored = await pool.query('SELECT password_hash FROM users WHERE email = $1', [email]);
    assert.match(stored.rows[0].password_hash, /^scrypt\$/);
    const sess = await pool.query('SELECT token_hash, expires_at > now() AS valid FROM sessions WHERE user_id = $1', [reg.json.user.id]);
    assert.equal(sess.rows[0].token_hash, hashToken(token));
    assert.equal(sess.rows[0].valid, true);

    const me = await call('me', null, { cookie: `profila_session=${token}` });
    assert.equal(me.status, 200);
    assert.equal(await resolveUserId({ db: pool, headers: { cookie: `profila_session=${token}` }, env: {} }), reg.json.user.id);

    assert.equal((await call('register', { email, password: 'motdepasse42' })).status, 409);
    assert.equal((await call('login', { email, password: 'mauvais123456' })).status, 401);
    const login = await call('login', { email, password: 'motdepasse42' });
    assert.equal(login.status, 200);

    // Session expirée : refusée.
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(token)]);
    assert.equal((await call('me', null, { cookie: `profila_session=${token}` })).json.user, null);

    const out = await call('logout', null, { cookie: `profila_session=${tokenOf(login)}` });
    assert.equal(out.status, 200);
    assert.equal((await call('me', null, { cookie: `profila_session=${tokenOf(login)}` })).json.user, null);
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [email]);
  }
});
