// Sert POST /api/gemini et /api/auth/* pendant `npm run dev` et `vite preview`, avec le même code
// que la fonction Vercel. La clé est lue dans .env.local (GEMINI_API_KEY), côté Node.
import { loadEnv } from 'vite';
import { handleGeminiRequest } from './geminiProxy.js';
import { authActionFromPath, handleAuthRequest } from './auth/authHandler.js';

export function geminiApiPlugin() {
  let env = process.env;

  const middleware = async (req, res, next) => {
    const path = (req.url || '').split('?')[0];
    const authAction = authActionFromPath(path);
    if (path !== '/api/gemini' && !authAction) return next();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const { status, json, headers } = authAction
      ? await handleAuthRequest({ action: authAction, method: req.method, headers: req.headers, rawBody, env })
      : await handleGeminiRequest({ method: req.method, headers: req.headers, rawBody, env });
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(headers || {})) res.setHeader(name, value);
    res.end(JSON.stringify(json));
  };

  return {
    name: 'profila:api',
    configResolved(config) {
      // Préfixe '' : variables sans « VITE_ », jamais injectées dans le bundle client.
      env = { ...loadEnv(config.mode, config.envDir || process.cwd(), ''), ...process.env };
    },
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}
