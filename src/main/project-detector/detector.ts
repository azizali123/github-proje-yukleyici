import fs from 'node:fs';
import path from 'node:path';
import { buildGitIgnoreMatcher } from '../git-service/secret-scanner';
import { CaseIssue, checkCaseSensitivityIssues, findExactDirEntry } from './case-checker';
import { detectSpaRouter, RouterDetectionResult } from './router-checker';

export type ProjectFramework =
  | 'static-root'
  | 'static-docs'
  | 'vite'
  | 'cra'
  | 'next-static'
  | 'next-ssr'
  | 'astro'
  | 'sveltekit'
  | 'vue-cli'
  | 'angular'
  | 'docusaurus'
  | 'vitepress'
  | 'prebuilt-static'
  | 'non-web';

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

export interface ProjectDetectionResult {
  hasWebUi: boolean;
  framework: ProjectFramework;
  displayName: string;
  summary: string;
  requiresBuild: boolean;
  buildScript: string | null;
  outputDir: string | null; // relative to project root, e.g. 'dist', 'build', 'out', '.', 'docs'
  outputDirExists: boolean;
  outputDirIsGitignored: boolean;
  packageManager: PackageManager;
  hasLockfile: boolean;
  nodeVersion: string;
  hasBasePathConfigured: boolean;
  configFilePath: string | null;
  router: RouterDetectionResult;
  caseIssues: CaseIssue[];
  envBuildVarNames: string[];
  hasWebLfsAssets: boolean;
  lfsPatterns: string[];
  warnings: string[];
}

interface PackageJsonShape {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  homepage?: string;
  engines?: { node?: string };
}

function readPackageJson(projectDir: string): PackageJsonShape | null {
  const pkgPath = path.join(projectDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as PackageJsonShape;
  } catch {
    return null;
  }
}

function detectPackageManager(projectDir: string): { pm: PackageManager; hasLockfile: boolean } {
  if (fs.existsSync(path.join(projectDir, 'pnpm-lock.yaml'))) {
    return { pm: 'pnpm', hasLockfile: true };
  }
  if (fs.existsSync(path.join(projectDir, 'yarn.lock'))) {
    return { pm: 'yarn', hasLockfile: true };
  }
  if (
    fs.existsSync(path.join(projectDir, 'bun.lockb')) ||
    fs.existsSync(path.join(projectDir, 'bun.lock'))
  ) {
    return { pm: 'bun', hasLockfile: true };
  }
  if (fs.existsSync(path.join(projectDir, 'package-lock.json'))) {
    return { pm: 'npm', hasLockfile: true };
  }
  return { pm: 'npm', hasLockfile: false };
}

function detectNodeVersion(projectDir: string, pkg: PackageJsonShape | null): string {
  for (const file of ['.nvmrc', '.node-version']) {
    const full = path.join(projectDir, file);
    if (fs.existsSync(full)) {
      const raw = fs.readFileSync(full, 'utf8').trim().replace(/^v/i, '');
      const match = /^(\d+)/.exec(raw);
      if (match) return match[1]!;
    }
  }
  if (pkg?.engines?.node) {
    const match = /(\d{2})/.exec(pkg.engines.node);
    if (match) return match[1]!;
  }
  return '20';
}

function findFirstExisting(projectDir: string, candidates: string[]): string | null {
  for (const rel of candidates) {
    if (fs.existsSync(path.join(projectDir, rel))) {
      return rel;
    }
  }
  return null;
}

function readTextSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function detectEnvBuildVarNames(projectDir: string): string[] {
  const varNames = new Set<string>();
  const prefixes = ['VITE_', 'REACT_APP_', 'NEXT_PUBLIC_', 'PUBLIC_', 'VUE_APP_', 'NUXT_PUBLIC_'];
  for (const envFile of ['.env', '.env.local', '.env.production']) {
    const full = path.join(projectDir, envFile);
    if (!fs.existsSync(full)) continue;
    const text = readTextSafe(full);
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
      if (match && prefixes.some((p) => match[1]!.startsWith(p))) {
        varNames.add(match[1]!);
      }
    }
  }
  return Array.from(varNames);
}

