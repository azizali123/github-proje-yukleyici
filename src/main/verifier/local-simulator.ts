import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AddressInfo } from 'node:net';
import { extractCssAssetUrls, extractHtmlAssetUrls, isSameOriginUrl, resolveAssetUrl } from './asset-parser';

export interface BrokenAssetRecord {
  url: string;
  reference: string;
  status: number;
  probableCause: string;
}

export interface BrowserProbeResult {
  failedRequests: Array<{ url: string; status: number }>;
  consoleErrors: string[];
  loadFailed: boolean;
  loadErrorDescription?: string;
  inApp404Detected: boolean;
}

export type BrowserProbeRunner = (targetUrl: string) => Promise<BrowserProbeResult>;

export interface LocalSimulationResult {
  ok: boolean;
  simulatedUrl: string;
  basePath: string;
  rootStatus: number;
  checkedAssetsCount: number;
  brokenAssets: BrokenAssetRecord[];
  consoleErrors: string[];
  inApp404Detected: boolean;
  loadFailed: boolean;
  summary: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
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
  '.wasm': 'application/wasm'
};

function resolveExactCaseFile(rootDir: string, relPath: string): string | null {
  const segments = relPath.split('/').filter(Boolean);
  let current = rootDir;
  for (const seg of segments) {
    if (!fs.existsSync(current)) return null;
    const entries = fs.readdirSync(current);
    const exact = entries.find((e) => e === seg);
    if (!exact) return null; // Enforce GitHub Pages case sensitivity even on Windows!
    current = path.join(current, exact);
  }
  if (!fs.existsSync(current) || !fs.statSync(current).isFile()) return null;
  return current;
}

function classifyProbableCause(assetRef: string, basePath: string, status = 404): string {
  if (status === 0) {
    return 'Yerel varlık isteği ağ/yükleme hatası (HTTP 0) ile başarısız oldu.';
  }
  if (status === 404 && basePath !== '/' && assetRef.startsWith('/') && !assetRef.startsWith(basePath)) {
    return `Alt yol (base path) sorunu: "${assetRef}" kök-göreli yol kullanıyor, site "${basePath}" altında çalışacak. Framework base/homepage ayarını yapın.`;
  }
  return 'Dosya çıktı klasöründe bulunamadı veya büyük/küçük harf uyuşmazlığı var.';
}

export async function simulateLocalPages(options: {
  staticDir: string;
  basePath: string;
  browserCheckRunner?: BrowserProbeRunner;
}): Promise<LocalSimulationResult> {
  const normalizedBase = options.basePath.startsWith('/')
    ? options.basePath.endsWith('/')
      ? options.basePath
      : `${options.basePath}/`
    : `/${options.basePath}/`;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (normalizedBase !== '/' && !pathname.startsWith(normalizedBase)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found (outside GitHub Pages base path)');
      return;
    }

    const rel = pathname.slice(normalizedBase.length);
    const targetRel = !rel || rel.endsWith('/') ? `${rel}index.html` : rel;
    const exactFile = resolveExactCaseFile(options.staticDir, targetRel);

    if (!exactFile) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(exactFile).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
    fs.createReadStream(exactFile).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const simulatedUrl = `http://127.0.0.1:${addr.port}${normalizedBase}`;

  try {
    const rootRes = await fetch(simulatedUrl);
    const rootStatus = rootRes.status;
    const brokenAssets: BrokenAssetRecord[] = [];
    const checked = new Set<string>();

    if (rootStatus !== 200) {
      return {
        ok: false,
        simulatedUrl,
        basePath: normalizedBase,
        rootStatus,
        checkedAssetsCount: 0,
        brokenAssets: [
          {
            url: simulatedUrl,
            reference: 'index.html',
            status: rootStatus,
            probableCause: 'Yayın klasörünün kökünde küçük harfli "index.html" bulunamadı.'
          }
        ],
        consoleErrors: [],
        inApp404Detected: false,
        loadFailed: true,
        summary: `Yerel simülasyonda ana sayfa HTTP ${rootStatus} döndürdü (index.html eksik veya büyük harfli olabilir).`
      };
    }

    const html = await rootRes.text();
    const htmlRefs = extractHtmlAssetUrls(html);

    for (const ref of htmlRefs) {
      const resolved = resolveAssetUrl(ref, simulatedUrl);
      if (checked.has(resolved)) continue;
      checked.add(resolved);

      const assetRes = await fetch(resolved);
      if (assetRes.status !== 200) {
        brokenAssets.push({
          url: resolved,
          reference: ref,
          status: assetRes.status,
          probableCause: classifyProbableCause(ref, normalizedBase)
        });
        continue;
      }

      const ct = assetRes.headers.get('content-type') ?? '';
      if (ct.includes('text/css') || resolved.toLowerCase().endsWith('.css')) {
        const cssText = await assetRes.text();
        const cssRefs = extractCssAssetUrls(cssText);
        for (const cssRef of cssRefs) {
          const cssAssetUrl = resolveAssetUrl(cssRef, resolved);
          if (checked.has(cssAssetUrl)) continue;
          checked.add(cssAssetUrl);

          const cssAssetRes = await fetch(cssAssetUrl);
          if (cssAssetRes.status !== 200) {
            brokenAssets.push({
              url: cssAssetUrl,
              reference: cssRef,
              status: cssAssetRes.status,
              probableCause: classifyProbableCause(cssRef, normalizedBase)
            });
          }
        }
      }
    }

    let consoleErrors: string[] = [];
    let inApp404Detected = false;
    let loadFailed = false;

    if (options.browserCheckRunner) {
      const probe = await options.browserCheckRunner(simulatedUrl);
      consoleErrors = probe.consoleErrors;
      inApp404Detected = probe.inApp404Detected;
      loadFailed = probe.loadFailed;
      for (const reqFail of probe.failedRequests) {
        // Ignore third-party external CDN requests (e.g. Google Fonts) so they never produce false base-path 404s
        if (!isSameOriginUrl(reqFail.url, simulatedUrl)) {
          continue;
        }
        if (!brokenAssets.some((b) => b.url === reqFail.url)) {
          const pathname = new URL(reqFail.url).pathname;
          brokenAssets.push({
            url: reqFail.url,
            reference: pathname,
            status: reqFail.status,
            probableCause: classifyProbableCause(pathname, normalizedBase, reqFail.status)
          });
        }
      }
    }

    const ok = brokenAssets.length === 0 && !loadFailed && !inApp404Detected;
    let summary = 'Yerel simülasyon başarılı: ana sayfa ve tüm varlıklar 200 döndü.';
    if (inApp404Detected) {
      summary = `Yerel simülasyonda uygulama içi 404 ekranı tespit edildi (${normalizedBase} alt yolunda Router basename eksik olabilir).`;
    } else if (brokenAssets.length > 0) {
      summary = `Yerel simülasyonda ${brokenAssets.length} varlık 404/hata döndürdü. Yüklemeden önce alt yol (base path) ayarlarını düzeltin.`;
    } else if (loadFailed) {
      summary = 'Yerel simülasyon penceresi sayfayı yükleyemedi.';
    }

    return {
      ok,
      simulatedUrl,
      basePath: normalizedBase,
      rootStatus,
      checkedAssetsCount: checked.size,
      brokenAssets,
      consoleErrors,
      inApp404Detected,
      loadFailed,
      summary
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
