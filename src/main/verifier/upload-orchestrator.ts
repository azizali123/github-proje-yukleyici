import fs from 'node:fs';
import path from 'node:path';
import { GitHubApiClient, GitHubRepo } from '../github-api/client';
import { GitRunner } from '../git-service/git-runner';
import { runPreflight } from '../git-service/preflight';
import { validateRepoName } from '../git-service/repo-name-validator';
import { detectProject } from '../project-detector/detector';
import { choosePagesStrategy, PagesStrategyType } from '../pages-service/strategy';
import {
  applyConfigPatchWithBackup,
  generatePagesWorkflowYaml,
  planSourceConfigPatch
} from '../pages-service/workflow-generator';
import {
  enableBranchPagesAfterPush,
  ensureWorkflowPagesAfterPush,
  runPagesApiPrechecks,
  tryEnableWorkflowPagesBeforePush
} from '../pages-service/pages-enabler';
import { insertVerifiedWebLinkIntoReadme } from '../pages-service/readme-updater';
import { BrowserProbeRunner, simulateLocalPages } from './local-simulator';
import {
  DeployPipelineState,
  PagesDeployStatusBadge,
  PostDeployVerificationResult,
  verifyLiveDeployment
} from './post-deploy-verifier';
import { ProjectsStore, SavedProjectRecord } from '../store/projects-store';

export interface UploadJobInput {
  jobId: string;
  folderPath: string;
  owner: string;
  isOrgOwner: boolean;
  repoName: string;
  description?: string;
  visibility: 'public' | 'private';
  commitMessage?: string;
  writeSuggestedGitignore?: boolean;
  allowSecretsOverride?: boolean;
  preferredPagesStrategy?: PagesStrategyType;
  applyConfigPatch?: boolean;
  addSpa404Fallback?: boolean;
  addReadmeDemoLink?: boolean; // Defaults to false; NEVER modifies README without opt-in
  runLocalSimulation?: boolean;
  overrideSimulationFailure?: boolean;
}

export interface UploadProgressEvent {
  jobId: string;
  step: number;
  totalSteps: number;
  phase: string;
  message: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
}

