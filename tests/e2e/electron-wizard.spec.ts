import { test, expect, _electron as electron } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AddressInfo } from 'node:net';

test('Electron E2E: security isolation, PAT login, local hidden-BrowserWindow simulation, upload wizard, and live badge', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-e2e-'));
  const userDataDir = path.join(tmpRoot, 'userdata');
  const projectCopy = path.join(tmpRoot, 'static-demo');
  fs.mkdirSync(projectCopy, { recursive: true });
  fs.cpSync(path.resolve(__dirname, '../fixtures/static-root'), projectCopy, { recursive: true });

  // Mock Pages site server
  const pagesServer = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/static-demo/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><link rel="stylesheet" href="./style.css"></head><body><h1>E2E Live</h1><script src="./app.js"></script></body></html>');
      return;
    }
    if (pathname === '/static-demo/style.css') {
      res.writeHead(200, { 'Content-Type': 'text/css' });
      res.end('body { color: #fff; }');
      return;
    }
    if (pathname === '/static-demo/app.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript' });
      res.end('console.log("e2e ok");');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => pagesServer.listen(0, '127.0.0.1', () => resolve()));
  const pagesPort = (pagesServer.address() as AddressInfo).port;
  const livePagesUrl = `http://127.0.0.1:${pagesPort}/static-demo/`;

  let repoCreated = false;
  let pagesEnabled = false;
  let homepageUpdated = false;
  let committedReadmeText: string | null = null;

  // Mock GitHub REST API server
  const apiServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';

    const sendJson = (status: number, body: unknown, extraHeaders?: Record<string, string>): void => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
      res.end(JSON.stringify(body));
    };

    if (method === 'GET' && url.pathname === '/user') {
      return sendJson(
        200,
        {
          login: 'e2e-user',
          id: 99,
          avatar_url: '',
          name: 'E2E Test',
          html_url: 'https://github.com/e2e-user',
          plan: { name: 'free' }
        },
        { 'x-oauth-scopes': 'repo, workflow' }
      );
    }

    if (method === 'GET' && url.pathname === '/user/orgs') {
      return sendJson(200, []);
    }

    if (method === 'GET' && url.pathname === '/repos/e2e-user/static-demo') {
      if (!repoCreated) return sendJson(404, { message: 'Not Found' });
      return sendJson(200, {
        id: 202,
        name: 'static-demo',
        full_name: 'e2e-user/static-demo',
        private: false,
        html_url: 'https://github.com/e2e-user/static-demo',
        clone_url: 'https://github.com/e2e-user/static-demo.git',
        default_branch: 'main',
        homepage: homepageUpdated ? livePagesUrl : null,
        description: null,
        owner: { login: 'e2e-user' }
      });
    }

    if (method === 'POST' && url.pathname === '/user/repos') {
      repoCreated = true;
      return sendJson(201, {
        id: 202,
        name: 'static-demo',
        full_name: 'e2e-user/static-demo',
        private: false,
        html_url: 'https://github.com/e2e-user/static-demo',
        clone_url: 'https://github.com/e2e-user/static-demo.git',
        default_branch: 'main',
        homepage: null,
        description: null,
        owner: { login: 'e2e-user' }
      });
    }

    if (method === 'GET' && url.pathname === '/repos/e2e-user/static-demo/pages') {
      if (!pagesEnabled) return sendJson(404, { message: 'Not Found' });
      return sendJson(200, { status: 'built', build_type: 'legacy', html_url: livePagesUrl });
    }

    if (method === 'POST' && url.pathname === '/repos/e2e-user/static-demo/pages') {
      pagesEnabled = true;
      return sendJson(201, { status: 'built', build_type: 'legacy', html_url: livePagesUrl });
    }

    if (method === 'PATCH' && url.pathname === '/repos/e2e-user/static-demo') {
      homepageUpdated = true;
      return sendJson(200, {
        id: 202,
        name: 'static-demo',
        full_name: 'e2e-user/static-demo',
        private: false,
        html_url: 'https://github.com/e2e-user/static-demo',
        clone_url: 'https://github.com/e2e-user/static-demo.git',
        default_branch: 'main',
        homepage: livePagesUrl,
        description: null,
        owner: { login: 'e2e-user' }
      });
    }

    if (method === 'GET' && url.pathname === '/repos/e2e-user/static-demo/contents/README.md') {
      const baseReadme = '# Static Demo\n\n---\n\n## ✨ Öne Çıkan Özellikler\n\n### Detaylar\n';
      return sendJson(200, {
        path: 'README.md',
        sha: 'readme-sha-1',
        encoding: 'base64',
        content: Buffer.from(baseReadme, 'utf8').toString('base64')
      });
    }

    if (method === 'PUT' && url.pathname === '/repos/e2e-user/static-demo/contents/README.md') {
      let bodyStr = '';
      req.on('data', (chunk: Buffer) => {
        bodyStr += chunk.toString('utf8');
      });
      req.on('end', () => {
        const parsed = JSON.parse(bodyStr) as { content: string };
        committedReadmeText = Buffer.from(parsed.content, 'base64').toString('utf8');
        sendJson(200, {
          commit: { sha: 'commit-readme-e2e' },
          content: { html_url: 'https://github.com/e2e-user/static-demo/blob/main/README.md' }
        });
      });
      return;
    }

    sendJson(404, { message: `Unhandled ${method} ${url.pathname}` });
  });

  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
  const apiPort = (apiServer.address() as AddressInfo).port;

  const launchEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') {
      launchEnv[k] = v;
    }
  }
  launchEnv.GH_UPLOADER_TEST_MODE = '1';
  launchEnv.GH_UPLOADER_MOCK_GIT_PUSH = '1';
  launchEnv.GH_UPLOADER_USER_DATA_DIR = userDataDir;
  launchEnv.GH_UPLOADER_MOCK_FOLDER = projectCopy;
  launchEnv.GH_API_BASE_URL = `http://127.0.0.1:${apiPort}`;

  const app = await electron.launch({
    args: [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      path.resolve(__dirname, '../../dist/main/index.js')
    ],
    env: launchEnv
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // 1. Verify renderer security isolation (nodeIntegration: false, sandbox: true, no token)
    const secCheck = await page.evaluate(() => ({
      hasRequire: typeof (window as unknown as Record<string, unknown>).require !== 'undefined',
      hasProcess: typeof (window as unknown as Record<string, unknown>).process !== 'undefined',
      hasElectronApi: typeof window.electronApi === 'object'
    }));
    expect(secCheck.hasRequire).toBe(false);
    expect(secCheck.hasProcess).toBe(false);
    expect(secCheck.hasElectronApi).toBe(true);

    // 2. Sign in via PAT tab
    await page.getByRole('button', { name: /Personal Access Token/i }).click();
    await page.getByTestId('pat-input').fill('ghp_e2eMockToken1234567890abcdefgh');
    await page.getByTestId('pat-submit-btn').click();
    await expect(page.getByTestId('logged-in-user')).toHaveText('e2e-user');

    // 3. Step 1: Select folder (mocked via GH_UPLOADER_MOCK_FOLDER)
    await page.getByTestId('select-folder-btn').click();
    await expect(page.getByTestId('detected-framework')).toContainText('Saf Statik Site');
    await page.getByTestId('wizard-step1-next').click();

    // 4. Step 2: Repo settings
    await expect(page.getByTestId('repo-name-input')).toHaveValue('static-demo');
    await page.getByTestId('wizard-step2-next').click();

    // 5. Step 3: Run local hidden-BrowserWindow simulation
    await page.getByTestId('run-simulation-btn').click();
    await expect(page.getByTestId('simulation-result')).toContainText('Yerel simülasyon başarılı');

    // 6. Step 4: Upload & Post-deploy verification
    await page.getByTestId('start-upload-btn').click();
    await expect(page.getByTestId('upload-success-panel')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('open-web-ui-btn')).toBeEnabled();
    expect(homepageUpdated).toBe(true);

    // 7. Click "Doğrula ve README'ye Ekle" on Step 4 -> commits clickable URL to README.md
    await page.getByTestId('step4-verify-readme-btn').click();
    await expect(page.getByTestId('step4-readme-committed')).toContainText(livePagesUrl, { timeout: 15000 });
    expect(committedReadmeText).toContain(`[${livePagesUrl}](${livePagesUrl})`);

    // 8. Verify Projects list shows "Yayında" badge, README commit notice, and enabled "Web Arayüzünü Aç"
    await page.getByTestId('tab-projects').click();
    await expect(page.getByTestId('pages-badge-static-demo')).toHaveText('Yayında');
    await expect(page.getByTestId('card-readme-committed-static-demo')).toContainText(livePagesUrl);
    await expect(page.getByTestId('card-open-web-static-demo')).toBeEnabled();
  } finally {
    await app.close();
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
    await new Promise<void>((resolve) => pagesServer.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
