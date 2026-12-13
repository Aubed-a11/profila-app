import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { authActionFromPath, handleAuthRequest, resetAuthAttempts } from '../../auth/authHandler.js';
import { hashToken } from '../../auth/session.js';
import { resolveUserId } from '../../db/usageGuard.js';
import * as repos from '../../db/repositories.js';
import * as accounts from '../../db/accounts.js';
import { createFakeDb } from '../db/fakeDb.js';

const ENV = { DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DB' };
const BASE = { origin: 'https://profila.app', host: 'profila.app', 'x-forwarded-proto': 'https', 'x-forwarded-for': '1.2.3.4' };
const NOW = new Date('2026-12-09T10:00:00Z');

const cookieOf = (res) => /profila_session=([^;]*)/.exec(res.headers?.['Set-Cookie'] || '')?.[1];

function setup(env = ENV) {
  const db = createFakeDb({ clock: () => NOW });
  const call = (action, { method = action === 'me' ? 'GET' : 'POST', body, headers = {}, rawBody } = {}) => handleAuthRequest({
    action, method, env, now: NOW,
    headers: { ...BASE, ...headers },
    rawBody: rawBody ?? (body ? JSON.stringify(body) : ''),
    loadDb: async () => ({ db, repos, accounts }),
  });
  return { db, call };
}

const withCookie = (token) => ({ cookie: `profila_session=${token}` });

describe('authentification /api/auth/*', () => {
  let errorSpy;
  beforeEach(() => {
    resetAuthAttempts();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errorSpy.mockRestore());

  it('sans DATABASE_URL : me → 200 authEnabled false, autres routes 503 AUTH_DISABLED, base jamais chargée', async () => {
    const loadDb = vi.fn();
    const me = await handleAuthRequest({ action: 'me', method: 'GET', headers: BASE, env: {}, loadDb });
    expect(me).toEqual({ status: 200, json: { authEnabled: false, user: null } });
    const res = await handleAuthRequest({ action: 'login', method: 'POST', headers: BASE, rawBody: '{}', env: {}, loadDb });
    expect(res.status).toBe(503);
    expect(res.json.error.status).toBe('AUTH_DISABLED');
    expect(loadDb).not.toHaveBeenCalled();
  });

  it('inscription : 201, cookie HttpOnly Secure, mot de passe haché, jeton stocké haché', async () => {
    const { db, call } = setup();
    const res = await call('register', { body: { email: ' Ivy@Example.com ', password: 'motdepasse42', name: 'Ivy' } });
    expect(res.status).toBe(201);
    expect(res.json.user).toMatchObject({ email: 'ivy@example.com', name: 'Ivy', plan: 'free' });
    expect(res.json.user).not.toHaveProperty('password_hash');
    expect(res.headers['Set-Cookie']).toMatch(/HttpOnly; SameSite=Lax; Max-Age=604800; Secure$/);
    const token = cookieOf(res);
    expect(db.state.users[0].password_hash).toMatch(/^scrypt\$/);
    expect(db.state.sessions).toHaveLength(1);
    expect(db.state.sessions[0].token_hash).toBe(hashToken(token));
    expect(db.state.sessions[0].token_hash).not.toBe(token);
    expect(db.state.prefs).toHaveLength(1);
    // Aucune requête ne contient le mot de passe en clair.
    expect(JSON.stringify(db.log)).not.toContain('motdepasse42');
  });

  it('me : compte, quota et usage avec le cookie ; user null (200) sans', async () => {
    const { call } = setup();
    const token = cookieOf(await call('register', { body: { email: 'a@example.com', password: 'motdepasse42' } }));
    const me = await call('me', { headers: withCookie(token) });
    expect(me.status).toBe(200);
    expect(me.json.user.email).toBe('a@example.com');
    expect(me.json.quota).toEqual({ tokens: 50000, requests: 30 });
    expect(me.json.usage).toMatchObject({ tokens: 0, requests: 0 });
    expect((await call('me')).json).toEqual({ authEnabled: true, user: null });
    expect((await call('me', { headers: { cookie: 'profila_session=faux' } })).json.user).toBeNull();
  });

  it('inscription refusée : email pris (409), email invalide, mot de passe faible (400), inscriptions fermées (403)', async () => {
    const { call } = setup();
    await call('register', { body: { email: 'a@example.com', password: 'motdepasse42' } });
    expect((await call('register', { body: { email: 'A@example.com', password: 'motdepasse42' } })).json.error.status).toBe('EMAIL_TAKEN');
    expect((await call('register', { body: { email: 'pas-un-email', password: 'motdepasse42' } })).json.error.status).toBe('INVALID_EMAIL');
    expect((await call('register', { body: { email: 'b@example.com', password: 'court' } })).json.error.status).toBe('WEAK_PASSWORD');
    const closed = setup({ ...ENV, AUTH_ALLOW_SIGNUP: 'false' });
    expect((await closed.call('register', { body: { email: 'c@example.com', password: 'motdepasse42' } })).status).toBe(403);
  });

  it('connexion : même 401 pour mot de passe faux et compte inconnu, nouvelle session si correct', async () => {
    const { db, call } = setup();
    const first = cookieOf(await call('register', { body: { email: 'a@example.com', password: 'motdepasse42' } }));
    const wrong = await call('login', { body: { email: 'a@example.com', password: 'mauvais12345' } });
    const unknown = await call('login', { body: { email: 'zz@example.com', password: 'motdepasse42' } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.json).toEqual(unknown.json);
    expect(wrong.headers).toBeUndefined();

    const ok = await call('login', { body: { email: 'A@EXAMPLE.COM', password: 'motdepasse42' }, headers: withCookie(first) });
    expect(ok.status).toBe(200);
    const second = cookieOf(ok);
    expect(second).not.toBe(first);
    // L'ancienne session présentée à la connexion est supprimée (pas de fixation).
    expect(db.state.sessions.map((s) => s.token_hash)).toEqual([hashToken(second)]);
  });

  it('compte créé par script sans mot de passe : connexion refusée', async () => {
    const { db, call } = setup();
    await accounts.createAccount(db, { email: 'script@example.com' });
    expect((await call('login', { body: { email: 'script@example.com', password: 'motdepasse42' } })).status).toBe(401);
    await accounts.setAccountPassword(db, { email: 'script@example.com', password: 'motdepasse42' });
    expect((await call('login', { body: { email: 'script@example.com', password: 'motdepasse42' } })).status).toBe(200);
  });

  it('déconnexion : supprime la session et efface le cookie', async () => {
    const { db, call } = setup();
    const token = cookieOf(await call('register', { body: { email: 'a@example.com', password: 'motdepasse42' } }));
    const out = await call('logout', { headers: withCookie(token) });
    expect(out.status).toBe(200);
    expect(out.headers['Set-Cookie']).toMatch(/Max-Age=0/);
    expect(db.state.sessions).toHaveLength(0);
    expect((await call('me', { headers: withCookie(token) })).json.user).toBeNull();
  });

  it('protections : origine étrangère 403, mauvaise méthode 405, corps trop gros 413, 11e tentative 429', async () => {
    const { call } = setup();
    expect((await call('login', { body: {}, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('login', { method: 'GET' })).status).toBe(405);
    expect((await call('register', { rawBody: 'x'.repeat(9000) })).status).toBe(413);
    const statuses = [];
    for (let i = 0; i < 11; i += 1) statuses.push((await call('login', { body: { email: 'a@example.com', password: 'motdepasse4' + i } })).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('routes : seules les 4 actions connues', () => {
    expect(authActionFromPath('/api/auth/login')).toBe('login');
    expect(authActionFromPath('/api/auth/me?x=1')).toBe('me');
    expect(authActionFromPath('/api/auth/admin')).toBeNull();
    expect(authActionFromPath('/api/gemini')).toBeNull();
  });
});

describe('identification pour les quotas', () => {
  it('session valide → son utilisateur ; en-tête brut ignoré sauf AUTH_ALLOW_USER_HEADER=true', async () => {
    const { db, call } = setup();
    resetAuthAttempts();
    const token = cookieOf(await call('register', { body: { email: 'a@example.com', password: 'motdepasse42' } }));
    const id = db.state.users[0].id;
    const forged = { 'x-profila-user': '99999999-2222-4333-8444-555555555555' };
    expect(await resolveUserId({ db, headers: withCookie(token), env: ENV })).toBe(id);
    expect(await resolveUserId({ db, headers: forged, env: ENV })).toBe('');
    expect(await resolveUserId({ db, headers: forged, env: { ...ENV, AUTH_ALLOW_USER_HEADER: 'true' } })).toBe(forged['x-profila-user']);
    // La session prime sur l'en-tête.
    expect(await resolveUserId({ db, headers: { ...forged, ...withCookie(token) }, env: { ...ENV, AUTH_ALLOW_USER_HEADER: 'true' } })).toBe(id);
  });
});
