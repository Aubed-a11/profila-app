// Serveur de production autonome (conteneur Docker) : sert le build Vite (dist/)
// et POST /api/gemini avec EXACTEMENT le même code que la fonction Vercel.
// Utilisé derrière le pare-feu / reverse proxy HTTPS (VM1) ; il n'écoute qu'en HTTP
// sur le réseau privé. Vercel n'utilise pas ce fichier.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handleGeminiRequest } from './geminiProxy.js';
import { authActionFromPath, handleAuthRequest } from './auth/authHandler.js';
import { closePool } from './db/pool.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)), process.env.STATIC_DIR || 'dist');
const PORT = Number(process.env.PORT) || 8080;
const MAX_BODY = 512 * 1024;
const MAX_AUTH_BODY = 8 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
};

async function fileInfo(path) {
  try {
    const s = await stat(path);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

/** Chemin demandé -> fichier de dist/ (jamais en dehors), ou index.html pour les routes de l'app. */
export async function resolveStatic(urlPath, root = ROOT) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath.split('?')[0]); } catch { return null; }
  const target = normalize(join(root, decoded));
  if (target !== root && !target.startsWith(root + sep)) return null; // traversée de répertoire
  const direct = await fileInfo(target);
  if (direct) return { path: target, size: direct.size, spa: false };
  // Route de l'application (pas d'extension) : index.html.
  if (!extname(decoded)) {
    const index = join(root, 'index.html');
    const s = await fileInfo(index);
    if (s) return { path: index, size: s.size, spa: true };
  }
  return null;
}

async function serveStatic(req, res) {
  const found = await resolveStatic(req.url || '/');
  if (!found) {
    res.writeHead(404, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Introuvable');
    return;
  }
  const type = TYPES[extname(found.path).toLowerCase()] || 'application/octet-stream';
  const immutable = found.path.includes(`${sep}assets${sep}`);
  const headers = {
    ...BASE_HEADERS,
    'Content-Type': type,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    Vary: 'Accept-Encoding',
  };
  // Fichiers précompressés produits par le build (.br / .gz) si le navigateur les accepte.
  const accept = String(req.headers['accept-encoding'] || '');
  let path = found.path;
  for (const [enc, ext] of [['br', '.br'], ['gzip', '.gz']]) {
    if (accept.includes(enc) && (await fileInfo(found.path + ext))) {
      path = found.path + ext;
      headers['Content-Encoding'] = enc;
      break;
    }
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
}

/** Corps de la requête, ou null s'il dépasse MAX_BODY (réponse 413 sans tout lire). */
async function readBody(req, max = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createAppServer() {
  return createServer(async (req, res) => {
    try {
      const path = (req.url || '/').split('?')[0];
      if (path === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('ok');
      }
      if (path === '/api/gemini') {
        const rawBody = req.method === 'POST' ? await readBody(req) : '';
        if (rawBody === null) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
          return res.end(JSON.stringify({ error: { code: 413, message: 'Requête trop volumineuse.' } }));
        }
        const { status, json, headers } = await handleGeminiRequest({ method: req.method, headers: req.headers, rawBody });
        res.writeHead(status, {
          ...BASE_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...(headers || {}),
        });
        return res.end(JSON.stringify(json));
      }
      const authAction = authActionFromPath(path);
      if (authAction) {
        const rawBody = req.method === 'POST' ? await readBody(req, MAX_AUTH_BODY) : '';
        if (rawBody === null) {
          res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
          return res.end(JSON.stringify({ error: { code: 413, message: 'Requête trop volumineuse.' } }));
        }
        const { status, json, headers } = await handleAuthRequest({
          action: authAction, method: req.method, headers: req.headers, rawBody,
        });
        res.writeHead(status, {
          ...BASE_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...(headers || {}),
        });
        return res.end(JSON.stringify(json));
      }
      if (path.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: { code: 404, message: 'Route API inconnue.' } }));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        return res.end();
      }
      return await serveStatic(req, res);
    } catch {
      console.error('[server] erreur interne');
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Erreur interne');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = createAppServer();
  server.listen(PORT, '0.0.0.0', () => console.log(`Profila écoute sur le port ${PORT}`));
  const stop = () => server.close(async () => { await closePool(); process.exit(0); });
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
