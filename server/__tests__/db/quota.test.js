import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGeminiRequest, resetRateLimit } from '../../geminiProxy.js';
import { checkQuota, recordUsage, defaultQuotas } from '../../db/usageGuard.js';
import { createFakeDb, sampleUser, USER_ID } from './fakeDb.js';

// Mercredi 10 décembre 2025, 15:00 UTC → semaine du lundi 8, remise à zéro lundi 15 à 00:00 UTC.
const NOW = new Date('2025-12-10T15:00:00Z');
const WEEK_START = new Date('2025-12-08T00:00:00Z');
const NEXT_RESET = new Date('2025-12-15T00:00:00Z');

const ENV = { GEMINI_API_KEY: 'test-server-key', DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require' };
const HEADERS = { origin: 'https://profila.app', host: 'profila.app', 'x-forwarded-for': '9.9.9.9', 'x-profila-user': USER_ID };
const BODY = JSON.stringify({ feature: 'job_coach', payload: { contents: [{ role: 'user', parts: [{ text: 'Bonjour' }] }] } });

const geminiOk = () => vi.fn(async () => ({
  status: 200,
  json: async () => ({
    candidates: [{ content: { parts: [{ text: '{}' }] } }],
    usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, totalTokenCount: 1500 },
  }),
}));

const usageRow = (over = {}) => ({ user_id: USER_ID, feature: 'assistant', model: 'gemini-3.5-flash-lite', prompt_tokens: 100, output_tokens: 50, created_at: new Date('2025-12-09T08:00:00Z'), ...over });

function guardFor(db, now = NOW, env = ENV) {
  return async () => ({
    check: (a) => checkQuota({ db, env, now, ...a }),
    record: (a) => recordUsage({ db, ...a }),
  });
}

const call = (db, over = {}) => {
  const fetchImpl = over.fetchImpl || geminiOk();
  return handleGeminiRequest({
    method: 'POST', headers: HEADERS, rawBody: BODY, env: ENV, fetchImpl, loadUsageGuard: guardFor(db, over.now), ...over,
  }).then((res) => ({ res, fetchImpl }));
};

