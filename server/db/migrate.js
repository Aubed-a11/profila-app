// Applique, dans l'ordre, les migrations SQL `NNN_nom.sql` non encore appliquées.
// Chaque fichier est exécuté dans sa propre transaction, puis enregistré dans
// schema_migrations. Un verrou consultatif empêche deux exécutions simultanées.
//
// Usage : npm run db:migrate   (lit DATABASE_URL dans l'environnement ou dans .env)
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { closePool, getPool, isDbEnabled, safeErrorCode } from './pool.js';

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
const MIGRATION_FILE = /^(\d{3})_[\w-]+\.sql$/;
const LOCK_KEY = 4207151; // identifiant arbitraire du verrou consultatif

/** Liste triée des migrations du dossier ({ version, file, sql }). Les *.sql.example sont ignorés. */
export async function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter((f) => MIGRATION_FILE.test(f)).sort();
  const seen = new Set();
  const migrations = [];
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    const num = file.slice(0, 3);
    if (seen.has(num)) throw new Error(`Deux migrations portent le numéro ${num}.`);
    seen.add(num);
    migrations.push({ version, file, sql: await readFile(join(dir, file), 'utf8') });
  }
  return migrations;
}

/**
 * Applique les migrations manquantes avec un client pg (connexion dédiée).
 * Renvoie la liste des versions appliquées pendant cet appel.
 */
export async function runMigrations(client, { migrations, log = () => {} } = {}) {
  const list = migrations || await loadMigrations();
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const { rows } = await client.query('SELECT version FROM schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    const applied = [];
    for (const m of list) {
      if (done.has(m.version)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query(
          'INSERT INTO schema_migrations (version, applied_at) VALUES ($1, now()) ON CONFLICT (version) DO NOTHING',
          [m.version],
        );
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Échec de la migration ${m.version} (${safeErrorCode(e)}) : ${e.message}`);
      }
      applied.push(m.version);
      log(`Migration appliquée : ${m.version}`);
    }
    if (!applied.length) log('Base à jour : aucune migration à appliquer.');
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}

async function main() {
  if (!isDbEnabled()) {
    console.error('DATABASE_URL absente : définissez-la dans .env (voir .env.example).');
    process.exitCode = 1;
    return;
  }
  const pool = await getPool();
  let client;
  try {
    client = await pool.connect();
    await runMigrations(client, { log: (m) => console.log(m) });
  } catch (e) {
    // Les messages SQL sont utiles ; les erreurs de connexion sont réduites à leur code.
    console.error(e.message?.startsWith('Échec de la migration') ? e.message : `Connexion à la base impossible (${safeErrorCode(e)}).`);
    process.exitCode = 1;
  } finally {
    client?.release();
    await closePool();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
