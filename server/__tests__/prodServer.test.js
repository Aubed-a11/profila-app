import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'profila-dist-'));
mkdirSync(join(root, 'assets'));
writeFileSync(join(root, 'index.html'), '<!doctype html><title>Profila</title>');
writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)');
writeFileSync(join(root, 'assets', 'app.js.br'), 'BROTLI');
writeFileSync(join(root, 'worker.mjs'), 'export {}');
process.env.STATIC_DIR = root;

const { createAppServer, resolveStatic } = await import('../prodServer.js');

let server;
let base;
beforeAll(async () => {
  server = createAppServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

describe('serveur de production (conteneur)', () => {
  it('sert index.html pour les routes de l’application et 404 pour un fichier absent', async () => {
    const page = await fetch(`${base}/builder`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>Profila</title>');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await fetch(`${base}/absent.png`)).status).toBe(404);
  });

  it('ne sort jamais du dossier dist (traversée de répertoire)', async () => {
    expect(await resolveStatic('/../../etc/passwd', root)).toBeNull();
    expect(await resolveStatic('/%2e%2e/%2e%2e/etc/passwd', root)).toBeNull();
    expect(await resolveStatic('/%E0%A4%A', root)).toBeNull();
  });

  it('cache long pour les assets, type MIME .mjs, fichiers précompressés', async () => {
    const asset = await fetch(`${base}/assets/app.js`, { headers: { 'accept-encoding': 'br' } });
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect(asset.headers.get('content-encoding')).toBe('br');
    const mjs = await fetch(`${base}/worker.mjs`);
    expect(mjs.headers.get('content-type')).toContain('text/javascript');
  });

  it('/healthz, /api/gemini relayé, route API inconnue et corps trop gros', async () => {
    expect(await (await fetch(`${base}/healthz`)).text()).toBe('ok');
    const api = await fetch(`${base}/api/gemini`, { method: 'GET' });
    expect(api.status).toBe(405);
    expect(api.headers.get('cache-control')).toBe('no-store');
    expect((await fetch(`${base}/api/autre`)).status).toBe(404);
    const big = await fetch(`${base}/api/gemini`, { method: 'POST', body: 'x'.repeat(600 * 1024) }).catch(() => null);
    if (big) expect(big.status).toBe(413);
  });
});