export interface UploadJobResult {
  ok: boolean;
  cancelled?: boolean;
  conflict?: boolean;
  conflictOptions?: string[];
  project?: SavedProjectRecord;
  verification?: PostDeployVerificationResult;
  errorMessage?: string;
  actionHint?: string;
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function appendDemoLinkToReadme(projectDir: string, repoName: string, pagesUrl: string): boolean {
  const readmePath = path.join(projectDir, 'README.md');
  const existing = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : null;
  const { content, changed } = insertVerifiedWebLinkIntoReadme(existing, repoName, pagesUrl);
  if (!changed) return false;
  fs.writeFileSync(readmePath, content, 'utf8');
  return true;
}

export async function executeUploadJob(params: {
  input: UploadJobInput;
  client: GitHubApiClient;
  token: string;
  userPlanName: string;
  hasWorkflowScope: boolean;
  gitRunner: GitRunner;
  projectsStore: ProjectsStore;
  browserCheckRunner?: BrowserProbeRunner;
  verifyBackoffMs?: number[];
  verifyMaxWaitMs?: number;
  signal?: AbortSignal;
  onProgress?: (ev: UploadProgressEvent) => void;
}): Promise<UploadJobResult> {
  const { input, client, token, gitRunner, projectsStore, signal } = params;
  const totalSteps = 8;

  const emit = (step: number, phase: string, message: string, status: UploadProgressEvent['status'] = 'running'): void => {
    params.onProgress?.({ jobId: input.jobId, step, totalSteps, phase, message, status });
  };

  const checkAbort = (): void => {
    if (signal?.aborted) {
      throw new Error('Yükleme kullanıcı tarafından iptal edildi.');
    }
  };

  try {
    // Step 1: Validate repo name & Preflight
    emit(1, 'Ön Kontroller', 'Repo adı, dosya boyutları ve gizli bilgiler denetleniyor...');
    const nameCheck = validateRepoName(input.repoName);
    if (!nameCheck.valid) {
      return { ok: false, errorMessage: nameCheck.errors.join(' ') };
    }

    const detection = detectProject(input.folderPath);
    const preflight = await runPreflight(input.folderPath, { projectKind: detection.framework });

    if (preflight.blockingLargeFiles.length > 0) {
      return {
        ok: false,
        errorMessage: `100 MB üzeri dosya tespit edildi (${preflight.blockingLargeFiles.map((f) => f.filePath).join(', ')}). Push engellendi.`,
        actionHint: 'Büyük dosyalar için Git LFS kullanın veya .gitignore dosyasına ekleyin.'
      };
    }

    if (preflight.secretScan.hasFindings && !input.allowSecretsOverride) {
      return {
        ok: false,
        errorMessage: `${preflight.secretScan.findings.length} adet olası gizli bilgi tespit edildi; açık onay olmadan yükleme durduruldu.`,
        actionHint: 'Hassas dosyaları .gitignore\'a ekleyin/temizleyin veya riski kabul ediyorsanız açık onay kutusunu işaretleyin.'
      };
    }

    checkAbort();

    // Step 2: Pages Strategy & Local Simulation
    emit(2, 'Pages Analizi', 'Web arayüzü ve GitHub Pages stratejisi belirleniyor...');
    const strategy = choosePagesStrategy(detection, {
      owner: input.owner,
      repo: nameCheck.normalized,
      preferredStrategy: input.preferredPagesStrategy
    });

    const existingRepo = await client.getRepo(input.owner, nameCheck.normalized, signal);
    const precheck = await runPagesApiPrechecks({
      client,
      owner: input.owner,
      repo: nameCheck.normalized,
      isPrivateRepo: input.visibility === 'private',
      userPlanName: params.userPlanName,
      hasWorkflowScope: params.hasWorkflowScope,
      strategy,
      repoExists: Boolean(existingRepo),
      signal
    });

    if (!precheck.ok) {
      return { ok: false, errorMessage: precheck.blockingError };
    }

    if (
      input.runLocalSimulation &&
      strategy.strategy !== 'none' &&
      detection.outputDir &&
      detection.outputDirExists
    ) {
      emit(2, 'Yerel Simülasyon', `Build çıktısı "${strategy.basePath}" önekiyle simüle ediliyor...`);
      const staticDir =
        detection.outputDir === '.'
          ? input.folderPath
          : path.join(input.folderPath, detection.outputDir);
      const sim = await simulateLocalPages({
        staticDir,
        basePath: strategy.basePath,
        browserCheckRunner: params.browserCheckRunner
      });
      if (!sim.ok && !input.overrideSimulationFailure) {
        return {
          ok: false,
          errorMessage: sim.summary,
          actionHint: sim.brokenAssets
            .slice(0, 5)
            .map((b) => `${b.reference} (${b.status}): ${b.probableCause}`)
            .join(' | ')
        };
      }
    }

    checkAbort();

    // Step 3: Create Repo or Switch to Update Flow
    emit(3, 'GitHub Repo', existingRepo ? 'Mevcut repo bulundu; güncelleme akışına geçiliyor...' : 'Yeni GitHub reposu oluşturuluyor...');
    let repo: GitHubRepo;
    if (existingRepo) {
      repo = existingRepo;
    } else if (input.isOrgOwner) {
      repo = await client.createOrgRepo(
        input.owner,
        {
          name: nameCheck.normalized,
          description: input.description,
          private: input.visibility === 'private'
        },
        signal
      );
    } else {
      repo = await client.createUserRepo(
        {
          name: nameCheck.normalized,
          description: input.description,
          private: input.visibility === 'private'
        },
        signal
      );
    }

    checkAbort();

    // Step 4: Early workflow Pages enable attempt (Section 4.7)
    let enabledEarly = false;
    if (strategy.strategy === 'workflow') {
      emit(4, 'Pages Hazırlığı', 'GitHub Pages (workflow modu) erken etkinleştirme deneniyor...');
      const early = await tryEnableWorkflowPagesBeforePush(client, repo.owner.login, repo.name, signal);
      enabledEarly = early.enabledEarly;
    }

    // Step 5: Prepare project files (.gitignore, .nojekyll, workflow YAML, approved config patch)
    emit(5, 'Dosya Hazırlığı', 'Git ve Pages dosyaları hazırlanıyor...');
    if (input.writeSuggestedGitignore && preflight.suggestedGitignore && !preflight.hasGitignore) {
      fs.writeFileSync(path.join(input.folderPath, '.gitignore'), preflight.suggestedGitignore, 'utf8');
    }

    if (input.applyConfigPatch) {
      const patch = planSourceConfigPatch(input.folderPath, detection, strategy.basePath);
      if (patch) {
        applyConfigPatchWithBackup(input.folderPath, patch);
      }
    }

    await gitRunner.initIfNeeded(input.folderPath, 'main');
    const branch = await gitRunner.ensureMainBranch(input.folderPath);

    if (strategy.strategy === 'copy-to-docs' && detection.outputDir) {
      const srcDir = path.join(input.folderPath, detection.outputDir);
      const docsDir = path.join(input.folderPath, 'docs');
      copyDirRecursive(srcDir, docsDir);
    }

    if (strategy.needsNojekyll) {
      const nojekyllDir =
        strategy.branchSourcePath === '/docs'
          ? path.join(input.folderPath, 'docs')
          : input.folderPath;
      fs.mkdirSync(nojekyllDir, { recursive: true });
      const nojekyllPath = path.join(nojekyllDir, '.nojekyll');
      if (!fs.existsSync(nojekyllPath)) {
        fs.writeFileSync(nojekyllPath, '', 'utf8');
      }
    }

    if (strategy.strategy === 'workflow') {
      const wfDir = path.join(input.folderPath, '.github', 'workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      const yaml = generatePagesWorkflowYaml({
        detection,
        strategy,
        defaultBranch: branch,
        addSpa404Fallback: Boolean(input.addSpa404Fallback)
      });
      fs.writeFileSync(path.join(wfDir, 'pages.yml'), yaml, 'utf8');
    }

    checkAbort();

    // Step 6: Git commit & push (no force push, no token in URL or CLI args)
    emit(6, 'Git Push', 'Değişiklikler commit ediliyor ve GitHub\'a gönderiliyor...');
    const commitMsg = input.commitMessage?.trim() || (existingRepo ? 'Proje güncellendi' : 'İlk proje yüklemesi');
    await gitRunner.stageAndCommit(input.folderPath, commitMsg);
    await gitRunner.setCleanRemote(input.folderPath, 'origin', repo.clone_url);

    const pushRes = await gitRunner.push(input.folderPath, {
      remote: 'origin',
      branch,
      token,
      signal,
      onProgress: (m) => {
        if (m) emit(6, 'Git Push', m);
      }
    });

    if (!pushRes.ok && pushRes.conflict) {
      return {
        ok: false,
        conflict: true,
        conflictOptions: pushRes.conflictOptions,
        errorMessage: pushRes.message
      };
    }

    checkAbort();

    // Step 7: Enable Pages & Verify Live Deployment
    let pagesUrl: string | null = null;
    let pagesStatus: PagesDeployStatusBadge = 'none';
    let verification: PostDeployVerificationResult | undefined;
    const allWarnings = [...strategy.warnings, ...precheck.warnings];

    if (strategy.strategy !== 'none') {
      emit(7, 'GitHub Pages', 'GitHub Pages etkinleştiriliyor...');
      if (strategy.strategy === 'workflow') {
        const afterPush = await ensureWorkflowPagesAfterPush({
          client,
          owner: repo.owner.login,
          repo: repo.name,
          branch,
          alreadyEnabledEarly: enabledEarly,
          signal
        });
        pagesUrl = afterPush.pages.html_url ?? null;
      } else {
        const pagesInfo = await enableBranchPagesAfterPush({
          client,
          owner: repo.owner.login,
          repo: repo.name,
          branch,
          sourcePath: strategy.branchSourcePath ?? '/',
          signal
        });
        pagesUrl = pagesInfo.html_url ?? null;
      }

      if (pagesUrl) {
        emit(8, 'Yayın Doğrulama', `${pagesUrl} adresi 404 koruması ile doğrulanıyor...`);
        verification = await verifyLiveDeployment({
          htmlUrl: pagesUrl,
          getDeployPipelineState: async (): Promise<DeployPipelineState> => {
            if (strategy.strategy === 'workflow') {
              const [runs, deployments] = await Promise.all([
                client.listWorkflowRuns(repo.owner.login, repo.name, signal),
                client.listDeployments(repo.owner.login, repo.name, 'github-pages', signal)
              ]);
              const latestRun = runs[0];
              if (latestRun && latestRun.status === 'completed' && latestRun.conclusion !== 'success') {
                return {
                  ready: false,
                  failed: true,
                  detail: `Workflow başarısız oldu (${latestRun.conclusion ?? 'failed'}).`
                };
              }
              const latestDep = deployments[0];
              if (latestDep) {
                const statuses = await client.listDeploymentStatuses(
                  repo.owner.login,
                  repo.name,
                  latestDep.id,
                  signal
                );
                const latestState = statuses[0]?.state;
                if (latestState === 'error' || latestState === 'failure') {
                  return { ready: false, failed: true, detail: `Deployment durumu: ${latestState}` };
                }
                if (latestState === 'success' && latestRun?.conclusion === 'success') {
                  return { ready: true, failed: false, detail: 'Workflow ve deployment başarılı.' };
                }
              }
              return {
                ready: false,
                failed: false,
                detail: `Workflow: ${latestRun?.status ?? 'bekleniyor'}`
              };
            }

            const pages = await client.getPages(repo.owner.login, repo.name, signal);
            if (pages?.status === 'errored') {
              return { ready: false, failed: true, detail: 'GitHub Pages branch derlemesi hata verdi.' };
            }
            return {
              ready: pages?.status === 'built',
              failed: false,
              detail: `Pages durumu: ${pages?.status ?? 'hazırlanıyor'}`
            };
          },
          browserCheckRunner: params.browserCheckRunner,
          checkSpaDeepLink: detection.router.usesHistoryRouter,
          backoffMs: params.verifyBackoffMs,
          maxWaitMs: params.verifyMaxWaitMs,
          signal,
          onProgress: (msg) => emit(8, 'Yayın Doğrulama', msg)
        });

        pagesStatus = verification.status;
        allWarnings.push(...verification.warnings);

        // Section 4.10: ONLY update repo homepage when verified LIVE!
        let readmeCommittedDuringUpload = false;
        if (verification.status === 'live') {
          await client.updateRepoHomepage(repo.owner.login, repo.name, pagesUrl, signal);

          // Optional opt-in README clickable link update (default OFF)
          if (input.addReadmeDemoLink === true) {
            const changed = appendDemoLinkToReadme(input.folderPath, repo.name, pagesUrl);
            if (changed) {
              await gitRunner.stageAndCommit(input.folderPath, 'docs: doğrulanmış web arayüzü bağlantısı README.md dosyasına eklendi');
              await gitRunner.push(input.folderPath, { remote: 'origin', branch, token, signal });
            }
            readmeCommittedDuringUpload = true;
          }
        }

        const saved = projectsStore.upsertProject({
          id: `${repo.owner.login}/${repo.name}`,
          owner: repo.owner.login,
          repo: repo.name,
          localPath: input.folderPath,
          visibility: repo.private ? 'private' : 'public',
          lastUploadedAt: new Date().toISOString(),
          repoUrl: repo.html_url,
          pagesUrl,
          verifiedWebUrl: verification.status === 'live' ? pagesUrl : null,
          readmeLinkCommitted: readmeCommittedDuringUpload,
          readmeCommittedAt: readmeCommittedDuringUpload ? new Date().toISOString() : null,
          pagesStatus,
          pagesMessage: verification?.message,
          brokenAssets: verification?.brokenAssets ?? [],
          warnings: Array.from(new Set(allWarnings)),
          strategy: strategy.strategy,
          checkSpaDeepLink: detection.router.usesHistoryRouter
        });

        emit(totalSteps, 'Tamamlandı', 'İşlem tamamlandı.', 'done');
        return { ok: true, project: saved, verification };
      } else {
        pagesStatus = 'unverified';
      }
    }

    const saved = projectsStore.upsertProject({
      id: `${repo.owner.login}/${repo.name}`,
      owner: repo.owner.login,
      repo: repo.name,
      localPath: input.folderPath,
      visibility: repo.private ? 'private' : 'public',
      lastUploadedAt: new Date().toISOString(),
      repoUrl: repo.html_url,
      pagesUrl,
      verifiedWebUrl: null,
      readmeLinkCommitted: false,
      pagesStatus,
      pagesMessage: verification?.message,
      brokenAssets: verification?.brokenAssets ?? [],
      warnings: Array.from(new Set(allWarnings)),
      strategy: strategy.strategy,
      checkSpaDeepLink: detection.router.usesHistoryRouter
    });

    emit(totalSteps, 'Tamamlandı', 'İşlem tamamlandı.', 'done');
    return { ok: true, project: saved, verification };
  } catch (err) {
    if (signal?.aborted) {
      emit(totalSteps, 'İptal Edildi', 'Yükleme iptal edildi.', 'cancelled');
      return { ok: false, cancelled: true, errorMessage: 'Yükleme iptal edildi.' };
    }
    const msg = err instanceof Error ? err.message : 'Bilinmeyen yükleme hatası.';
    emit(totalSteps, 'Hata', msg, 'error');
    return { ok: false, errorMessage: msg };
  }
}
