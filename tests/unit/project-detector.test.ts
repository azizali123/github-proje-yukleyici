import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectProject } from '../../src/main/project-detector/detector';

const FIXTURES = path.resolve(__dirname, '../fixtures');

describe('detectProject (12+ project structures)', () => {
  it('detects pure static root site', () => {
    const res = detectProject(path.join(FIXTURES, 'static-root'));
    expect(res.hasWebUi).toBe(true);
    expect(res.framework).toBe('static-root');
    expect(res.requiresBuild).toBe(false);
    expect(res.outputDir).toBe('.');
  });

  it('detects pure static /docs site', () => {
    const res = detectProject(path.join(FIXTURES, 'static-docs'));
    expect(res.hasWebUi).toBe(true);
    expect(res.framework).toBe('static-docs');
    expect(res.outputDir).toBe('docs');
  });

  it('detects Vite without base config', () => {
    const res = detectProject(path.join(FIXTURES, 'vite-no-base'));
    expect(res.hasWebUi).toBe(true);
    expect(res.framework).toBe('vite');
    expect(res.requiresBuild).toBe(true);
    expect(res.hasBasePathConfigured).toBe(false);
    expect(res.outputDir).toBe('dist');
  });

  it('detects CRA and NEVER treats public/index.html (%PUBLIC_URL%) as static site', () => {
    const res = detectProject(path.join(FIXTURES, 'cra-public-template'));
    expect(res.hasWebUi).toBe(true);
    expect(res.framework).toBe('cra');
    expect(res.requiresBuild).toBe(true);
    expect(res.outputDir).toBe('build');
    expect(res.outputDir).not.toBe('public');
  });

  it('detects Next.js static export', () => {
    const res = detectProject(path.join(FIXTURES, 'next-static-export'));
    expect(res.hasWebUi).toBe(true);
    expect(res.framework).toBe('next-static');
    expect(res.outputDir).toBe('out');
  });

  it('detects Astro, SvelteKit, Vue CLI, Angular, Docusaurus, and VitePress', () => {
    expect(detectProject(path.join(FIXTURES, 'astro-site')).framework).toBe('astro');
    expect(detectProject(path.join(FIXTURES, 'sveltekit-static')).framework).toBe('sveltekit');
    expect(detectProject(path.join(FIXTURES, 'vue-cli-app')).framework).toBe('vue-cli');
    expect(detectProject(path.join(FIXTURES, 'angular-app')).framework).toBe('angular');
    expect(detectProject(path.join(FIXTURES, 'docusaurus-site')).framework).toBe('docusaurus');
    expect(detectProject(path.join(FIXTURES, 'vitepress-site')).framework).toBe('vitepress');
  });

  it('returns hasWebUi=false for non-web CLI projects', () => {
    const res = detectProject(path.join(FIXTURES, 'non-web-cli'));
    expect(res.hasWebUi).toBe(false);
    expect(res.framework).toBe('non-web');
    expect(res.summary.toLowerCase()).toContain('web arayüzü bulunamadı');
  });

  it('detects BrowserRouter missing basename and SPA warnings', () => {
    const noBase = detectProject(path.join(FIXTURES, 'vite-browser-router-no-basename'));
    expect(noBase.router.usesHistoryRouter).toBe(true);
    expect(noBase.router.hasBasenameConfig).toBe(false);
    expect(noBase.warnings.some((w) => w.includes('basename'))).toBe(true);

    const withBase = detectProject(path.join(FIXTURES, 'spa-browser-router'));
    expect(withBase.router.usesHistoryRouter).toBe(true);
    expect(withBase.router.hasBasenameConfig).toBe(true);
    expect(withBase.warnings.some((w) => w.includes('404.html'))).toBe(true);
  });

  it('detects outputDir in .gitignore', () => {
    const res = detectProject(path.join(FIXTURES, 'dist-gitignored'));
    expect(res.outputDirIsGitignored).toBe(true);
  });

  it('detects uppercase Index.html and mismatched asset casing on Windows', () => {
    const res = detectProject(path.join(FIXTURES, 'uppercase-index'));
    expect(res.caseIssues.some((c) => c.kind === 'index-html-case')).toBe(true);
    expect(res.caseIssues.some((c) => c.kind === 'asset-case-mismatch')).toBe(true);
  });

  it('detects lockfile package manager, .nvmrc node version, .env build vars, and Git LFS assets', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-detect-extra-'));
    try {
      fs.writeFileSync(
        path.join(tmp, 'package.json'),
        JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '^6.0.0' } })
      );
      fs.writeFileSync(path.join(tmp, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
      fs.writeFileSync(path.join(tmp, '.nvmrc'), 'v22.14.0\n');
      fs.writeFileSync(path.join(tmp, '.env'), 'VITE_API_URL=https://api.example.com\nSECRET=topsecret\n');
      fs.writeFileSync(path.join(tmp, '.gitattributes'), '*.png filter=lfs diff=lfs merge=lfs -text\n');

      const res = detectProject(tmp);
      expect(res.packageManager).toBe('pnpm');
      expect(res.hasLockfile).toBe(true);
      expect(res.nodeVersion).toBe('22');
      expect(res.envBuildVarNames).toEqual(['VITE_API_URL']);
      expect(res.hasWebLfsAssets).toBe(true);
      expect(res.warnings.some((w) => w.includes('VITE_API_URL'))).toBe(true);
      expect(res.warnings.some((w) => w.includes('LFS'))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
