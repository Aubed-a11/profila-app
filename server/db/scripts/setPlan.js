// npm run user:set-plan -- --email <email> --plan free|pro
import { changePlan } from '../accounts.js';
import { requireOption, readOptions, runScript } from './cli.js';

const USAGE = 'npm run user:set-plan -- --email <email> --plan free|pro';

await runScript(async (pool) => {
  const opts = readOptions(process.argv.slice(2), {
    email: { type: 'string' },
    plan: { type: 'string' },
  }, USAGE);
  requireOption(opts, 'email', USAGE);
  requireOption(opts, 'plan', USAGE);
  const user = await changePlan(pool, { email: opts.email, plan: opts.plan });
  console.log(`Plan mis à jour : ${user.email} -> ${user.plan} (id ${user.id}).`);
});
