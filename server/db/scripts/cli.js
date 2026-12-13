// Outils communs aux scripts de comptes : lecture des options et connexion.
// Les messages d'erreur ne contiennent jamais DATABASE_URL ni de détail de connexion.
import { parseArgs } from 'node:util';
import { closePool, getPool, isDbEnabled, safeErrorCode } from '../pool.js';
import { AccountError } from '../accounts.js';

export function readOptions(argv, options, usage) {
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values;
  } catch (e) {
    throw new AccountError('USAGE', `${e.message}\nUsage : ${usage}`);
  }
}

export function requireOption(opts, name, usage) {
  if (!opts[name] || !String(opts[name]).trim()) {
    throw new AccountError('USAGE', `Option --${name} manquante.\nUsage : ${usage}`);
  }
}

/** Ouvre le pool, exécute task(pool), affiche une erreur propre et ferme le pool. */
export async function runScript(task) {
  if (!isDbEnabled()) {
    console.error('DATABASE_URL absente : définissez-la dans .env (voir .env.example), puis lancez npm run db:migrate.');
    process.exitCode = 1;
    return;
  }
  try {
    const pool = await getPool();
    await task(pool);
  } catch (e) {
    if (e instanceof AccountError) console.error(`Erreur : ${e.message}`);
    else if (e?.code === '42P01') console.error('Tables absentes : lancez d’abord npm run db:migrate.');
    else console.error(`Base de données inaccessible (${safeErrorCode(e)}).`);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
