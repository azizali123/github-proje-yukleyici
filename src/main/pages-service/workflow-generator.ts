import fs from 'node:fs';
import path from 'node:path';
import { PackageManager, ProjectDetectionResult } from '../project-detector/detector';
import { PagesStrategyPlan } from './strategy';

export interface WorkflowGenerationOptions {
  detection: ProjectDetectionResult;
  strategy: PagesStrategyPlan;
  defaultBranch: string;
  addSpa404Fallback?: boolean;
}

export interface ConfigPatchProposal {
  filePath: string;
  description: string;
  originalContent: string;
  proposedContent: string;
  unifiedDiff: string;
}

function getInstallCommand(pm: PackageManager, hasLockfile: boolean): string {
  if (!hasLockfile) return 'npm install';
  switch (pm) {
    case 'pnpm':
      return 'pnpm install --frozen-lockfile';
    case 'yarn':
      return 'yarn --frozen-lockfile';
    case 'bun':
      return 'bun install --frozen-lockfile';
    case 'npm':
    default:
      return 'npm ci';
  }
}

function getBuildStepLines(
  detection: ProjectDetectionResult,
  basePath: string,
  pm: PackageManager
): { run: string; env?: Record<string, string> } {
  const execPrefix = pm === 'pnpm' ? 'pnpm exec' : pm === 'yarn' ? 'yarn' : pm === 'bun' ? 'bunx' : 'npx';
  const runPrefix = pm === 'yarn' ? 'yarn' : `${pm} run`;

  switch (detection.framework) {
    case 'vite':
      return { run: `${execPrefix} vite build --base=${basePath}` };
    case 'cra':
      return {
        run: `${runPrefix} build`,
        env: { PUBLIC_URL: basePath === '/' ? '' : basePath.replace(/\/$/, '') }
      };
    case 'astro':
      return { run: `${execPrefix} astro build --base ${basePath}` };
    case 'angular':
      return { run: `${execPrefix} ng build --base-href ${basePath}` };
    case 'vitepress':
      return { run: `${execPrefix} vitepress build --base ${basePath}` };
    default:
      return { run: `${runPrefix} build` };
  }
}

export function generatePagesWorkflowYaml(options: WorkflowGenerationOptions): string {
  const { detection, strategy, defaultBranch, addSpa404Fallback = false } = options;
  const uploadPath = strategy.workflowUploadPath ?? detection.outputDir ?? 'dist';
  const isBuildProject = detection.requiresBuild;

  const lines: string[] = [
    'name: Deploy to GitHub Pages',
    '',
    'on:',
    '  push:',
    `    branches: ["${defaultBranch}"]`,
    '  workflow_dispatch:',
    '',
    'permissions:',
    '  contents: read',
    '  pages: write',
    '  id-token: write',
    '',
    'concurrency:',
    '  group: "pages"',
    '  cancel-in-progress: false',
    '',
    'jobs:',
    '  deploy:',
    '    environment:',
    '      name: github-pages',
    '      url: ${{ steps.deployment.outputs.page_url }}',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Checkout',
    '        uses: actions/checkout@v4'
  ];

  if (detection.hasWebLfsAssets) {
    lines.push('        with:');
    lines.push('          lfs: true');
  }

  if (isBuildProject) {
    if (detection.packageManager === 'pnpm') {
      lines.push(
        '',
        '      - name: Setup pnpm',
        '        uses: pnpm/action-setup@v4',
        '        with:',
        '          version: 9'
      );
    } else if (detection.packageManager === 'bun') {
      lines.push(
        '',
        '      - name: Setup Bun',
        '        uses: oven-sh/setup-bun@v2'
      );
    }

    lines.push(
      '',
      '      - name: Setup Node.js',
      '        uses: actions/setup-node@v4',
      '        with:',
      `          node-version: "${detection.nodeVersion}"`
    );
    if (detection.hasLockfile && detection.packageManager !== 'bun') {
      lines.push(`          cache: "${detection.packageManager}"`);
    }

    lines.push(
      '',
      '      - name: Install dependencies',
      `        run: ${getInstallCommand(detection.packageManager, detection.hasLockfile)}`
    );

    const buildStep = getBuildStepLines(detection, strategy.basePath, detection.packageManager);
    lines.push('', '      - name: Build project');
    if (buildStep.env) {
      lines.push('        env:');
      for (const [k, v] of Object.entries(buildStep.env)) {
        lines.push(`          ${k}: "${v}"`);
      }
    }
    lines.push(`        run: ${buildStep.run}`);

    if (addSpa404Fallback) {
      lines.push(
        '',
        '      - name: SPA 404 fallback (Not: HTTP durum kodu yine 404 döner)',
        `        run: cp "${uploadPath}/index.html" "${uploadPath}/404.html"`
      );
    }
  }

  lines.push(
    '',
    '      - name: Setup Pages',
    '        uses: actions/configure-pages@v5',
    '',
    '      - name: Upload Pages artifact',
    '        uses: actions/upload-pages-artifact@v3',
    '        with:',
    `          path: "${uploadPath}"`,
    '',
    '      - name: Deploy to GitHub Pages',
    '        id: deployment',
    '        uses: actions/deploy-pages@v4',
    ''
  );

  return lines.join('\n');
}

function buildSimpleDiff(filePath: string, original: string, proposed: string): string {
  const oldLines = original.split(/\r?\n/);
  const newLines = proposed.split(/\r?\n/);
  const diff: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) {
      if (o !== undefined) diff.push(` ${o}`);
    } else {
      if (o !== undefined) diff.push(`-${o}`);
      if (n !== undefined) diff.push(`+${n}`);
    }
  }
  return diff.join('\n');
}

export function planSourceConfigPatch(
  projectDir: string,
  detection: ProjectDetectionResult,
  basePath: string
): ConfigPatchProposal | null {
  if (basePath === '/') return null;
  const trimmedBase = basePath.replace(/\/+$/, '');

  if (detection.framework === 'next-static' || detection.framework === 'next-ssr') {
    const rel = detection.configFilePath ?? 'next.config.mjs';
    const full = path.join(projectDir, rel);
    const original = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : 'export default {};\n';
    const proposed = [
      '/** @type {import("next").NextConfig} */',
      'const nextConfig = {',
      '  output: "export",',
      `  basePath: "${trimmedBase}",`,
      `  assetPrefix: "${basePath}",`,
      '  images: { unoptimized: true },',
      '};',
      '',
      'export default nextConfig;',
      ''
    ].join('\n');
    return {
      filePath: rel,
      description: `Next.js statik export ve alt yol (${trimmedBase}) yapılandırması`,
      originalContent: original,
      proposedContent: proposed,
      unifiedDiff: buildSimpleDiff(rel, original, proposed)
    };
  }

  return null;
}

export function applyConfigPatchWithBackup(
  projectDir: string,
  patch: ConfigPatchProposal
): { backupPath: string } {
  const target = path.join(projectDir, patch.filePath);
  const backupPath = `${target}.bak-${Date.now()}`;
  if (fs.existsSync(target)) {
    fs.copyFileSync(target, backupPath);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, patch.proposedContent, 'utf8');
  return { backupPath };
}
