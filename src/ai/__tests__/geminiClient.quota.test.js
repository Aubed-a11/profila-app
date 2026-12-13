import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateJSON, USER_ID_STORAGE_KEY } from '../geminiClient';

const okResponse = () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }) });

describe('generateJSON : comptes et quotas', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sans identifiant enregistré : requête identique à avant (aucun en-tête ajouté)', async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal('fetch', fetchMock);
    await generateJSON({ prompt: 'test' });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(Object.keys(JSON.parse(init.body))).toEqual(['payload']);
  });

  it('avec identifiant et fonctionnalité : en-tête x-profila-user et champ feature', async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('localStorage', { getItem: (k) => (k === USER_ID_STORAGE_KEY ? '11111111-2222-4333-8444-555555555555' : null) });
    await generateJSON({ prompt: 'test', feature: 'job_coach' });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers['x-profila-user']).toBe('11111111-2222-4333-8444-555555555555');
    expect(JSON.parse(init.body).feature).toBe('job_coach');
  });

  it('quota hebdomadaire atteint (429) : message du serveur affiché, sans nouvel essai', async () => {
    const message = 'Quota hebdomadaire de l’assistant IA atteint (plan free : 30 requêtes par semaine). Il sera remis à zéro le lundi 15 décembre à 00:00 (UTC).';
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { code: 429, status: 'QUOTA_EXCEEDED', message, resetAt: '2025-12-15T00:00:00.000Z' } }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(generateJSON({ prompt: 'test' })).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('compte requis (401) et base indisponible (503) : message clair, sans nouvel essai', async () => {
    for (const [status, code, message] of [
      [401, 'UNAUTHENTICATED', 'Compte utilisateur inconnu : l’assistant IA est réservé aux comptes enregistrés.'],
      [503, 'DB_UNAVAILABLE', 'Service de comptes momentanément indisponible. Réessaie dans quelques minutes.'],
    ]) {
      const fetchMock = vi.fn(async () => ({ ok: false, status, json: async () => ({ error: { code: status, status: code, message } }) }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(generateJSON({ prompt: 'test' })).rejects.toThrow(message);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});
