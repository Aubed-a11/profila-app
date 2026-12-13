// Pool PostgreSQL (node-postgres) créé PARESSEUSEMENT à partir de DATABASE_URL.
//
// Garde-fous :
// - sans DATABASE_URL, isDbEnabled() renvoie false et `pg` n'est jamais importé ;
// - DATABASE_URL est lue côté serveur uniquement, jamais logguée (même partiellement) ;
// - TLS activé dès que la chaîne contient sslmode=require (ou verify-ca / verify-full).

let poolPromise = null;

export function getDatabaseUrl(env = process.env) {
  return String(env.DATABASE_URL || '').trim();
}

export function isDbEnabled(env = process.env) {
  return getDatabaseUrl(env) !== '';
}

/**
 * Traduit DATABASE_URL en options pg. Le paramètre sslmode est retiré de la chaîne
 * et remplacé par une option `ssl` explicite (sinon pg l'interprète à sa façon).
 * - require     : chiffrement obligatoire (comme libpq) ; certificat vérifié si
 *                 DATABASE_SSL_CA (certificat PEM de l'autorité) est fourni ;
 * - verify-ca / verify-full : chiffrement + vérification du certificat ;
 * - absent / disable : pas de TLS (développement local et CI uniquement).
 */
export function buildPoolConfig(env = process.env) {
  const raw = getDatabaseUrl(env);
  if (!raw) throw new Error('DATABASE_URL absente.');
  let url;
  try { url = new URL(raw); } catch { throw new Error('DATABASE_URL invalide (format attendu : postgres://...).'); }
  const sslmode = (url.searchParams.get('sslmode') || '').toLowerCase();
  url.searchParams.delete('sslmode');

  const ca = String(env.DATABASE_SSL_CA || '').trim();
  let ssl = false;
  if (sslmode === 'verify-ca' || sslmode === 'verify-full') {
    ssl = { rejectUnauthorized: true, ...(ca ? { ca } : {}) };
  } else if (sslmode === 'require' || sslmode === 'prefer') {
    ssl = ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false };
  }

  return {
    connectionString: url.toString(),
    ssl,
    max: Number(env.DATABASE_POOL_MAX) || 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
    application_name: 'profila-app',
  };
}

/** Renvoie le pool partagé (créé au premier appel). */
export async function getPool(env = process.env) {
  if (!isDbEnabled(env)) throw new Error('Base de données désactivée (DATABASE_URL absente).');
  if (!poolPromise) {
    poolPromise = (async () => {
      const { default: pg } = await import('pg');
      const pool = new pg.Pool(buildPoolConfig(env));
      // Erreur sur une connexion inactive : log générique, sans détail de connexion.
      pool.on('error', (e) => console.error(`[db] connexion inactive en erreur (${safeErrorCode(e)})`));
      return pool;
    })();
    poolPromise.catch(() => { poolPromise = null; });
  }
  return poolPromise;
}

export async function closePool() {
  if (!poolPromise) return;
  const p = poolPromise;
  poolPromise = null;
  try { await (await p).end(); } catch { /* déjà fermé */ }
}

/** Exécute fn(client) dans une transaction (BEGIN / COMMIT, ROLLBACK en cas d'erreur). */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* connexion perdue */ }
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Code d'erreur sans donnée sensible : les messages de pg peuvent contenir l'hôte,
 * l'IP ou le nom d'utilisateur ; on ne garde que le code (ECONNREFUSED, 28P01...).
 */
export function safeErrorCode(e) {
  const code = e && typeof e.code === 'string' ? e.code : '';
  return /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'erreur';
}
