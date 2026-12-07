import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { app, BrowserWindow, safeStorage, session } from 'electron';
import { AuthService } from './auth/auth-service';
import { TokenStore } from './auth/token-store';
import { resolveSafeApiBaseUrl } from './github-api/client';
import { GitRunner } from './git-service/git-runner';
import { registerIpcHandlers } from './ipc/handlers';
import { logger } from './security/logger';
import { ProjectsStore } from './store/projects-store';
import { isSameOriginUrl } from './verifier/asset-parser';
import { BrowserProbeResult, BrowserProbeRunner } from './verifier/local-simulator';

function loadEnvFiles(extraDir?: string): void {
  const candidates = [
    path.join(process.cwd(), '.env'),
    path.join(path.dirname(process.execPath), '.env'),
    ...(extraDir ? [path.join(extraDir, '.env')] : [])
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
}

loadEnvFiles();

const isTestMode = process.env.GH_UPLOADER_TEST_MODE === '1' && !app.isPackaged;
if (isTestMode && process.env.GH_UPLOADER_USER_DATA_DIR) {
  app.setPath('userData', process.env.GH_UPLOADER_USER_DATA_DIR);
}

let mainWindow: BrowserWindow | null = null;

/**
 * Hidden Electron BrowserWindow probe for Section 4.8 (local simulation) & 4.9 (post-deploy).
 * Captures runtime 404 requests via session.webRequest, console errors, did-fail-load,
 * and SPA in-app 404 indicators. Always destroys the hidden window in finally.
 */
function createElectronBrowserProbe(): BrowserProbeRunner {
  return async (targetUrl: string): Promise<BrowserProbeResult> => {
    const partition = `sim-probe-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const probeSession = session.fromPartition(partition, { cache: false });

    const failedRequests: Array<{ url: string; status: number }> = [];
    const consoleErrors: string[] = [];
    let loadFailed = false;
    let loadErrorDescription: string | undefined;
    let closing = false;

    const IGNORED_NET_ERRORS = new Set([
      'net::ERR_ABORTED',
      'net::ERR_CACHE_MISS',
      'net::ERR_BLOCKED_BY_CLIENT'
    ]);

    probeSession.webRequest.onCompleted((details) => {
      if (closing) return;
      if (details.statusCode >= 400 && isSameOriginUrl(details.url, targetUrl)) {
        failedRequests.push({ url: details.url, status: details.statusCode });
      }
    });

    probeSession.webRequest.onErrorOccurred((details) => {
      if (closing) return;
      if (IGNORED_NET_ERRORS.has(details.error)) return;
      if (isSameOriginUrl(details.url, targetUrl)) {
        failedRequests.push({ url: details.url, status: 0 });
      }
    });

    const probeWin = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    });

    probeWin.webContents.on('console-message', (_ev, level, message) => {
      if (level >= 3) {
        consoleErrors.push(message);
      }
    });

    probeWin.webContents.on('did-fail-load', (_ev, errorCode, errorDescription, _validatedURL, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) {
        loadFailed = true;
        loadErrorDescription = errorDescription;
      }
    });

    try {
      await Promise.race([
        probeWin.loadURL(targetUrl),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Gizli pencere yükleme zaman aşımı')), 15000)
        )
      ]);
      // Allow dynamic chunks/scripts to settle briefly
      await new Promise((r) => setTimeout(r, 400));

      let inApp404Detected = false;
      try {
        inApp404Detected = Boolean(
          await probeWin.webContents.executeJavaScript(`
            (() => {
              const notFoundAttr = document.querySelector('[data-not-found="true"]');
              if (notFoundAttr) return true;
              const text = (document.body?.innerText || '').trim();
              if (text.length > 0 && text.length < 300 && /(404|sayfa bulunamad[ıi]|page not found)/i.test(text)) {
                return true;
              }
              return false;
            })()
          `)
        );
      } catch {
        // Ignore evaluation error
      }

      closing = true;
      return {
        failedRequests,
        consoleErrors,
        loadFailed,
        loadErrorDescription,
        inApp404Detected
      };
    } catch (err) {
      closing = true;
      return {
        failedRequests,
        consoleErrors,
        loadFailed: true,
        loadErrorDescription: err instanceof Error ? err.message : String(err),
        inApp404Detected: false
      };
    } finally {
      closing = true;
      if (!probeWin.isDestroyed()) {
        probeWin.destroy();
      }
      await probeSession.clearStorageData().catch(() => {});
    }
  };
}

function setupStrictCsp(isDevServer: boolean): void {
  const csp = isDevServer
    ? "default-src 'self' http://localhost:5173; script-src 'self' 'unsafe-inline' http://localhost:5173; style-src 'self' 'unsafe-inline' http://localhost:5173; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self' http://localhost:5173 ws://localhost:5173; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none';"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'none'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none';";

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp]
      }
    });
  });
}

async function createMainWindow(): Promise<void> {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  setupStrictCsp(Boolean(devUrl));

  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 940,
    minHeight: 680,
    title: 'GitHub Proje Yükleyici & Pages Otomasyonu',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    }
  });

  // Block all window.open() attempts
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Block unexpected navigations inside main window
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedPrefix = devUrl || 'file://';
    if (!targetUrl.startsWith(allowedPrefix)) {
      event.preventDefault();
    }
  });

  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(__dirname, '../renderer/index.html');
    await mainWindow.loadFile(indexHtml);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  const userDataDir = app.getPath('userData');
  loadEnvFiles(userDataDir);
  const tokenStore = new TokenStore(path.join(userDataDir, 'auth.enc'), safeStorage);
  const projectsStore = new ProjectsStore(path.join(userDataDir, 'projects.json'));

  const clientId = process.env.GITHUB_CLIENT_ID ?? '';
  const apiBaseUrl = resolveSafeApiBaseUrl(process.env.GH_API_BASE_URL, isTestMode);
  const oauthBaseUrl = resolveSafeApiBaseUrl(process.env.GH_OAUTH_BASE_URL, isTestMode);

  const authService = new AuthService(tokenStore, {
    clientId,
    apiBaseUrl,
    oauthBaseUrl: isTestMode && process.env.GH_OAUTH_BASE_URL ? oauthBaseUrl : 'https://github.com'
  });

  await authService.restoreSession();

  const gitRunner = new GitRunner('auto');
  if (isTestMode && process.env.GH_UPLOADER_MOCK_GIT_PUSH === '1') {
    gitRunner.push = async () => ({
      ok: true,
      conflict: false,
      engine: 'system',
      message: 'Test modu mock git push başarılı.'
    });
  }

  registerIpcHandlers({
    getMainWindow: () => mainWindow,
    authService,
    projectsStore,
    gitRunner,
    browserCheckRunner: createElectronBrowserProbe(),
    clientId,
    isTestMode
  });

  await createMainWindow();
  logger.info('Uygulama hazır.');
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
