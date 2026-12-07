import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { detectProject } from '../../src/main/project-detector/detector';
import {
  choosePagesStrategy,
  computeBasePath,
  validateBranchPagesSource
} from '../../src/main/pages-service/strategy';
import { generatePagesWorkflowYaml } from '../../src/main/pages-service/workflow-generator';

const FIXTURES = path.resolve(__dirname, '../fixtures');

describe('Pages strategy and workflow generator', () => {
  it('blocks /dist, /build, and /public as branch Pages sources', () => {
    expect(validateBranchPagesSource('/')).toBe('/');
    expect(validateBranchPagesSource('/docs')).toBe('/docs');
    expect(() => validateBranchPagesSource('/dist')).toThrow();
    expect(() => validateBranchPagesSource('/build')).toThrow();
    expect(() => validateBranchPagesSource('/public')).toThrow();
  });

  it('computes base "/" for <user>.github.io and "/<repo>/" for project repos', () => {
    expect(computeBasePath('octocat', 'octocat.github.io')).toEqual({
      basePath: '/',
      isUserOrOrgRootSite: true
    });
    expect(computeBasePath('octocat', 'my-app')).toEqual({
      basePath: '/my-app/',
      isUserOrOrgRootSite: false
    });
  });

  it('adds .nojekyll for Next static export in branch strategy and branch static deploys', () => {
    const nextDet = detectProject(path.join(FIXTURES, 'next-static-export'));
    const branchPlan = choosePagesStrategy(nextDet, {
      owner: 'octocat',
      repo: 'next-demo',
      preferredStrategy: 'branch'
    });
    expect(branchPlan.needsNojekyll).toBe(true);

    const staticDet = detectProject(path.join(FIXTURES, 'static-root'));
    const staticPlan = choosePagesStrategy(staticDet, { owner: 'octocat', repo: 'site' });
    expect(staticPlan.strategy).toBe('branch');
    expect(staticPlan.needsNojekyll).toBe(true);
  });

  it('rejects branch strategy when outputDir is in .gitignore and recommends workflow', () => {
    const det = detectProject(path.join(FIXTURES, 'dist-gitignored'));
    const plan = choosePagesStrategy(det, {
      owner: 'octocat',
      repo: 'demo',
      preferredStrategy: 'branch'
    });
    expect(plan.strategy).toBe('workflow');
    expect(plan.warnings.some((w) => w.includes('.gitignore'))).toBe(true);
  });

  it('generates valid GitHub Actions pages.yml with permissions, concurrency, workflow_dispatch, and CLI base injection', () => {
    const det = detectProject(path.join(FIXTURES, 'vite-no-base'));
    const plan = choosePagesStrategy(det, { owner: 'octocat', repo: 'my-vite' });
    const yaml = generatePagesWorkflowYaml({
      detection: det,
      strategy: plan,
      defaultBranch: 'main',
      addSpa404Fallback: true
    });

    expect(yaml).toContain('branches: ["main"]');
    expect(yaml).toContain('workflow_dispatch:');
    expect(yaml).toContain('contents: read');
    expect(yaml).toContain('pages: write');
    expect(yaml).toContain('id-token: write');
    expect(yaml).toContain('name: github-pages');
    expect(yaml).toContain('vite build --base=/my-vite/');
    expect(yaml).toContain('cp "dist/index.html" "dist/404.html"');
    expect(yaml).toContain('npm install'); // no lockfile in fixture
  });
});
