// Fonction serveur Vercel : /api/auth/register | login | logout | me.
// Même code que le serveur Docker et Vite (server/auth/authHandler.js).
// Sans DATABASE_URL, répond 503 AUTH_DISABLED : le reste du site est inchangé.
import { AUTH_ACTIONS, handleAuthRequest } from '../../server/auth/authHandler.js';

async function readRawBody(req) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  const action = String(req.query?.action || '');
  const { status, json, headers } = await handleAuthRequest({
    action: AUTH_ACTIONS.includes(action) ? action : '',
    method: req.method,
    headers: req.headers,
    rawBody: req.method === 'POST' ? await readRawBody(req) : '',
  });
  res.setHeader('Cache-Control', 'no-store');
  for (const [name, value] of Object.entries(headers || {})) res.setHeader(name, value);
  res.status(status).json(json);
}
