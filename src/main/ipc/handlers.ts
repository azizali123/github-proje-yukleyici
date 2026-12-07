import path from 'node:path';
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { ZodError } from 'zod';
import {
  AuthService,
  FINE_GRAINED_REQUIRED_PERMISSIONS,
  getScopeJustifications
} from '../auth/auth-service';
import { DeviceFlowError } from '../auth/device-flow';
import { GitHubApiError } from '../github-api/error-translator';
import { GitRunner } from '../git-service/git-runner';
import { runPreflight } from '../git-service/preflight';
import { validateRepoName } from '../git-service/repo-name-validator';
import { detectProject } from '../project-detector/detector';
import { choosePagesStrategy, computeBasePath } from '../pages-service/strategy';
import { planSourceConfigPatch } from '../pages-service/workflow-generator';
import { BrowserProbeRunner, simulateLocalPages } from '../verifier/local-simulator';
import { verifyLiveDeployment } from '../verifier/post-deploy-verifier';
import { executeUploadJob } from '../verifier/upload-orchestrator';
import { ProjectsStore } from '../store/projects-store';
import { validateExternalUrl } from '../security/url-policy';
import { logger, maskSecrets } from '../security/logger';
import {
  IPC_CHANNELS,
  IpcErrorShape,
  IpcResult,
  OpenExternalResponse,
  ProjectAnalyzeResponse,
  RepoCheckResponse
} from './channels';
import {
  analyzeProjectSchema,
  cancelUploadSchema,
  checkRepoSchema,
  loginPatSchema,
  openExternalSchema,
  reverifyProjectSchema,
  scopeInfoSchema,
  simulateLocalSchema,
  startDeviceFlowSchema,
  startUploadSchema
} from './schemas';

function toIpcError(err: unknown): IpcErrorShape {
  if (err instanceof ZodError) {
    return {
      title: 'Geçersiz girdi',
      message: err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
      actionHint: 'Form alanlarını kontrol edip tekrar deneyin.'
    };
  }
  if (err instanceof GitHubApiError) {
    return {
      title: err.title,
      message: maskSecrets(err.message),
      actionHint: err.actionHint
    };
  }
  if (err instanceof DeviceFlowError) {
    return {
      title: 'OAuth Cihaz Akışı Hatası',
      message: maskSecrets(err.message),
      actionHint: err.actionHint
    };
  }
  const msg = err instanceof Error ? maskSecrets(err.message) : 'Beklenmeyen bir hata oluştu.';
  return { title: 'İşlem Hatası', message: msg };
}

function sanitizeSuggestedRepoName(folderPath: string): string {
  const base = path.basename(folderPath)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'yeni-proje';
}

