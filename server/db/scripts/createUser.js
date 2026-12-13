// npm run user:create -- --email <email> [--name <nom>] [--plan free|pro]
import { createAccount } from '../accounts.js';
import { requireOption, readOptions, runScript } from './cli.js';

const USAGE = 'npm run user:create -- --email <email> [--name <nom>] [--plan free|pro]';

await runScript(async (pool) => {
  const opts = readOptions(process.argv.slice(2), {
    email: { type: 'string' },
    name: { type: 'string' },
    plan: { type: 'string', default: 'free' },
  }, USAGE);
  requireOption(opts, 'email', USAGE);
  const user = await createAccount(pool, { email: opts.email, name: opts.name, plan: opts.plan });
  console.log('Compte créé.');
  console.log(`  id     : ${user.id}`);
  console.log(`  email  : ${user.email}`);
  console.log(`  nom    : ${user.display_name ?? '(non renseigné)'}`);
  console.log(`  plan   : ${user.plan}`);
  console.log('Préférences par défaut créées (langue : fr).');
});
