import { describe, it, expect, vi } from 'vitest';
import { loadMigrations, runMigrations } from '../../db/migrate.js';

// Client simulé qui mémorise les versions appliquées (comme schema_migrations).
function fakeClient({ failOn } = {}) {
  const applied = new Set();
  const executed = [];
  const client = {
    applied,
    executed,
    query: vi.fn(async (sql, params) => {
      executed.push(sql);
      if (failOn && sql === failOn) throw Object.assign(new Error('syntax error'), { code: '42601' });
      if (sql === 'SELECT version FROM schema_migrations') return { rows: [...applied].map((version) => ({ version })) };
      if (sql.startsWith('INSERT INTO schema_migrations')) applied.add(params[0]);
      return { rows: [] };
    }),
  };
  return client;
}

describe('migrations', () => {
  it('le dossier contient 001, 002 puis 003, et ignore le fichier .example', async () => {
    const list = await loadMigrations();
    expect(list.map((m) => m.version)).toEqual(['001_init', '002_plans', '003_auth']);
    expect(list.every((m) => !m.file.endsWith('.example'))).toBe(true);
    // Idempotence du SQL lui-même.
    expect(list[0].sql).toMatch(/CREATE TABLE IF NOT EXISTS users/);
    expect(list[1].sql).toMatch(/ON CONFLICT \(code\) DO NOTHING/);
    expect(list[2].sql).toMatch(/ADD COLUMN IF NOT EXISTS password_hash/);
    expect(list[2].sql).toMatch(/CREATE TABLE IF NOT EXISTS sessions/);
  });

  it('applique dans l’ordre, chacune dans sa transaction, sous verrou', async () => {
    const client = fakeClient();
    const migrations = [
      { version: '001_a', sql: 'SQL A' },
      { version: '002_b', sql: 'SQL B' },
    ];
    const applied = await runMigrations(client, { migrations });
    expect(applied).toEqual(['001_a', '002_b']);
    const seq = client.executed.filter((s) => /^(BEGIN|COMMIT|SQL|SELECT pg_advisory)/.test(s));
    expect(seq).toEqual([
      'SELECT pg_advisory_lock($1)',
      'BEGIN', 'SQL A', 'COMMIT',
      'BEGIN', 'SQL B', 'COMMIT',
      'SELECT pg_advisory_unlock($1)',
    ]);
  });

  it('est idempotente : un second passage n’applique rien', async () => {
    const client = fakeClient();
    const migrations = [{ version: '001_a', sql: 'SQL A' }];
    expect(await runMigrations(client, { migrations })).toEqual(['001_a']);
    client.executed.length = 0;
    expect(await runMigrations(client, { migrations })).toEqual([]);
    expect(client.executed).not.toContain('SQL A');
  });

  it('n’applique que les nouvelles migrations', async () => {
    const client = fakeClient();
    client.applied.add('001_a');
    const applied = await runMigrations(client, { migrations: [{ version: '001_a', sql: 'SQL A' }, { version: '002_b', sql: 'SQL B' }] });
    expect(applied).toEqual(['002_b']);
  });

  it('annule la migration en échec, s’arrête et libère le verrou', async () => {
    const client = fakeClient({ failOn: 'SQL B' });
    const migrations = [{ version: '001_a', sql: 'SQL A' }, { version: '002_b', sql: 'SQL B' }, { version: '003_c', sql: 'SQL C' }];
    await expect(runMigrations(client, { migrations })).rejects.toThrow(/Échec de la migration 002_b \(42601\)/);
    expect(client.executed).toContain('ROLLBACK');
    expect(client.executed).not.toContain('SQL C');
    expect(client.executed.at(-1)).toBe('SELECT pg_advisory_unlock($1)');
    expect([...client.applied]).toEqual(['001_a']);
  });
});