describe('limite hebdomadaire de l’IA (base activée)', () => {
  let errorSpy;
  beforeEach(() => {
    resetRateLimit();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it('sous le quota : appelle Gemini puis enregistre l’usage réel (usageMetadata)', async () => {
    const db = createFakeDb({ users: [sampleUser()], clock: () => NOW });
    const { res, fetchImpl } = await call(db);
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(db.state.usage).toHaveLength(1);
    expect(db.state.usage[0]).toMatchObject({ user_id: USER_ID, feature: 'job_coach', model: 'gemini-3.5-flash-lite', prompt_tokens: 1200, output_tokens: 300 });
    // Le corps envoyé à Google ne contient ni l'identifiant ni la fonctionnalité.
    expect(Object.keys(JSON.parse(fetchImpl.mock.calls[0][1].body))).toEqual(['contents']);
  });

  it('quota de REQUÊTES atteint : 429, Gemini non appelé, Retry-After et date de remise à zéro', async () => {
    const usage = Array.from({ length: 30 }, () => usageRow({ prompt_tokens: 1, output_tokens: 1 }));
    const db = createFakeDb({ users: [sampleUser()], usage });
    const { res, fetchImpl } = await call(db);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.status).toBe(429);
    expect(res.json.error.status).toBe('QUOTA_EXCEEDED');
    expect(res.json.error.message).toMatch(/^Quota hebdomadaire de l’assistant IA atteint \(plan free : 30 requêtes par semaine\)/);
    expect(res.json.error.message).toContain('lundi 15 décembre');
    expect(res.json.error.quota).toEqual({ plan: 'free', tokens: 50000, requests: 30 });
    expect(res.json.error.usage).toEqual({ tokens: 60, requests: 30 });
    expect(res.json.error.resetAt).toBe(NEXT_RESET.toISOString());
    expect(res.headers['Retry-After']).toBe(String((NEXT_RESET - NOW) / 1000));
    expect(db.state.usage).toHaveLength(30); // rien n'est ajouté
  });

  it('quota de TOKENS atteint (avec peu de requêtes) : 429 aussi', async () => {
    const db = createFakeDb({ users: [sampleUser()], usage: [usageRow({ prompt_tokens: 40000, output_tokens: 10000 })] });
    const { res, fetchImpl } = await call(db);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.status).toBe(429);
    expect(res.json.error.usage).toEqual({ tokens: 50000, requests: 1 });
    expect(res.json.error.message).toContain('50 000 tokens');
  });

  it('le plan pro a des quotas plus élevés', async () => {
    const usage = Array.from({ length: 30 }, () => usageRow());
    const db = createFakeDb({ users: [sampleUser({ plan: 'pro' })], usage });
    const { res } = await call(db);
    expect(res.status).toBe(200);
  });

  it('changement de semaine : le compteur repart à zéro le lundi 00:00 UTC', async () => {
    // 30 requêtes le dimanche 14 à 23:59 UTC : quota atteint jusqu'au lundi.
    const usage = Array.from({ length: 30 }, () => usageRow({ created_at: new Date('2025-12-14T23:59:00Z') }));
    const db = createFakeDb({ users: [sampleUser()], usage });
    const sunday = await call(db, { now: new Date('2025-12-14T23:59:30Z') });
    expect(sunday.res.status).toBe(429);
    const monday = await call(db, { now: new Date('2025-12-15T00:00:00Z') });
    expect(monday.res.status).toBe(200);
    expect(monday.fetchImpl).toHaveBeenCalledTimes(1);
    // La borne envoyée à la base est bien le lundi 00:00 UTC.
    const since = db.log.filter((q) => /FROM token_usage/.test(q.sql)).at(-1).params[1];
    expect(since.toISOString()).toBe('2025-12-15T00:00:00.000Z');
  });

  it('sans identifiant ou avec un identifiant inconnu : 401 sans appeler Gemini', async () => {
    const db = createFakeDb({ users: [sampleUser()] });
    const { 'x-profila-user': _omit, ...noUser } = HEADERS;
    void _omit;
    const a = await call(db, { headers: noUser });
    expect(a.res.status).toBe(401);
    expect(a.fetchImpl).not.toHaveBeenCalled();
    const b = await call(db, { headers: { ...HEADERS, 'x-profila-user': 'pas-un-uuid' } });
    expect(b.res.status).toBe(401);
    const c = await call(db, { headers: { ...HEADERS, 'x-profila-user': '99999999-2222-4333-8444-555555555555' } });
    expect(c.res.status).toBe(401);
    expect(c.res.json.error.status).toBe('UNAUTHENTICATED');
    expect(c.fetchImpl).not.toHaveBeenCalled();
  });

  it('base injoignable : 503, Gemini non appelé, log générique sans détail de connexion', async () => {
    const db = createFakeDb({ users: [sampleUser()], failOn: /FROM users u/ });
    const { res, fetchImpl } = await call(db);
    expect(res.status).toBe(503);
    expect(res.json.error.status).toBe('DB_UNAVAILABLE');
    expect(fetchImpl).not.toHaveBeenCalled();
    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('ECONNREFUSED');
    expect(logged).not.toMatch(/10\.20\.30\.40|secret_user|postgres:\/\//);
  });

  it('module de quotas impossible à charger : 503 sans appeler Gemini', async () => {
    const { res, fetchImpl } = await call(createFakeDb(), { loadUsageGuard: async () => { throw new Error('pg absent'); } });
    expect(res.status).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('un échec d’enregistrement de l’usage ne fait pas échouer la réponse', async () => {
    const db = createFakeDb({ users: [sampleUser()], failOn: /INSERT INTO token_usage/ });
    const { res, fetchImpl } = await call(db);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(res.json.candidates).toBeDefined();
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain('10.20.30.40');
  });

  it('une erreur de Gemini n’est pas comptée', async () => {
    const db = createFakeDb({ users: [sampleUser()] });
    const fetchImpl = vi.fn(async () => ({ status: 500, json: async () => ({ error: { message: 'boom' } }) }));
    const { res } = await call(db, { fetchImpl });
    expect(res.status).toBe(500);
    expect(db.state.usage).toHaveLength(0);
  });

  it('plan sans quota en base : valeurs par défaut WEEKLY_TOKEN_QUOTA / WEEKLY_REQUEST_QUOTA', async () => {
    const env = { ...ENV, WEEKLY_TOKEN_QUOTA: '1000', WEEKLY_REQUEST_QUOTA: '2' };
    const db = createFakeDb({ users: [sampleUser({ plan: 'legacy' })], usage: [usageRow(), usageRow()] });
    const r = await checkQuota({ db, env, userId: USER_ID, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.response.json.error.quota).toEqual({ plan: 'legacy', tokens: 1000, requests: 2 });
    expect(defaultQuotas({})).toEqual({ tokens: 50000, requests: 30 });
    expect(defaultQuotas({ WEEKLY_TOKEN_QUOTA: 'abc', WEEKLY_REQUEST_QUOTA: '-3' })).toEqual({ tokens: 50000, requests: 30 });
  });

  it('fonctionnalité inconnue enregistrée comme « other »', async () => {
    const db = createFakeDb({ users: [sampleUser()] });
    await recordUsage({ db, userId: USER_ID, feature: "x'; DROP TABLE users; --", model: 'm', usageMetadata: {} });
    expect(db.state.usage[0]).toMatchObject({ feature: 'other', prompt_tokens: 0, output_tokens: 0 });
  });

  it('la semaine de référence commence bien le lundi 00:00 UTC', async () => {
    const db = createFakeDb({ users: [sampleUser()] });
    await checkQuota({ db, env: ENV, userId: USER_ID, now: NOW });
    const since = db.log.find((q) => /FROM token_usage/.test(q.sql)).params[1];
    expect(since.toISOString()).toBe(WEEK_START.toISOString());
  });
});
