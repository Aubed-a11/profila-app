// État de connexion du site. Le jeton de session est dans un cookie HttpOnly :
// le JavaScript ne le voit jamais, il interroge seulement /api/auth/me.
// Si le serveur n'a pas de base ({ authEnabled: false }) ou pas d'API (site statique),
// status vaut 'disabled' et aucun élément de connexion n'est affiché.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

const AuthContext = createContext(null);

async function callAuth(action, { method = 'POST', body } = {}) {
  let res;
  try {
    res = await fetch(`/api/auth/${action}`, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    return { ok: false, status: 0, code: 'NETWORK', message: 'Serveur injoignable. Vérifie ta connexion.' };
  }
  let json = null;
  try { json = await res.json(); } catch { /* corps non JSON */ }
  if (res.ok) return { ok: true, status: res.status, data: json };
  return {
    ok: false,
    status: res.status,
    code: json?.error?.status || '',
    message: json?.error?.message || `Erreur ${res.status}.`,
  };
}

export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, quota: null, usage: null });

  const refresh = useCallback(async () => {
    const r = await callAuth('me', { method: 'GET' });
    if (r.ok && r.data?.user) {
      setState({ status: 'authenticated', user: r.data.user, quota: r.data.quota, usage: r.data.usage });
    } else if (r.ok && r.data?.authEnabled) {
      setState({ status: 'anonymous', user: null, quota: null, usage: null });
    } else {
      // authEnabled: false, 404 (hébergement sans API) ou réseau : pas de comptes.
      setState({ status: 'disabled', user: null, quota: null, usage: null });
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const login = useCallback(async (email, password) => {
    const r = await callAuth('login', { body: { email, password } });
    if (r.ok) await refresh();
    return r;
  }, [refresh]);

  const register = useCallback(async (email, password, name) => {
    const r = await callAuth('register', { body: { email, password, name } });
    if (r.ok) await refresh();
    return r;
  }, [refresh]);

  const logout = useCallback(async () => {
    await callAuth('logout');
    setState({ status: 'anonymous', user: null, quota: null, usage: null });
  }, []);

  const value = useMemo(() => ({ ...state, refresh, login, register, logout }), [state, refresh, login, register, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth doit être utilisé dans <AuthProvider>.');
  return ctx;
}
