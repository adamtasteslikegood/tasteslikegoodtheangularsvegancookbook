import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('./valkey.js', () => ({
  createValkeyClient: async () => null,
  shutdownValkey: async () => {},
}));

vi.mock('./flask-auth.js', () => ({
  getFlaskAuthHeader: async () => null,
}));

vi.mock('./security.js', async (importOriginal) => {
  const security = await importOriginal<typeof import('./security.js')>();
  return {
    ...security,
    createApiLimiter: () => security.createApiLimiter(null, 60_000, 6),
    createExpensiveOperationLimiter: () =>
      security.createExpensiveOperationLimiter(null, 60_000, 2),
  };
});

const servers: http.Server[] = [];
const delivered: { path: string | undefined; bytes: number }[] = [];
const toolsPath = '/api/agent/tools';
let baseUrl: string;
let proxyLimit: number;

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function request(path: string, body?: string) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body,
  });
  return { status: response.status, body: await response.json() };
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv('RECIPE_WRITE_PAUSE', '');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv(
    'FLASK_BACKEND_URL',
    await listen(
      http.createServer(async (req, res) => {
        // Record on arrival, so a request Express starts forwarding and then
        // abandons still shows up in the "nothing reached Flask" assertions.
        const entry = { path: req.url, bytes: 0 };
        delivered.push(entry);
        try {
          for await (const chunk of req) entry.bytes += chunk.length;
        } catch {
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      })
    )
  );
  const { app, ready } = await import('./index.js');
  await ready;
  delivered.length = 0;
  baseUrl = await listen(http.createServer(app));
  proxyLimit = (await import('./proxy.js')).MAX_PROXY_BODY_BYTES;
});

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        })
    )
  );
  vi.unstubAllEnvs();
});

describe('agent tool limits on the Express API mount (KAN-404)', () => {
  it('shares the generation budget with the SPA, without charging discovery or read tools to it', async () => {
    const webBody = JSON.stringify({ prompt: 'A vegan soup' });
    expect((await request('/api/generate', webBody)).status).toBe(200);
    expect((await request(`${toolsPath}/generate_recipe`, '{}')).status).toBe(200);

    const limited = await request(`${toolsPath}/generate_recipe_image`, '{}');
    expect(limited.status).toBe(429);
    expect(limited.body.error).toContain('for this operation');
    expect((await request(toolsPath)).status).toBe(200);
    expect((await request(`${toolsPath}/search_recipes`, '{"query":"soup"}')).status).toBe(200);
    expect((await request(`${toolsPath}/get_recipe`, '{}')).status).toBe(200);

    const generalLimit = await request(`${toolsPath}/get_generation_status`, '{}');
    expect(generalLimit.status).toBe(429);
    expect(generalLimit.body.error).not.toBe(limited.body.error);
    expect(delivered.map(({ path }) => path)).toEqual([
      '/api/generate',
      `${toolsPath}/generate_recipe`,
      toolsPath,
      `${toolsPath}/search_recipes`,
      `${toolsPath}/get_recipe`,
    ]);
  });

  it('keeps reads available during a recipe write pause without forwarding a generation call', async () => {
    vi.stubEnv('RECIPE_WRITE_PAUSE', '1');
    const paused = await request(`${toolsPath}/generate_recipe`, '{}');
    expect(paused.status).toBe(503);
    expect(paused.body.code).toBe('RECIPE_WRITE_PAUSE');
    const read = `${toolsPath}/search_recipes`;
    const readBody = JSON.stringify({ query: 'soup' });
    expect((await request(read, readBody)).status).toBe(200);
    expect(delivered).toEqual([{ path: read, bytes: Buffer.byteLength(readBody) }]);
  });

  it('refuses a declared payload above the Express proxy cap but forwards one at the cap', async () => {
    const read = `${toolsPath}/search_recipes`;
    const jsonOverhead = Buffer.byteLength(JSON.stringify({ query: '' }));
    const jsonAtSize = (size: number) => JSON.stringify({ query: 'x'.repeat(size - jsonOverhead) });
    expect((await request(read, jsonAtSize(proxyLimit + 1))).status).toBe(413);
    expect(delivered).toEqual([]);
    expect((await request(read, jsonAtSize(proxyLimit))).status).toBe(200);
    expect(delivered).toEqual([{ path: read, bytes: proxyLimit }]);
  });
});
