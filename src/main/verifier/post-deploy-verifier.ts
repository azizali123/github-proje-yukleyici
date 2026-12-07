import { extractCssAssetUrls, extractHtmlAssetUrls, isSameOriginUrl, resolveAssetUrl } from './asset-parser';
import { BrokenAssetRecord, BrowserProbeRunner } from './local-simulator';

export type PagesDeployStatusBadge =
  | 'live'
  | 'building'
  | 'live_broken'
  | 'unverified'
  | 'none';

export interface DeployPipelineState {
  ready: boolean;
  failed: boolean;
  detail: string;
}

export interface PostDeployVerificationResult {
  status: PagesDeployStatusBadge;
  htmlUrl: string;
  rootStatus: number | null;
  brokenAssets: BrokenAssetRecord[];
  consoleErrors: string[];
  warnings: string[];
  message: string;
  attempts: number;
}

const DEFAULT_BACKOFF_MS = [5000, 10000, 20000, 30000];
const DEFAULT_MAX_WAIT_MS = 10 * 60 * 1000; // ~10 minutes
const GITHUB_404_MARKER = "There isn't a GitHub Pages site here";

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Doğrulama kullanıcı tarafından iptal edildi.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('Doğrulama kullanıcı tarafından iptal edildi.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function appendCacheBuster(rawUrl: string, now: number): string {
  const parsed = new URL(rawUrl);
  parsed.searchParams.set('t', String(now));
  return parsed.toString();
}

