import { describe, it, expect, vi, beforeEach } from 'vitest';

// Si `pg` était importé, ce faux module le signalerait.
const pgImported = vi.hoisted(() => ({ value: false }));
vi.mock('pg', () => {
  pgImported.value = true;
  return { default: { Pool: class {} } };
});

const { handleGeminiRequest, resetRateLimit } = await import('../../geminiProxy.js');

const ENV = { GEMINI_API_KEY: 'test-server-key' };
const HEADERS = { origin: 'https://profila.app', host: 'profila.app', 'x-forwarded-for': '7.7.7.7' };
const BODY = JSON.stringify({ payload: { contents: [{ role: 'user', parts: [{ text: 'Bonjour' }] }] } });
const geminiJson = { candidates: [{ content: { parts: [{ text: '{}' }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } };

describe('base désactivée (DATABASE_URL absente) : comportement inchangé', () => {
  beforeEach(() => resetRateLimit());

  it('ne charge ni le module de quotas ni pg, et relaie la réponse comme avant', async () => {
    const loadUsageGuard = vi.fn();
    const fetchImpl = vi.fn(async () => ({ status: 200, json: async () => geminiJson }));
    const res = await handleGeminiRequest({ method: 'POST', headers: HEADERS, rawBody: BODY, env: ENV, fetchImpl, loadUsageGuard });
    expect(res).toEqual({ status: 200, json: geminiJson });
    expect(res.headers).toBeUndefined();
    expect(loadUsageGuard).not.toHaveBeenCalled();
    expect(pgImported.value).toBe(false);
  });

  it('accepte les requêtes sans identifiant utilisateur (pas de 401)', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200, json: async () => geminiJson }));
    const res = await handleGeminiRequest({ method: 'POST', headers: HEADERS, rawBody: BODY, env: { ...ENV, DATABASE_URL: '   ' }, fetchImpl });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('seule la limite par IP existante s’applique', async () => {
    const fetchImpl = vi.fn(async () => ({ status: 200, json: async () => geminiJson }));
    const statuses = [];
    for (let i = 0; i < 41; i += 1) {
      statuses.push((await handleGeminiRequest({ method: 'POST', headers: HEADERS, rawBody: BODY, env: ENV, fetchImpl })).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(40);
    expect(statuses.at(-1)).toBe(429);
    expect(pgImported.value).toBe(false);
  });
});