export function registerIpcHandlers(deps: {
  getMainWindow: () => BrowserWindow | null;
  authService: AuthService;
  projectsStore: ProjectsStore;
  gitRunner: GitRunner;
  browserCheckRunner: BrowserProbeRunner;
  clientId: string;
  isTestMode: boolean;
}): void {
  const activeUploadControllers = new Map<string, AbortController>();

  const sendToRenderer = (channel: string, payload: unknown): void => {
    const win = deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  deps.authService.onSessionExpired((reason) => {
    sendToRenderer(IPC_CHANNELS.EVENT_AUTH_EXPIRED, reason);
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_STATUS, async (): Promise<IpcResult<ReturnType<AuthService['getSessionInfo']>>> => {
    return { ok: true, data: deps.authService.getSessionInfo() };
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_GET_SCOPE_INFO, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = scopeInfoSchema.parse(raw);
      return {
        ok: true,
        data: {
          justifications: getScopeJustifications(input.includePrivate, input.needsWorkflow),
          fineGrainedPermissions: FINE_GRAINED_REQUIRED_PERMISSIONS,
          hasClientId: deps.clientId.trim().length > 0
        }
      };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_START_DEVICE_FLOW, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = startDeviceFlowSchema.parse(raw);
      const { device, completion } = await deps.authService.startOAuthDeviceFlow({
        includePrivate: input.includePrivate,
        needsWorkflow: input.needsWorkflow,
        onStatus: (status) => {
          sendToRenderer(IPC_CHANNELS.EVENT_DEVICE_FLOW_STATUS, { status });
        }
      });

      completion
        .then((session) => {
          sendToRenderer(IPC_CHANNELS.EVENT_DEVICE_FLOW_STATUS, { completedSession: session });
        })
        .catch((err) => {
          sendToRenderer(IPC_CHANNELS.EVENT_DEVICE_FLOW_STATUS, { error: toIpcError(err) });
        });

      return { ok: true, data: { device } };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_CANCEL_DEVICE_FLOW, async (): Promise<IpcResult<void>> => {
    deps.authService.cancelDeviceFlow();
    return { ok: true };
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_LOGIN_PAT, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = loginPatSchema.parse(raw);
      const session = await deps.authService.loginWithPat(input.token);
      return { ok: true, data: session };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.AUTH_LOGOUT, async (): Promise<IpcResult<unknown>> => {
    return { ok: true, data: deps.authService.logout() };
  });

  ipcMain.handle(IPC_CHANNELS.DIALOG_SELECT_FOLDER, async (): Promise<IpcResult<{ folderPath: string | null }>> => {
    try {
      if (deps.isTestMode && process.env.GH_UPLOADER_MOCK_FOLDER) {
        return { ok: true, data: { folderPath: process.env.GH_UPLOADER_MOCK_FOLDER } };
      }
      const win = deps.getMainWindow();
      const res = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] });
      if (res.canceled || res.filePaths.length === 0) {
        return { ok: true, data: { folderPath: null } };
      }
      return { ok: true, data: { folderPath: res.filePaths[0]! } };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GITHUB_LIST_ORGS, async (): Promise<IpcResult<unknown>> => {
    try {
      const client = deps.authService.createApiClient();
      const orgs = await client.listOrganizations();
      return { ok: true, data: orgs };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GITHUB_CHECK_REPO, async (_e, raw): Promise<IpcResult<RepoCheckResponse>> => {
    try {
      const input = checkRepoSchema.parse(raw);
      const validation = validateRepoName(input.repo);
      if (!validation.valid) {
        return { ok: true, data: { validation, exists: false } };
      }
      const client = deps.authService.createApiClient();
      const existing = await client.getRepo(input.owner, validation.normalized);
      return {
        ok: true,
        data: {
          validation,
          exists: Boolean(existing),
          existingRepoUrl: existing?.html_url,
          existingDefaultBranch: existing?.default_branch
        }
      };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_ANALYZE, async (_e, raw): Promise<IpcResult<ProjectAnalyzeResponse>> => {
    try {
      const input = analyzeProjectSchema.parse(raw);
      const detection = detectProject(input.folderPath);
      const preflight = await runPreflight(input.folderPath, { projectKind: detection.framework });
      const suggestedRepoName = input.repo ?? sanitizeSuggestedRepoName(input.folderPath);
      const owner = input.owner ?? deps.authService.getSessionInfo().user?.login ?? 'user';
      const strategy = choosePagesStrategy(detection, {
        owner,
        repo: suggestedRepoName,
        preferredStrategy: input.preferredStrategy
      });
      const configPatch = planSourceConfigPatch(input.folderPath, detection, strategy.basePath);
      return {
        ok: true,
        data: {
          folderPath: input.folderPath,
          suggestedRepoName,
          detection,
          preflight,
          strategy,
          configPatch
        }
      };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_SIMULATE_LOCAL, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = simulateLocalSchema.parse(raw);
      const detection = detectProject(input.folderPath);
      if (!detection.hasWebUi || !detection.outputDir) {
        return {
          ok: false,
          error: {
            title: 'Web Arayüzü Bulunamadı',
            message: 'Bu projede simüle edilecek bir web arayüzü veya derlenmiş çıktı bulunamadı.'
          }
        };
      }
      const staticDir =
        detection.outputDir === '.' ? input.folderPath : path.join(input.folderPath, detection.outputDir);
      const { basePath } = computeBasePath(input.owner, input.repo);
      const sim = await simulateLocalPages({
        staticDir,
        basePath,
        browserCheckRunner: deps.browserCheckRunner
      });
      return { ok: true, data: sim };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_START_UPLOAD, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const input = startUploadSchema.parse(raw);
      const token = deps.authService.getTokenInternal();
      const session = deps.authService.getSessionInfo();
      if (!token || !session.authenticated || !session.user) {
        return {
          ok: false,
          error: {
            title: 'Oturum Gerekli',
            message: 'Proje yükleyebilmek için önce GitHub hesabınızla giriş yapmalısınız.'
          }
        };
      }

      const abortController = new AbortController();
      activeUploadControllers.set(input.jobId, abortController);

      try {
        const result = await executeUploadJob({
          input,
          client: deps.authService.createApiClient(),
          token,
          userPlanName: session.user.planName,
          hasWorkflowScope: session.hasWorkflowScope,
          gitRunner: deps.gitRunner,
          projectsStore: deps.projectsStore,
          browserCheckRunner: deps.browserCheckRunner,
          verifyBackoffMs: deps.isTestMode ? [50, 100] : undefined,
          verifyMaxWaitMs: deps.isTestMode ? 5000 : undefined,
          signal: abortController.signal,
          onProgress: (ev) => sendToRenderer(IPC_CHANNELS.EVENT_UPLOAD_PROGRESS, ev)
        });
        return { ok: true, data: result };
      } finally {
        activeUploadControllers.delete(input.jobId);
      }
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_CANCEL_UPLOAD, async (_e, raw): Promise<IpcResult<{ cancelled: boolean }>> => {
    try {
      const { jobId } = cancelUploadSchema.parse(raw);
      const controller = activeUploadControllers.get(jobId);
      if (controller) {
        controller.abort();
        return { ok: true, data: { cancelled: true } };
      }
      return { ok: true, data: { cancelled: false } };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_LIST, async (): Promise<IpcResult<unknown>> => {
    return { ok: true, data: deps.projectsStore.listProjects() };
  });

  ipcMain.handle(IPC_CHANNELS.PROJECT_REVERIFY, async (_e, raw): Promise<IpcResult<unknown>> => {
    try {
      const { projectId } = reverifyProjectSchema.parse(raw);
      const project = deps.projectsStore.getProject(projectId);
      if (!project || !project.pagesUrl) {
        return {
          ok: false,
          error: { title: 'Proje Bulunamadı', message: 'Doğrulanacak GitHub Pages adresi bulunamadı.' }
        };
      }
      const client = deps.authService.createApiClient();
      const verification = await verifyLiveDeployment({
        htmlUrl: project.pagesUrl,
        getDeployPipelineState: async () => {
          const pages = await client.getPages(project.owner, project.repo);
          if (project.strategy === 'workflow') {
            const runs = await client.listWorkflowRuns(project.owner, project.repo);
            const latest = runs[0];
            if (latest && latest.status === 'completed' && latest.conclusion !== 'success') {
              return { ready: false, failed: true, detail: `Workflow başarısız (${latest.conclusion})` };
            }
            return { ready: latest?.conclusion === 'success' || pages?.status === 'built', failed: false, detail: 'Hazır' };
          }
          return { ready: pages?.status === 'built', failed: pages?.status === 'errored', detail: pages?.status ?? 'bekleniyor' };
        },
        browserCheckRunner: deps.browserCheckRunner,
        checkSpaDeepLink: project.checkSpaDeepLink,
        backoffMs: deps.isTestMode ? [50] : [5000, 10000],
        maxWaitMs: deps.isTestMode ? 3000 : 30000
      });

      if (verification.status === 'live') {
        await client.updateRepoHomepage(project.owner, project.repo, project.pagesUrl);
      }

      const updated = deps.projectsStore.upsertProject({
        ...project,
        pagesStatus: verification.status,
        pagesMessage: verification.message,
        brokenAssets: verification.brokenAssets,
        warnings: Array.from(new Set([...project.warnings, ...verification.warnings]))
      });
      return { ok: true, data: updated };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });

  ipcMain.handle(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, async (_e, raw): Promise<IpcResult<OpenExternalResponse>> => {
    try {
      const { url, approveCustomDomain } = openExternalSchema.parse(raw);
      const approvedList = deps.projectsStore.getApprovedCustomDomains();
      let check = validateExternalUrl(url, approvedList);

      if (!check.allowed && check.requiresCustomDomainApproval && approveCustomDomain && check.hostname) {
        deps.projectsStore.approveCustomDomain(check.hostname);
        check = validateExternalUrl(url, deps.projectsStore.getApprovedCustomDomains());
      }

      if (!check.allowed || !check.normalizedUrl) {
        return {
          ok: true,
          data: {
            opened: false,
            requiresCustomDomainApproval: check.requiresCustomDomainApproval,
            hostname: check.hostname,
            normalizedUrl: check.normalizedUrl,
            reason: check.reason
          }
        };
      }

      if (!deps.isTestMode) {
        await shell.openExternal(check.normalizedUrl);
      } else {
        logger.info(`Test modu: shell.openExternal engellendi (${check.normalizedUrl})`);
      }

      return { ok: true, data: { opened: true, normalizedUrl: check.normalizedUrl } };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });
}
