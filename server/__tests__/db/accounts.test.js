import { describe, it, expect } from 'vitest';
import { AccountError, changePlan, createAccount, weeklyReport } from '../../db/accounts.js';
import { createFakeDb } from './fakeDb.js';

const statements = (db) => db.connect.mock.results.flatMap((r) => r.value).length;

describe('gestion des comptes (scripts user:*)', () => {
  it('crée l’utilisateur et ses préférences par défaut dans une transaction', async () => {
    const db = createFakeDb();
    const user = await createAccount(db, { email: ' Awa@Example.com ', name: 'Awa', plan: 'pro' });
    expect(user).toMatchObject({ email: 'awa@example.com', display_name: 'Awa', plan: 'pro' });
    expect(db.state.prefs).toEqual([{ user_id: user.id, language: 'fr' }]);
    expect(statements(db)).toBe(1);
    const client = await db.connect.mock.results[0].value;
    const sqls = client.query.mock.calls.map((c) => c[0].trim().split(/\s+/).slice(0, 3).join(' '));
    expect(sqls[0]).toBe('BEGIN');
    expect(sqls.at(-1)).toBe('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  it('refuse un doublon avec un message clair', async () => {
    const db = createFakeDb({ users: [{ id: 'x', email: 'awa@example.com', plan: 'free' }] });
    await expect(createAccount(db, { email: 'AWA@example.com' })).rejects.toThrow('Un compte existe déjà pour awa@example.com.');
    const client = await db.connect.mock.results[0].value;
    expect(client.query.mock.calls.map((c) => c[0])).toContain('ROLLBACK');
    expect(db.state.prefs).toHaveLength(0);
  });

  it('refuse un email invalide ou un plan inconnu', async () => {
    const db = createFakeDb();
    await expect(createAccount(db, { email: 'pas-un-email' })).rejects.toMatchObject({ code: 'INVALID_EMAIL' });
    await expect(createAccount(db, { email: 'a@example.com', plan: 'gold' })).rejects.toThrow(/Plan « gold » inconnu \(plans disponibles : free, pro\)/);
    expect(db.state.users).toHaveLength(0);
  });

  it('change de plan et rapporte l’usage de la semaine', async () => {
    const db = createFakeDb({ users: [{ id: '11111111-2222-4333-8444-555555555555', email: 'awa@example.com', plan: 'free' }] });
    expect(await changePlan(db, { email: 'awa@example.com', plan: 'pro' })).toMatchObject({ plan: 'pro' });
    await expect(changePlan(db, { email: 'inconnu@example.com', plan: 'pro' })).rejects.toBeInstanceOf(AccountError);
    const report = await weeklyReport(db, { email: 'awa@example.com', now: new Date('2025-12-10T15:00:00Z') });
    expect(report).toMatchObject({
      plan: 'pro', quota: { tokens: 500000, requests: 300 }, usage: { tokens: 0, requests: 0 },
      weekStart: '2025-12-08T00:00:00.000Z', resetAt: '2025-12-15T00:00:00.000Z',
    });
  });
});
