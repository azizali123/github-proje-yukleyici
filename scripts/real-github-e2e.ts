/**
 * GERÇEK GITHUB UÇTAN UCA (E2E) TEST BETİĞİ — YALNIZCA ATILABİLİR TEST REPOSU İLE KULLANIN
 *
 * Bu betik varsayılan `npm test` paketinde ÇALIŞMAZ.
 * Gerçek bir GitHub hesabı ve geçici (disposable) bir public repo ile gerçek GitHub API,
 * gerçek git push, gerçek GitHub Pages etkinleştirme, gerçek yayın sonrası doğrulama ve
 * repo `homepage` PATCH akışını test etmek için kullanılır.
 *
 * Kullanım (PowerShell):
 *   $env:GH_TEST_TOKEN="ghp_..."
 *   $env:GH_TEST_REPO_PREFIX="gh-uploader-e2e"
 *   npm run test:real-e2e
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GitHubApiClient } from '../src/main/github-api/client';
import { GitRunner } from '../src/main/git-service/git-runner';
import { ProjectsStore } from '../src/main/store/projects-store';
import { executeUploadJob } from '../src/main/verifier/upload-orchestrator';
import { registerSecret } from '../src/main/security/logger';

async function main(): Promise<void> {
  const token = process.env.GH_TEST_TOKEN?.trim();
  if (!token) {
    console.error('HATA: GH_TEST_TOKEN ortam değişkeni tanımlı değil. Bu betik gerçek GitHub token gerektirir.');
    process.exit(1);
  }
  registerSecret(token);

  const client = new GitHubApiClient({ getToken: () => token });
  const { user, scopes } = await client.getAuthenticatedUser();
  const repoPrefix = process.env.GH_TEST_REPO_PREFIX?.trim() || 'gh-uploader-disposable';
  const repoName = `${repoPrefix}-${Date.now()}`;

  console.log(`Kullanıcı: ${user.login} | Scope: ${scopes.join(', ') || '(fine-grained)'}`);
  console.log(`Atılabilir test reposu oluşturulacak: ${user.login}/${repoName}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-real-e2e-'));
  const projectDir = path.join(tmpDir, repoName);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, 'index.html'),
    '<!doctype html><html lang="tr"><head><meta charset="utf-8"><link rel="stylesheet" href="./style.css"></head><body><h1>Gerçek E2E Test</h1></body></html>\n'
  );
  fs.writeFileSync(path.join(projectDir, 'style.css'), 'body { font-family: sans-serif; }\n');

  const store = new ProjectsStore(path.join(tmpDir, 'projects.json'));
  const gitRunner = new GitRunner('auto');

  try {
    const result = await executeUploadJob({
      input: {
        jobId: `real-e2e-${Date.now()}`,
        folderPath: projectDir,
        owner: user.login,
        isOrgOwner: false,
        repoName,
        description: 'Atılabilir gerçek E2E test reposu',
        visibility: 'public',
        addReadmeDemoLink: false,
        runLocalSimulation: true
      },
      client,
      token,
      userPlanName: user.plan?.name ?? 'free',
      hasWorkflowScope: scopes.includes('workflow') || token.startsWith('github_pat_'),
      gitRunner,
      projectsStore: store,
      onProgress: (ev) => console.log(`[${ev.step}/${ev.totalSteps}] ${ev.phase}: ${ev.message}`)
    });

    console.log('Sonuç:', JSON.stringify(result, null, 2));
    if (!result.ok || result.project?.pagesStatus !== 'live') {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Gerçek E2E testi hata ile sonlandı:', err);
  process.exit(1);
});
