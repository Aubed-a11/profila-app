import { describe, it, expect } from 'vitest';
import {
  clearedSessionCookie, hashToken, isSecureRequest, newToken, parseCookies, sessionCookie, sessionTokenFrom,
} from '../../auth/session.js';

describe('cookies de session', () => {
  it('jeton de 256 bits, base64url, empreinte SHA-256 différente du jeton', () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(t);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toContain(t);
  });

  it('cookie HttpOnly, SameSite=Lax, Path=/, Secure seulement en HTTPS', () => {
    const c = sessionCookie('abc', { secure: true, maxAgeMs: 7 * 24 * 3600 * 1000 });
    expect(c).toBe('profila_session=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800; Secure');
    expect(sessionCookie('abc', { secure: false, maxAgeMs: 1000 })).not.toMatch(/Secure/);
    expect(clearedSessionCookie({ secure: true })).toMatch(/^profila_session=; .*Max-Age=0; Secure$/);
    expect(isSecureRequest({ 'x-forwarded-proto': 'https' }, {})).toBe(true);
    expect(isSecureRequest({}, {})).toBe(false);
    expect(isSecureRequest({}, { COOKIE_SECURE: 'true' })).toBe(true);
  });

  it('lecture : ignore les jetons mal formés et les autres cookies', () => {
    const t = newToken();
    expect(parseCookies(`a=1; profila_session=${t}; b=%C3%A9`)).toEqual({ a: '1', profila_session: t, b: 'é' });
    expect(sessionTokenFrom({ cookie: `x=y; profila_session=${t}` })).toBe(t);
    expect(sessionTokenFrom({ cookie: 'profila_session=../../etc' })).toBeNull();
    expect(sessionTokenFrom({})).toBeNull();
  });
});
