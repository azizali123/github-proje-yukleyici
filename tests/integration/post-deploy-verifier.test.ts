import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { verifyLiveDeployment } from '../../src/main/verifier/post-deploy-verifier';

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

describe('verifyLiveDeployment (mock HTTP server)', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it('handles 404 -> 200 propagation delay with ?t= cache buster and returns live', async () => {
    let rootHits = 0;
    const seenQueries: string[] = [];

    const srv = await startMockServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/app/') {
        rootHits++;
        seenQueries.push(parsed.searchParams.get('t') ?? '');
        if (rootHits < 3) {
          res.writeHead(404, { 'Content-Type': 'text/html' });
          res.end("<h1>404</h1><p>There isn't a GitHub Pages site here.</p>");
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><link rel="stylesheet" href="./style.css"></head><body>OK</body></html>');
        return;
      }
      if (parsed.pathname === '/app/style.css') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end('body { color: green; }');
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    closers.push(srv.close);

    const slept: number[] = [];
    const result = await verifyLiveDeployment({
      htmlUrl: `${srv.url}/app/`,
      getDeployPipelineState: async () => ({ ready: true, failed: false, detail: 'ok' }),
      backoffMs: [10, 20, 40],
      maxWaitMs: 10000,
      sleepImpl: async (ms) => {
        slept.push(ms);
      }
    });

    expect(result.status).toBe('live');
    expect(rootHits).toBe(3);
    expect(seenQueries.every((q) => /^\d+$/.test(q))).toBe(true);
    expect(slept).toEqual([10, 20]);
  });

  it('returns unverified on persistent GitHub 404 until timeout with Turkish message', async () => {
    const srv = await startMockServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end("<h1>404</h1><p>There isn't a GitHub Pages site here.</p>");
    });
    closers.push(srv.close);

    let fakeNow = 1000;
    const result = await verifyLiveDeployment({
      htmlUrl: `${srv.url}/missing/`,
      getDeployPipelineState: async () => ({ ready: true, failed: false, detail: 'built' }),
      backoffMs: [500, 1000],
      maxWaitMs: 1200,
      nowImpl: () => fakeNow,
      sleepImpl: async (ms) => {
        fakeNow += ms;
      }
    });

    expect(result.status).toBe('unverified');
    expect(result.message).toContain('GitHub Pages');
    expect(result.message).not.toContain("There isn't a GitHub Pages site here");
  });

  it('returns live_broken when root is 200 but an asset is 404, and attaches SPA deep-link warning', async () => {
    const srv = await startMockServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/broken/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><script src="/assets/missing.js"></script></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('404');
    });
    closers.push(srv.close);

    const result = await verifyLiveDeployment({
      htmlUrl: `${srv.url}/broken/`,
      getDeployPipelineState: async () => ({ ready: true, failed: false, detail: 'ok' }),
      checkSpaDeepLink: true,
      backoffMs: [10],
      maxWaitMs: 5000,
      sleepImpl: async () => {}
    });

    expect(result.status).toBe('live_broken');
    expect(result.rootStatus).toBe(200);
    expect(result.brokenAssets.length).toBe(1);
    expect(result.brokenAssets[0]!.reference).toBe('/assets/missing.js');
    expect(result.warnings.some((w) => w.includes('Derin bağlantı'))).toBe(true);
  });

  it('regression: ignores cross-origin CDN (fonts.gstatic.com HTTP 0) failures and returns live', async () => {
    const srv = await startMockServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (parsed.pathname === '/dino-run-game/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>DinoRun</h1></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('404');
    });
    closers.push(srv.close);

    const result = await verifyLiveDeployment({
      htmlUrl: `${srv.url}/dino-run-game/`,
      getDeployPipelineState: async () => ({ ready: true, failed: false, detail: 'built' }),
      browserCheckRunner: async () => ({
        failedRequests: [
          {
            url: 'https://fonts.gstatic.com/s/plusjakartasans/v12/LDIoaomQNQcsA88c7O9yZ4KMCoOg4Ko20yw.woff2',
            status: 0
          }
        ],
        consoleErrors: [],
        loadFailed: false,
        inApp404Detected: false
      }),
      backoffMs: [10],
      maxWaitMs: 3000,
      sleepImpl: async () => {}
    });

    expect(result.status).toBe('live');
    expect(result.brokenAssets).toEqual([]);
  });
});
