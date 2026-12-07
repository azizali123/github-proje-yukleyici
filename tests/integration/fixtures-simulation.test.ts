import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { detectProject } from '../../src/main/project-detector/detector';
import { choosePagesStrategy, validateBranchPagesSource } from '../../src/main/pages-service/strategy';
import { simulateLocalPages } from '../../src/main/verifier/local-simulator';

const FIXTURES = path.resolve(__dirname, '../fixtures');

describe('Fixture projects & local simulation (Section 6 requirements)', () => {
  it('1. Vite without base: local simulation catches root-relative asset 404s under /<repo>/', async () => {
    const sim = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'vite-no-base', 'dist'),
      basePath: '/my-vite-repo/'
    });

    expect(sim.ok).toBe(false);
    expect(sim.rootStatus).toBe(200);
    expect(sim.brokenAssets.length).toBeGreaterThanOrEqual(2);
    expect(sim.brokenAssets.some((b) => b.reference === '/assets/style.css' && b.status === 404)).toBe(true);
    expect(sim.brokenAssets.some((b) => b.reference === '/assets/app.js' && b.status === 404)).toBe(true);
    expect(sim.brokenAssets[0]!.probableCause).toContain('Alt yol');
  });

  it('2. Vite + BrowserRouter without basename: detector and browser probe catch in-app 404', async () => {
    const det = detectProject(path.join(FIXTURES, 'vite-browser-router-no-basename'));
    expect(det.router.usesHistoryRouter).toBe(true);
    expect(det.router.hasBasenameConfig).toBe(false);

    const sim = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'vite-browser-router-no-basename', 'dist'),
      basePath: '/router-app/',
      browserCheckRunner: async (url) => {
        // Simulate executing router-sim.js on pathname !== '/'
        const pathname = new URL(url).pathname;
        return {
          failedRequests: [],
          consoleErrors: [],
          loadFailed: false,
          inApp404Detected: pathname !== '/'
        };
      }
    });

    expect(sim.ok).toBe(false);
    expect(sim.inApp404Detected).toBe(true);
    expect(sim.summary).toContain('404');
  });

  it('3. Next static export (_next folder, branch strategy): .nojekyll is scheduled', () => {
    const det = detectProject(path.join(FIXTURES, 'next-static-export'));
    const plan = choosePagesStrategy(det, {
      owner: 'alice',
      repo: 'next-site',
      preferredStrategy: 'branch'
    });
    expect(plan.needsNojekyll).toBe(true);
  });

  it('4. BrowserRouter SPA: produces SPA routing warning mentioning 404.html HTTP 404 caveat', () => {
    const det = detectProject(path.join(FIXTURES, 'spa-browser-router'));
    expect(det.warnings.some((w) => w.includes('404.html') && w.includes('HTTP durum kodu yine 404'))).toBe(true);
  });

  it('5. Output dir in .gitignore: branch strategy rejected and workflow recommended', () => {
    const det = detectProject(path.join(FIXTURES, 'dist-gitignored'));
    expect(det.outputDirIsGitignored).toBe(true);
    const plan = choosePagesStrategy(det, {
      owner: 'alice',
      repo: 'app',
      preferredStrategy: 'branch'
    });
    expect(plan.strategy).toBe('workflow');
  });

  it('6. Uppercase Index.html: produces case-sensitivity warning and fails strict simulation', async () => {
    const det = detectProject(path.join(FIXTURES, 'uppercase-index'));
    expect(det.caseIssues.some((c) => c.kind === 'index-html-case')).toBe(true);

    const sim = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'uppercase-index'),
      basePath: '/case-demo/'
    });
    expect(sim.ok).toBe(false);
    expect(sim.rootStatus).toBe(404);
  });

  it('7. Attempt to set /dist or /public as branch Pages source is explicitly blocked', () => {
    expect(() => validateBranchPagesSource('/dist')).toThrow();
    expect(() => validateBranchPagesSource('/public')).toThrow();
    expect(() => validateBranchPagesSource('/build')).toThrow();
  });

  it('8. CRA with public/index.html (%PUBLIC_URL%): /public is NOT treated as static site', () => {
    const det = detectProject(path.join(FIXTURES, 'cra-public-template'));
    expect(det.framework).toBe('cra');
    expect(det.requiresBuild).toBe(true);
    expect(det.outputDir).toBe('build');
    const plan = choosePagesStrategy(det, { owner: 'alice', repo: 'cra-app' });
    expect(plan.strategy).toBe('workflow');
    expect(plan.branchSourcePath).toBeUndefined();
  });

  it('9. Valid static-root fixture passes local simulation cleanly under /<repo>/', async () => {
    const sim = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'static-root'),
      basePath: '/my-static-site/'
    });
    expect(sim.ok).toBe(true);
    expect(sim.rootStatus).toBe(200);
    expect(sim.brokenAssets).toEqual([]);
    expect(sim.checkedAssetsCount).toBe(2); // style.css + app.js
  });

  it('10. Regression: ignores third-party CDN (Google Fonts HTTP 0) failures while still catching same-origin 404s', async () => {
    const simExternalOnly = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'static-root'),
      basePath: '/dino-run-game/',
      browserCheckRunner: async () => ({
        failedRequests: [
          {
            url: 'https://fonts.gstatic.com/s/plusjakartasans/v12/LDIoaomQNQcsA88c7O9yZ4KMCoOg4Ko20yw.woff2',
            status: 0
          },
          {
            url: 'https://fonts.gstatic.com/s/jetbrainsmono/v24/test.woff2',
            status: 0
          }
        ],
        consoleErrors: [],
        loadFailed: false,
        inApp404Detected: false
      })
    });
    expect(simExternalOnly.ok).toBe(true);
    expect(simExternalOnly.brokenAssets).toEqual([]);

    const simSameOrigin = await simulateLocalPages({
      staticDir: path.join(FIXTURES, 'static-root'),
      basePath: '/dino-run-game/',
      browserCheckRunner: async (simUrl) => ({
        failedRequests: [
          { url: `${new URL(simUrl).origin}/assets/missing-chunk.js`, status: 404 }
        ],
        consoleErrors: [],
        loadFailed: false,
        inApp404Detected: false
      })
    });
    expect(simSameOrigin.ok).toBe(false);
    expect(simSameOrigin.brokenAssets.length).toBe(1);
    expect(simSameOrigin.brokenAssets[0]!.reference).toBe('/assets/missing-chunk.js');
  });
});
