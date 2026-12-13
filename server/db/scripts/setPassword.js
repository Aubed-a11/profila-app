// npm run user:set-password -- --email <email>
// Le mot de passe est demandé au clavier (saisie masquée) ou lu sur l'entrée
// standard (ex. : printf '%s' "$MDP" | npm run user:set-password -- --email ...).
// Il n'est jamais passé en argument : il n'apparaît donc ni dans l'historique du
// shell ni dans la liste des processus.
import { setAccountPassword } from '../accounts.js';
import { requireOption, readOptions, runScript } from './cli.js';

const USAGE = 'npm run user:set-password -- --email <email>';

async function readPassword() {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  process.stdout.write('Nouveau mot de passe (saisie masquée) : ');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding('utf8');
  return new Promise((resolve) => {
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.off('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

await runScript(async (pool) => {
  const opts = readOptions(process.argv.slice(2), { email: { type: 'string' } }, USAGE);
  requireOption(opts, 'email', USAGE);
  const password = await readPassword();
  const user = await setAccountPassword(pool, { email: opts.email, password });
  console.log(`Mot de passe défini pour ${user.email}. Toutes ses sessions ont été fermées.`);
});
