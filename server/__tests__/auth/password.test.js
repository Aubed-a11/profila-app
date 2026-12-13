import { describe, it, expect } from 'vitest';
import { hashPassword, passwordProblem, verifyPassword } from '../../auth/password.js';

describe('mots de passe (scrypt)', () => {
  it('empreinte salée : deux hachages du même mot de passe diffèrent, les deux se vérifient', async () => {
    const a = await hashPassword('motdepasse42');
    const b = await hashPassword('motdepasse42');
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('motdepasse42');
    expect(await verifyPassword('motdepasse42', a)).toBe(true);
    expect(await verifyPassword('motdepasse42', b)).toBe(true);
  });

  it('refuse un mauvais mot de passe et toute empreinte mal formée', async () => {
    const h = await hashPassword('motdepasse42');
    expect(await verifyPassword('motdepasse43', h)).toBe(false);
    expect(await verifyPassword('motdepasse42', 'md5$abc')).toBe(false);
    expect(await verifyPassword('motdepasse42', 'scrypt$99999999$8$1$AAAA$BBBB')).toBe(false);
    expect(await verifyPassword('motdepasse42', null)).toBe(false);
  });

  it('règle : 10 caractères minimum, une lettre et un chiffre', () => {
    expect(passwordProblem('court1')).toMatch(/10 caractères/);
    expect(passwordProblem('seulementdeslettres')).toMatch(/lettre et un chiffre/);
    expect(passwordProblem('12345678901')).toMatch(/lettre et un chiffre/);
    expect(passwordProblem('x'.repeat(129) + '1')).toMatch(/128/);
    expect(passwordProblem('bonmotdepasse7')).toBeNull();
  });
});
