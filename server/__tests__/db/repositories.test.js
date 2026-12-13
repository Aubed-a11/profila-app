import { describe, it, expect, vi } from 'vitest';
import {
  getMonthlyUsage, getPreferences, getWeeklyUsage, nextWeekResetUtc, recordTokenUsage,
  savePreferences, upsertUser, weekStartUtc, isUuid, isValidEmail,
} from '../../db/repositories.js';
import { buildPoolConfig, isDbEnabled, safeErrorCode, withTransaction } from '../../db/pool.js';
import { createFakeDb, USER_ID } from './fakeDb.js';

const mockDb = (rows = [{}]) => ({ query: vi.fn(async () => ({ rows })) });

describe('repositories : requêtes paramétrées uniquement', () => {
  it('upsertUser : valeurs passées en paramètres, jamais dans le SQL', async () => {
    const db = mockDb([{ id: USER_ID }]);
    await upsertUser(db, { email: "  O'Brien@Example.com ", displayName: "Robert'); DROP TABLE users;--" });
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).not.toContain('Brien');
    expect(sql).not.toContain('DROP');
    expect(sql).toContain('ON CONFLICT (email)');
    expect(params).toEqual(["o'brien@example.com", "Robert'); DROP TABLE users;--", null]);
  });

  it('préférences : lecture et enregistrement partiel', async () => {
    const db = mockDb([{ user_id: USER_ID, language: 'fr' }]);
    expect(await getPreferences(db, USER_ID)).toEqual({ user_id: USER_ID, language: 'fr' });
    expect(db.query.mock.calls[0][1]).toEqual([USER_ID]);

    await savePreferences(db, USER_ID, { template: 'moderne', color: '#123456', unknown: 'ignoré' });
    const [sql, params] = db.query.mock.calls[1];
    expect(sql).not.toContain('moderne');
    expect(sql).not.toContain('unknown');
    // user_id, 5 valeurs (template, font, color, language, ai_model), 5 drapeaux « fourni ».
    expect(params).toEqual([USER_ID, 'moderne', null, '#123456', null, null, true, false, true, false, false]);
  });

  it('recordTokenUsage : entiers positifs bornés', async () => {
    const db = mockDb([]);
    await recordTokenUsage(db, { userId: USER_ID, feature: 'assistant', model: 'gemini-x', promptTokens: '12.4', outputTokens: -5 });
    expect(db.query.mock.calls[0][1]).toEqual([USER_ID, 'assistant', 'gemini-x', 12, 0]);
  });

  it('getWeeklyUsage et getMonthlyUsage : somme des tokens et nombre de requêtes', async () => {
    const now = new Date('2025-12-10T15:00:00Z');
    const db = createFakeDb({
      usage: [
        { user_id: USER_ID, prompt_tokens: 100, output_tokens: 20, created_at: new Date('2025-12-08T00:00:00Z') },
        { user_id: USER_ID, prompt_tokens: 7, output_tokens: 3, created_at: new Date('2025-12-10T09:00:00Z') },
        { user_id: USER_ID, prompt_tokens: 999, output_tokens: 1, created_at: new Date('2025-12-07T23:59:59Z') }, // semaine précédente
        { user_id: 'autre', prompt_tokens: 5, output_tokens: 5, created_at: now },
      ],
    });
    const week = await getWeeklyUsage(db, USER_ID, now);
    expect(week).toMatchObject({ tokens: 130, requests: 2 });
    expect(week.since.toISOString()).toBe('2025-12-08T00:00:00.000Z');
    expect(week.resetAt.toISOString()).toBe('2025-12-15T00:00:00.000Z');
    const month = await getMonthlyUsage(db, USER_ID, now);
    expect(month).toMatchObject({ tokens: 1130, requests: 3 });
    expect(month.since.toISOString()).toBe('2025-12-01T00:00:00.000Z');
  });

  it('début de semaine : lundi 00:00 UTC, quel que soit le jour', () => {
    expect(weekStartUtc(new Date('2025-12-08T00:00:00Z')).toISOString()).toBe('2025-12-08T00:00:00.000Z'); // lundi
    expect(weekStartUtc(new Date('2025-12-14T23:59:59Z')).toISOString()).toBe('2025-12-08T00:00:00.000Z'); // dimanche
    expect(weekStartUtc(new Date('2026-01-01T12:00:00Z')).toISOString()).toBe('2025-12-29T00:00:00.000Z'); // à cheval sur l'année
    expect(nextWeekResetUtc(new Date('2025-12-14T23:59:59Z')).toISOString()).toBe('2025-12-15T00:00:00.000Z');
  });

  it('validations', () => {
    expect(isUuid(USER_ID)).toBe(true);
    expect(isUuid("1' OR '1'='1")).toBe(false);
    expect(isValidEmail('Demo@Example.com')).toBe(true);
    expect(isValidEmail('pas-un-email')).toBe(false);
  });
});

describe('pool : activation et TLS', () => {
  it('activée seulement si DATABASE_URL est renseignée', () => {
    expect(isDbEnabled({})).toBe(false);
    expect(isDbEnabled({ DATABASE_URL: '  ' })).toBe(false);
    expect(isDbEnabled({ DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB' })).toBe(true);
  });

  it('sslmode=require active TLS et retire le paramètre de la chaîne', () => {
    const cfg = buildPoolConfig({ DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require' });
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
    expect(cfg.connectionString).not.toContain('sslmode');
    const verified = buildPoolConfig({ DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB?sslmode=require', DATABASE_SSL_CA: 'PEM' });
    expect(verified.ssl).toEqual({ rejectUnauthorized: true, ca: 'PEM' });
    expect(buildPoolConfig({ DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB?sslmode=verify-full' }).ssl).toEqual({ rejectUnauthorized: true });
    expect(buildPoolConfig({ DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB' }).ssl).toBe(false);
  });

  it('les erreurs de configuration ne révèlent pas la chaîne de connexion', () => {
    expect(() => buildPoolConfig({ DATABASE_URL: 'pas une url PASSWORD' })).toThrow(/^DATABASE_URL invalide/);
    try { buildPoolConfig({ DATABASE_URL: 'pas une url PASSWORD' }); } catch (e) { expect(e.message).not.toContain('PASSWORD'); }
    expect(safeErrorCode({ code: 'ECONNREFUSED', message: 'connect 10.0.0.1' })).toBe('ECONNREFUSED');
    expect(safeErrorCode({ code: 'host 10.0.0.1' })).toBe('erreur');
    expect(safeErrorCode(null)).toBe('erreur');
  });

  it('withTransaction : COMMIT si succès, ROLLBACK si erreur, connexion toujours rendue', async () => {
    const client = { query: vi.fn(async () => ({ rows: [] })), release: vi.fn() };
    const pool = { connect: vi.fn(async () => client) };
    await withTransaction(pool, async (c) => c.query('SELECT 1'));
    expect(client.query.mock.calls.map((c) => c[0])).toEqual(['BEGIN', 'SELECT 1', 'COMMIT']);
    client.query.mockClear();
    await expect(withTransaction(pool, async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(client.query.mock.calls.map((c) => c[0])).toEqual(['BEGIN', 'ROLLBACK']);
    expect(client.release).toHaveBeenCalledTimes(2);
  });
});
