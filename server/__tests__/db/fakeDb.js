// Base simulée en mémoire pour les tests unitaires (aucune vraie base nécessaire).
// Elle reconnaît les requêtes du dépôt par leur forme et vérifie qu'elles sont
// paramétrées. Ce n'est pas un moteur SQL : juste assez pour tester la logique.
import { vi } from 'vitest';

export function connectionError() {
  // Message volontairement « sensible » : il ne doit jamais apparaître dans les logs.
  return Object.assign(new Error('connect ECONNREFUSED 10.20.30.40:5432 user=secret_user'), { code: 'ECONNREFUSED' });
}

export function createFakeDb({
  users = [], plans = { free: { tokens: 50000, requests: 30 }, pro: { tokens: 500000, requests: 300 } },
  usage = [], failOn = null, clock = () => new Date(),
} = {}) {
  const state = { users: [...users], plans: { ...plans }, usage: [...usage], prefs: [], migrations: [] };
  const log = [];

  async function query(sql, params = []) {
    log.push({ sql, params });
    if (failOn && failOn.test(sql)) throw connectionError();
    const one = (rows) => ({ rows, rowCount: rows.length });

    if (/FROM users u LEFT JOIN plans/.test(sql)) {
      const u = state.users.find((x) => x.id === params[0]);
      if (!u) return one([]);
      const p = state.plans[u.plan];
      return one([{ id: u.id, email: u.email, plan: u.plan, weekly_token_quota: p?.tokens ?? null, weekly_request_quota: p?.requests ?? null }]);
    }
    if (/FROM token_usage/.test(sql)) {
      const rows = state.usage.filter((r) => r.user_id === params[0] && r.created_at >= params[1]);
      const tokens = rows.reduce((n, r) => n + r.prompt_tokens + r.output_tokens, 0);
      return one([{ tokens: String(tokens), requests: rows.length }]);
    }
    if (/^\s*INSERT INTO token_usage/.test(sql)) {
      state.usage.push({ user_id: params[0], feature: params[1], model: params[2], prompt_tokens: params[3], output_tokens: params[4], created_at: clock() });
      return one([]);
    }
    if (/SELECT 1 FROM plans WHERE code/.test(sql)) return one(state.plans[params[0]] ? [{ '?column?': 1 }] : []);
    if (/FROM plans ORDER BY/.test(sql)) return one(Object.keys(state.plans).map((code) => ({ code })));
    if (/FROM users WHERE email/.test(sql)) return one(state.users.filter((u) => u.email === params[0]));
    if (/^\s*INSERT INTO users \(email, display_name, plan\) VALUES \(\$1, \$2, \$3\)/.test(sql)) {
      if (state.users.some((u) => u.email === params[0])) throw Object.assign(new Error('duplicate key'), { code: '23505' });
      const user = { id: `00000000-0000-4000-8000-${String(state.users.length + 1).padStart(12, '0')}`, email: params[0], display_name: params[1], plan: params[2] };
      state.users.push(user);
      return one([user]);
    }
    if (/^\s*UPDATE users SET plan/.test(sql)) {
      const u = state.users.find((x) => x.email === params[0]);
      if (!u) return one([]);
      u.plan = params[1];
      return one([{ id: u.id, email: u.email, plan: u.plan }]);
    }
    if (/^\s*INSERT INTO user_preferences \(user_id\) VALUES/.test(sql)) {
      if (!state.prefs.some((p) => p.user_id === params[0])) state.prefs.push({ user_id: params[0], language: 'fr' });
      return one([]);
    }
    return one([]);
  }

  const pool = {
    state,
    log,
    query: vi.fn(query),
    connect: vi.fn(async () => ({ query: vi.fn(query), release: vi.fn() })),
  };
  return pool;
}

export const USER_ID = '11111111-2222-4333-8444-555555555555';
export const sampleUser = (over = {}) => ({ id: USER_ID, email: 'demo@example.com', display_name: 'Démo', plan: 'free', ...over });
