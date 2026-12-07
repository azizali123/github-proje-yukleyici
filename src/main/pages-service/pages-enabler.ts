import { GitHubApiClient, GitHubPagesInfo } from '../github-api/client';
import { GitHubApiError } from '../github-api/error-translator';
import { PagesStrategyPlan, validateBranchPagesSource } from './strategy';
import { logger } from '../security/logger';

export interface PagesPrecheckResult {
  ok: boolean;
  warnings: string[];
  blockingError?: string;
}

export async function runPagesApiPrechecks(params: {
  client: GitHubApiClient;
  owner: string;
  repo: string;
  isPrivateRepo: boolean;
  userPlanName: string;
  hasWorkflowScope: boolean;
  strategy: PagesStrategyPlan;
  repoExists: boolean;
  signal?: AbortSignal;
}): Promise<PagesPrecheckResult> {
  const warnings: string[] = [];

  if (params.strategy.strategy === 'none') {
    return { ok: true, warnings };
  }

  if (params.isPrivateRepo && params.userPlanName.toLowerCase() === 'free') {
    warnings.push(
      'Ücretsiz GitHub planında özel (private) repolar için GitHub Pages kullanılamaz. Repoyu public yapmanız veya planınızı yükseltmeniz gerekir.'
    );
  }

  if (params.strategy.strategy === 'workflow' && !params.hasWorkflowScope) {
    return {
      ok: false,
      warnings,
      blockingError:
        'Workflow tabanlı GitHub Pages yayını için token üzerinde "workflow" izni gereklidir. Classic PAT veya OAuth girişinizde "workflow" kapsamını etkinleştirin.'
    };
  }

  if (params.strategy.strategy === 'workflow' && params.repoExists) {
    try {
      const perms = await params.client.getActionsPermissions(params.owner, params.repo, params.signal);
      if (!perms.enabled) {
        return {
          ok: false,
          warnings,
          blockingError:
            'Bu repoda GitHub Actions kapalı. GitHub repo sayfasında Settings > Actions > General bölümünden Actions\'ı etkinleştirin.'
        };
      }
    } catch (err) {
      if (err instanceof GitHubApiError && err.code === 'actions_disabled') {
        return { ok: false, warnings, blockingError: err.message };
      }
      // Fine-grained PAT without actions:read or new repo may return 403/404; warn non-fatally
      logger.warn('Actions izinleri okunamadı, devam ediliyor.', err);
    }
  }

  return { ok: true, warnings };
}

/**
 * Section 4.7 Step 1 (Workflow strategy):
 * Try enabling Pages with build_type="workflow" before pushing the workflow file
 * so the first auto-triggered workflow run does not fail on configure-pages.
 * If GitHub rejects on an empty repo (422/404), return fallbackNeeded=true.
 */
export async function tryEnableWorkflowPagesBeforePush(
  client: GitHubApiClient,
  owner: string,
  repo: string,
  signal?: AbortSignal
): Promise<{ enabledEarly: boolean; pages?: GitHubPagesInfo; fallbackNeeded: boolean }> {
  try {
    const existing = await client.getPages(owner, repo, signal);
    if (existing) {
      if (existing.build_type !== 'workflow') {
        await client.updatePages(owner, repo, { build_type: 'workflow' }, signal);
      }
      return { enabledEarly: true, pages: existing, fallbackNeeded: false };
    }

    const created = await client.enablePages(owner, repo, { build_type: 'workflow' }, signal);
    return { enabledEarly: true, pages: created, fallbackNeeded: false };
  } catch (err) {
    if (err instanceof GitHubApiError && (err.status === 422 || err.status === 404)) {
      logger.info('Boş repoda erken Pages (workflow) etkinleştirme kabul edilmedi; push sonrası tekrar denenecek.');
      return { enabledEarly: false, fallbackNeeded: true };
    }
    throw err;
  }
}

/**
 * Section 4.7 Step 2 (Workflow strategy):
 * After push, ensure Pages build_type="workflow" is enabled; if the initial
 * auto-triggered run failed because Pages was not yet enabled, rerun it or dispatch.
 */
export async function ensureWorkflowPagesAfterPush(params: {
  client: GitHubApiClient;
  owner: string;
  repo: string;
  branch: string;
  workflowFile?: string;
  alreadyEnabledEarly: boolean;
  signal?: AbortSignal;
}): Promise<{ pages: GitHubPagesInfo; retriggered: boolean }> {
  const { client, owner, repo, branch, workflowFile = 'pages.yml', alreadyEnabledEarly, signal } = params;

  let pages = await client.getPages(owner, repo, signal);
  if (!pages) {
    pages = await client.enablePages(owner, repo, { build_type: 'workflow' }, signal);
  } else if (pages.build_type !== 'workflow') {
    await client.updatePages(owner, repo, { build_type: 'workflow' }, signal);
    pages = (await client.getPages(owner, repo, signal)) ?? pages;
  }

  let retriggered = false;
  if (!alreadyEnabledEarly) {
    try {
      const runs = await client.listWorkflowRuns(owner, repo, signal);
      const latest = runs[0];
      if (latest && latest.status === 'completed' && latest.conclusion !== 'success') {
        await client.rerunWorkflow(owner, repo, latest.id, signal);
        retriggered = true;
      } else if (!latest) {
        await client.dispatchWorkflow(owner, repo, workflowFile, branch, signal);
        retriggered = true;
      }
    } catch (err) {
      logger.warn('İlk workflow run yeniden tetiklenirken uyarı oluştu; workflow_dispatch deneniyor.', err);
      try {
        await client.dispatchWorkflow(owner, repo, workflowFile, branch, signal);
        retriggered = true;
      } catch {
        // Non-fatal; verifier will monitor status
      }
    }
  }

  return { pages, retriggered };
}

/**
 * Section 4.7 (Branch strategy):
 * Push MUST happen first so the remote branch exists, then enable Pages with "/" or "/docs".
 */
export async function enableBranchPagesAfterPush(params: {
  client: GitHubApiClient;
  owner: string;
  repo: string;
  branch: string;
  sourcePath: '/' | '/docs';
  signal?: AbortSignal;
}): Promise<GitHubPagesInfo> {
  const validPath = validateBranchPagesSource(params.sourcePath);
  const existing = await params.client.getPages(params.owner, params.repo, params.signal);

  if (existing) {
    await params.client.updatePages(
      params.owner,
      params.repo,
      { build_type: 'legacy', source: { branch: params.branch, path: validPath } },
      params.signal
    );
    return (await params.client.getPages(params.owner, params.repo, params.signal)) ?? existing;
  }

  return params.client.enablePages(
    params.owner,
    params.repo,
    { source: { branch: params.branch, path: validPath } },
    params.signal
  );
}