export async function verifyLiveDeployment(options: {
  htmlUrl: string;
  getDeployPipelineState: () => Promise<DeployPipelineState>;
  browserCheckRunner?: BrowserProbeRunner;
  checkSpaDeepLink?: boolean;
  backoffMs?: number[];
  maxWaitMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  nowImpl?: () => number;
  onProgress?: (msg: string) => void;
}): Promise<PostDeployVerificationResult> {
  const fetchFn = options.fetchImpl ?? fetch;
  const sleepFn = options.sleepImpl ?? defaultSleep;
  const nowFn = options.nowImpl ?? Date.now;
  const backoff = options.backoffMs && options.backoffMs.length > 0 ? options.backoffMs : DEFAULT_BACKOFF_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const startTime = nowFn();
  const warnings: string[] = [];

  let attempts = 0;
  let lastRootStatus: number | null = null;
  let sawGitHub404Page = false;

  const maxIterations = 200; // Deterministic upper bound

  for (let i = 0; i < maxIterations; i++) {
    if (options.signal?.aborted) {
      throw new Error('Doğrulama kullanıcı tarafından iptal edildi.');
    }

    attempts++;
    const elapsed = nowFn() - startTime;
    if (elapsed > maxWaitMs) {
      break;
    }

    // Condition 1: Workflow + Deployment (or branch build) succeeded
    const pipeline = await options.getDeployPipelineState();
    if (pipeline.failed) {
      return {
        status: 'unverified',
        htmlUrl: options.htmlUrl,
        rootStatus: lastRootStatus,
        brokenAssets: [],
        consoleErrors: [],
        warnings,
        message: `GitHub Pages dağıtımı başarısız oldu: ${pipeline.detail}`,
        attempts
      };
    }

    if (!pipeline.ready) {
      options.onProgress?.(`GitHub Pages dağıtımı hazırlanıyor: ${pipeline.detail}`);
      const waitMs = backoff[Math.min(i, backoff.length - 1)]!;
      if (nowFn() - startTime + waitMs > maxWaitMs) break;
      await sleepFn(waitMs, options.signal);
      continue;
    }

    // Condition 2: Root htmlUrl returns HTTP 200 (with cache-buster ?t=<timestamp>)
    const bustedUrl = appendCacheBuster(options.htmlUrl, nowFn());
    let rootRes: Response | null = null;
    try {
      rootRes = await fetchFn(bustedUrl, { signal: options.signal });
      lastRootStatus = rootRes.status;
    } catch {
      lastRootStatus = 0;
    }

    if (!rootRes || rootRes.status !== 200) {
      if (rootRes && rootRes.status === 404) {
        const body404 = await rootRes.text().catch(() => '');
        if (body404.includes(GITHUB_404_MARKER)) {
          sawGitHub404Page = true;
        }
      }
      options.onProgress?.(
        `Yayın yayılımı bekleniyor (HTTP ${lastRootStatus ?? 'ağ hatası'}, deneme ${attempts})...`
      );
      const waitMs = backoff[Math.min(i, backoff.length - 1)]!;
      if (nowFn() - startTime + waitMs > maxWaitMs) break;
      await sleepFn(waitMs, options.signal);
      continue;
    }

    // Condition 3: All HTML + CSS local assets return 200 AND hidden BrowserWindow has zero 404s
    const html = await rootRes.text();
    const brokenAssets: BrokenAssetRecord[] = [];
    const checked = new Set<string>();
    const htmlRefs = extractHtmlAssetUrls(html);

    for (const ref of htmlRefs) {
      const resolved = resolveAssetUrl(ref, options.htmlUrl);
      if (checked.has(resolved)) continue;
      checked.add(resolved);

      const assetRes = await fetchFn(appendCacheBuster(resolved, nowFn()), {
        signal: options.signal
      });
      if (assetRes.status !== 200) {
        brokenAssets.push({
          url: resolved,
          reference: ref,
          status: assetRes.status,
          probableCause: ref.startsWith('/')
            ? 'Alt yol (base path) sorunu: kök-göreli varlık yolu 404 döndürdü.'
            : 'Varlık yayın dizininde bulunamadı veya büyük/küçük harf uyuşmazlığı var.'
        });
        continue;
      }

      const ct = assetRes.headers.get('content-type') ?? '';
      if (ct.includes('text/css') || resolved.toLowerCase().endsWith('.css')) {
        const cssText = await assetRes.text();
        for (const cssRef of extractCssAssetUrls(cssText)) {
          const cssAssetUrl = resolveAssetUrl(cssRef, resolved);
          if (checked.has(cssAssetUrl)) continue;
          checked.add(cssAssetUrl);

          const cssAssetRes = await fetchFn(appendCacheBuster(cssAssetUrl, nowFn()), {
            signal: options.signal
          });
          if (cssAssetRes.status !== 200) {
            brokenAssets.push({
              url: cssAssetUrl,
              reference: cssRef,
              status: cssAssetRes.status,
              probableCause: 'CSS url() referansı 404 döndürdü (alt yol veya dosya adı uyumsuzluğu).'
            });
          }
        }
      }
    }

    let consoleErrors: string[] = [];
    let inApp404 = false;

    if (options.browserCheckRunner) {
      const probe = await options.browserCheckRunner(bustedUrl);
      consoleErrors = probe.consoleErrors;
      inApp404 = probe.inApp404Detected;
      for (const fail of probe.failedRequests) {
        // Only same-origin (local site) failures should mark the deployment as broken;
        // third-party CDN requests (e.g. fonts.gstatic.com HTTP 0) must not cause false live_broken.
        if (!isSameOriginUrl(fail.url, options.htmlUrl)) {
          continue;
        }
        if (!brokenAssets.some((b) => b.url === fail.url)) {
          brokenAssets.push({
            url: fail.url,
            reference: fail.url,
            status: fail.status,
            probableCause:
              fail.status === 0
                ? 'Yerel çalışma zamanı isteği ağ/yükleme hatası (HTTP 0) ile başarısız oldu.'
                : 'Çalışma zamanı (JavaScript chunk / varlık) isteği 404 döndürdü.'
          });
        }
      }
    }

    // Optional SPA deep-link probe (Section 4.5 & 4.9)
    if (options.checkSpaDeepLink) {
      try {
        const deepUrl = new URL('__spa-deep-link-check__', options.htmlUrl.endsWith('/') ? options.htmlUrl : `${options.htmlUrl}/`);
        const deepRes = await fetchFn(appendCacheBuster(deepUrl.toString(), nowFn()), {
          signal: options.signal
        });
        if (deepRes.status === 404) {
          warnings.push(
            'Derin bağlantı (SPA rotası) yenilemede HTTP 404 döndürüyor. HashRouter kullanabilir veya 404.html kopyası ekleyebilirsiniz (404.html sayfayı açsa da HTTP kodu yine 404 döner).'
          );
        }
      } catch {
        // Ignore network error on optional probe
      }
    }

    if (brokenAssets.length > 0 || inApp404) {
      return {
        status: 'live_broken',
        htmlUrl: options.htmlUrl,
        rootStatus: 200,
        brokenAssets,
        consoleErrors,
        warnings,
        message: inApp404
          ? 'Ana sayfa açıldı ancak uygulama içi 404 ekranı tespit edildi (Router basename ayarı eksik olabilir).'
          : `Ana sayfa 200 döndü ancak ${brokenAssets.length} varlık 404 verdi (alt yol / base path veya dosya adı sorunu).`,
        attempts
      };
    }

    return {
      status: 'live',
      htmlUrl: options.htmlUrl,
      rootStatus: 200,
      brokenAssets: [],
      consoleErrors,
      warnings,
      message: 'Web arayüzü yayında ve tüm varlıklar 200 OK olarak doğrulandı.',
      attempts
    };
  }

  return {
    status: 'unverified',
    htmlUrl: options.htmlUrl,
    rootStatus: lastRootStatus,
    brokenAssets: [],
    consoleErrors: [],
    warnings,
    message: sawGitHub404Page
      ? 'GitHub Pages henüz yayına alınmadı veya site bulunamadı (zaman aşımı). Repo ayarlarından Pages ve Actions loglarını kontrol edin.'
      : 'Yayın doğrulaması zaman aşımına uğradı; web adresi henüz 200 OK olarak doğrulanamadı.',
    attempts
  };
}
