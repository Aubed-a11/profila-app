import { describe, it, expect, vi, afterEach } from 'vitest';
import { explainKeyError, generateJSON } from '../geminiClient';

describe('explication des refus de clé Google', () => {
  it('identifie la cause et la recopie', () => {
    expect(explainKeyError('Requests from referer <empty> are blocked.')).toContain('Référents HTTP');
    expect(explainKeyError('Permission denied: Consumer has been suspended.')).toContain('suspendu');
    expect(explainKeyError('API key not valid. Please pass a valid API key.')).toContain('recopie-la');
    expect(explainKeyError('Generative Language API has not been used in project 123 before or it is disabled.')).toContain("n'est pas activée");
    expect(explainKeyError('x', { details: [{ reason: 'API_KEY_SERVICE_BLOCKED' }] })).toContain('Generative Language');
    expect(explainKeyError('API key not valid.')).toContain('(Google : « API key not valid. »)');
  });
});

describe('generateJSON', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ignore les parts de réflexion (thought: true) avant de parser le JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'Réflexion interne non JSON' },
              { text: '{"ok":true}' },
            ],
          },
        }],
      }),
    })));
    await expect(generateJSON({ prompt: 'test' })).resolves.toEqual({ ok: true });
  });

  it('indique gemini-3.5-flash-lite et le détail Google en cas de 404 modèle', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ error: { message: 'models/gemini-2.5-flash is not found' } }),
    })));
    await expect(generateJSON({ prompt: 'test' })).rejects.toThrow(/gemini-3\.5-flash-lite.*models\/gemini-2\.5-flash is not found/);
  });
});
