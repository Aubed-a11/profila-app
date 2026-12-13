// npm run user:usage -- --email <email>
import { weeklyReport } from '../accounts.js';
import { requireOption, readOptions, runScript } from './cli.js';

const USAGE = 'npm run user:usage -- --email <email>';
const pct = (used, max) => (max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0);

await runScript(async (pool) => {
  const opts = readOptions(process.argv.slice(2), { email: { type: 'string' } }, USAGE);
  requireOption(opts, 'email', USAGE);
  const r = await weeklyReport(pool, { email: opts.email });
  console.log(`Compte   : ${r.email} (id ${r.id})`);
  console.log(`Plan     : ${r.plan}`);
  console.log(`Semaine  : depuis ${r.weekStart} (lundi 00:00 UTC)`);
  console.log(`Tokens   : ${r.usage.tokens} / ${r.quota.tokens} (${pct(r.usage.tokens, r.quota.tokens)} %)`);
  console.log(`Requêtes : ${r.usage.requests} / ${r.quota.requests} (${pct(r.usage.requests, r.quota.requests)} %)`);
  console.log(`Remise à zéro : ${r.resetAt}`);
});