function detectWebLfsAssets(projectDir: string): { hasWebLfsAssets: boolean; lfsPatterns: string[] } {
  const attrPath = path.join(projectDir, '.gitattributes');
  if (!fs.existsSync(attrPath)) {
    return { hasWebLfsAssets: false, lfsPatterns: [] };
  }
  const webExtHint = /\.(png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|woff2?|ttf|otf|wasm|glb|gltf|pdf|mp3|ogg)\b/i;
  const lfsPatterns: string[] = [];
  for (const line of readTextSafe(attrPath).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.includes('filter=lfs')) {
      const pattern = trimmed.split(/\s+/)[0] ?? '';
      if (pattern && (webExtHint.test(pattern) || pattern.includes('assets') || pattern.includes('public'))) {
        lfsPatterns.push(pattern);
      }
    }
  }
  return { hasWebLfsAssets: lfsPatterns.length > 0, lfsPatterns };
}

export function detectProject(projectDir: string): ProjectDetectionResult {
  const pkg = readPackageJson(projectDir);
  const { pm: packageManager, hasLockfile } = detectPackageManager(projectDir);
  const nodeVersion = detectNodeVersion(projectDir, pkg);
  const deps: Record<string, string> = {
    ...(pkg?.dependencies ?? {}),
    ...(pkg?.devDependencies ?? {})
  };
  const buildScript = pkg?.scripts?.build ?? pkg?.scripts?.['docs:build'] ?? null;
  const router = detectSpaRouter(projectDir);
  const envBuildVarNames = detectEnvBuildVarNames(projectDir);
  const { hasWebLfsAssets, lfsPatterns } = detectWebLfsAssets(projectDir);
  const ig = buildGitIgnoreMatcher(projectDir);
  const warnings: string[] = [...router.warnings];

  if (envBuildVarNames.length > 0) {
    warnings.push(
      `Yerel .env dosyalarında build zamanı ortam değişkenleri bulundu (${envBuildVarNames.join(', ')}). Bu değerler repoya yazılmamalı; GitHub Actions kullanılacaksa repo Settings > Secrets and variables > Actions bölümüne eklenmelidir.`
    );
  }
  if (hasWebLfsAssets) {
    warnings.push(
      `Git LFS izlemesi altında web varlıkları tespit edildi (${lfsPatterns.join(', ')}). Branch tabanlı GitHub Pages LFS dosyaları yerine işaretçi (pointer) metni sunabilir; workflow stratejisinde actions/checkout adımında "lfs: true" kullanılmalıdır.`
    );
  }

  let framework: ProjectFramework = 'non-web';
  let displayName = 'Web Arayüzü Bulunamadı';
  let summary = 'Web arayüzü bulunamadı (CLI, kütüphane, backend veya sistem projesi). GitHub Pages adımı atlanacak.';
  let hasWebUi = false;
  let requiresBuild = false;
  let outputDir: string | null = null;
  let hasBasePathConfigured = false;
  let configFilePath: string | null = null;

  // 1. Framework-specific detection (priority over raw static checks)
  if ('vitepress' in deps || fs.existsSync(path.join(projectDir, '.vitepress'))) {
    framework = 'vitepress';
    displayName = 'VitePress';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = '.vitepress/dist';
    configFilePath = findFirstExisting(projectDir, ['.vitepress/config.ts', '.vitepress/config.mts', '.vitepress/config.js', 'docs/.vitepress/config.ts']);
    hasBasePathConfigured = configFilePath ? /\bbase\s*:/.test(readTextSafe(path.join(projectDir, configFilePath))) : false;
    summary = 'VitePress dokümantasyon sitesi tespit edildi.';
  } else if ('@docusaurus/core' in deps) {
    framework = 'docusaurus';
    displayName = 'Docusaurus';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'build';
    configFilePath = findFirstExisting(projectDir, ['docusaurus.config.ts', 'docusaurus.config.js', 'docusaurus.config.mjs']);
    hasBasePathConfigured = configFilePath ? /\bbaseUrl\s*:/.test(readTextSafe(path.join(projectDir, configFilePath))) : false;
    summary = 'Docusaurus sitesi tespit edildi.';
  } else if ('next' in deps) {
    configFilePath = findFirstExisting(projectDir, ['next.config.ts', 'next.config.mjs', 'next.config.js']);
    const cfg = configFilePath ? readTextSafe(path.join(projectDir, configFilePath)) : '';
    const isStaticExport = /output\s*:\s*['"]export['"]/.test(cfg);
    hasBasePathConfigured = /\bbasePath\s*:/.test(cfg);
    if (isStaticExport) {
      framework = 'next-static';
      displayName = 'Next.js (Statik Export)';
      hasWebUi = true;
      requiresBuild = true;
      outputDir = 'out';
      summary = 'Next.js static export projesi tespit edildi.';
      if (!/unoptimized\s*:\s*true/.test(cfg)) {
        warnings.push('Next.js static export için next.config içinde "images: { unoptimized: true }" ayarı önerilir.');
      }
    } else {
      framework = 'next-ssr';
      displayName = 'Next.js (SSR / Dinamik)';
      hasWebUi = true;
      requiresBuild = true;
      outputDir = 'out';
      summary = 'Next.js projesi tespit edildi ancak next.config içinde output: "export" bulunamadı.';
      warnings.push(
        'GitHub Pages yalnızca statik dosyaları sunar. Next.js projesini yayınlamak için next.config içinde output: "export", basePath, assetPrefix ve images: { unoptimized: true } ayarlanmalıdır.'
      );
    }
  } else if ('astro' in deps) {
    framework = 'astro';
    displayName = 'Astro';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'dist';
    configFilePath = findFirstExisting(projectDir, ['astro.config.mjs', 'astro.config.ts', 'astro.config.js']);
    const cfg = configFilePath ? readTextSafe(path.join(projectDir, configFilePath)) : '';
    hasBasePathConfigured = /\bbase\s*:/.test(cfg);
    summary = 'Astro projesi tespit edildi.';
  } else if ('@sveltejs/kit' in deps) {
    framework = 'sveltekit';
    displayName = 'SvelteKit';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'build';
    configFilePath = findFirstExisting(projectDir, ['svelte.config.js', 'svelte.config.ts']);
    const cfg = configFilePath ? readTextSafe(path.join(projectDir, configFilePath)) : '';
    hasBasePathConfigured = /paths\s*:\s*\{[\s\S]*?\bbase\s*:/.test(cfg);
    if (!('@sveltejs/adapter-static' in deps)) {
      warnings.push('SvelteKit projesi için GitHub Pages yayınında @sveltejs/adapter-static gereklidir.');
    }
    summary = 'SvelteKit projesi tespit edildi.';
  } else if ('@angular/core' in deps || fs.existsSync(path.join(projectDir, 'angular.json'))) {
    framework = 'angular';
    displayName = 'Angular';
    hasWebUi = true;
    requiresBuild = true;
    configFilePath = findFirstExisting(projectDir, ['angular.json']);
    outputDir = 'dist';
    if (configFilePath) {
      try {
        const ang = JSON.parse(readTextSafe(path.join(projectDir, configFilePath))) as {
          projects?: Record<string, { architect?: { build?: { options?: { outputPath?: string | { base?: string } } } } }>;
        };
        const firstProj = Object.values(ang.projects ?? {})[0];
        const outOpt = firstProj?.architect?.build?.options?.outputPath;
        if (typeof outOpt === 'string') outputDir = outOpt;
        else if (outOpt?.base) outputDir = `${outOpt.base}/browser`;
      } catch {
        // default dist
      }
    }
    summary = 'Angular projesi tespit edildi.';
  } else if ('@vue/cli-service' in deps) {
    framework = 'vue-cli';
    displayName = 'Vue CLI';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'dist';
    configFilePath = findFirstExisting(projectDir, ['vue.config.js', 'vue.config.ts', 'vue.config.cjs']);
    const cfg = configFilePath ? readTextSafe(path.join(projectDir, configFilePath)) : '';
    hasBasePathConfigured = /\bpublicPath\s*:/.test(cfg);
    summary = 'Vue CLI projesi tespit edildi.';
  } else if ('react-scripts' in deps) {
    // CRITICAL: CRA public/index.html is a template containing %PUBLIC_URL%, NEVER a static site!
    framework = 'cra';
    displayName = 'Create React App';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'build';
    configFilePath = 'package.json';
    hasBasePathConfigured = Boolean(pkg?.homepage);
    summary = 'Create React App projesi tespit edildi (public/ klasörü şablondur, doğrudan yayınlanmaz).';
  } else if ('vite' in deps || findFirstExisting(projectDir, ['vite.config.ts', 'vite.config.js', 'vite.config.mjs'])) {
    framework = 'vite';
    displayName = 'Vite';
    hasWebUi = true;
    requiresBuild = true;
    outputDir = 'dist';
    configFilePath = findFirstExisting(projectDir, ['vite.config.ts', 'vite.config.js', 'vite.config.mjs']);
    const cfg = configFilePath ? readTextSafe(path.join(projectDir, configFilePath)) : '';
    hasBasePathConfigured = /\bbase\s*:/.test(cfg);
    summary = 'Vite web projesi tespit edildi.';
  } else if (!buildScript) {
    // No build script -> inspect pure static sites (root, /docs) or prebuilt /dist, /build
    const rootIndex = findExactDirEntry(projectDir, 'index.html');
    const docsIndex = findExactDirEntry(path.join(projectDir, 'docs'), 'index.html');
    const distIndex = findExactDirEntry(path.join(projectDir, 'dist'), 'index.html');
    const buildIndex = findExactDirEntry(path.join(projectDir, 'build'), 'index.html');

    if (rootIndex.actualName) {
      framework = 'static-root';
      displayName = 'Saf Statik Site (Kök Dizin)';
      hasWebUi = true;
      requiresBuild = false;
      outputDir = '.';
      summary = 'Kök dizinde statik HTML sitesi tespit edildi.';
    } else if (docsIndex.actualName) {
      framework = 'static-docs';
      displayName = 'Saf Statik Site (/docs)';
      hasWebUi = true;
      requiresBuild = false;
      outputDir = 'docs';
      summary = '/docs klasöründe statik HTML sitesi tespit edildi.';
    } else if (distIndex.actualName || buildIndex.actualName) {
      framework = 'prebuilt-static';
      displayName = 'Önceden Derlenmiş Statik Çıktı';
      hasWebUi = true;
      requiresBuild = false;
      outputDir = distIndex.actualName ? 'dist' : 'build';
      summary = `/${outputDir} klasöründe hazır statik çıktı tespit edildi.`;
    }
  } else {
    // Has a build script, e.g., TypeScript CLI or backend library without frontend framework.
    // Check if there is a non-public root index.html + frontend hint, otherwise non-web!
    const rootIndex = findExactDirEntry(projectDir, 'index.html');
    if (rootIndex.actualName && !('express' in deps) && !('fastify' in deps)) {
      framework = 'vite';
      displayName = 'Build Tabanlı Web Projesi';
      hasWebUi = true;
      requiresBuild = true;
      outputDir = 'dist';
      summary = 'package.json build script\'i ve kök index.html ile web projesi tespit edildi.';
    }
  }

  // Output directory checks
  const outputFullPath =
    outputDir === null
      ? null
      : outputDir === '.'
        ? projectDir
        : path.join(projectDir, outputDir);
  const outputDirExists = outputFullPath ? fs.existsSync(outputFullPath) : false;
  const outputDirIsGitignored =
    outputDir !== null && outputDir !== '.' ? ig.ignores(`${outputDir.replace(/\/+$/, '')}/`) : false;

  // Case sensitivity audit on publishable directory (root, docs, or existing output dir)
  const caseAuditDir =
    framework === 'static-root'
      ? projectDir
      : framework === 'static-docs'
        ? path.join(projectDir, 'docs')
        : outputDirExists && outputFullPath
          ? outputFullPath
          : null;
  const caseIssues = caseAuditDir ? checkCaseSensitivityIssues(caseAuditDir) : [];
  for (const issue of caseIssues) {
    warnings.push(issue.message);
  }

  return {
    hasWebUi,
    framework,
    displayName,
    summary,
    requiresBuild,
    buildScript,
    outputDir,
    outputDirExists,
    outputDirIsGitignored,
    packageManager,
    hasLockfile,
    nodeVersion,
    hasBasePathConfigured,
    configFilePath,
    router,
    caseIssues,
    envBuildVarNames,
    hasWebLfsAssets,
    lfsPatterns,
    warnings
  };
}
