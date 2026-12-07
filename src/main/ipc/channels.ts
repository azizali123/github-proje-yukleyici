import type { AuthSessionInfo, ScopeJustification } from '../auth/auth-service';
import type { DeviceFlowPollStatus, DeviceFlowStartResult } from '../auth/device-flow';
import type { PreflightReport } from '../git-service/preflight';
import type { RepoNameValidationResult } from '../git-service/repo-name-validator';
import type { ProjectDetectionResult } from '../project-detector/detector';
import type { PagesStrategyPlan, PagesStrategyType } from '../pages-service/strategy';
import type { ConfigPatchProposal } from '../pages-service/workflow-generator';
import type { LocalSimulationResult } from '../verifier/local-simulator';
import type { UploadJobInput, UploadJobResult, UploadProgressEvent } from '../verifier/upload-orchestrator';
import type { SavedProjectRecord } from '../store/projects-store';
import type { GitHubOrg } from '../github-api/client';

export const IPC_CHANNELS = {
  AUTH_GET_STATUS: 'auth:get-status',
  AUTH_GET_SCOPE_INFO: 'auth:get-scope-info',
  AUTH_START_DEVICE_FLOW: 'auth:start-device-flow',
  AUTH_CANCEL_DEVICE_FLOW: 'auth:cancel-device-flow',
  AUTH_LOGIN_PAT: 'auth:login-pat',
  AUTH_LOGOUT: 'auth:logout',
  DIALOG_SELECT_FOLDER: 'dialog:select-folder',
  GITHUB_LIST_ORGS: 'github:list-orgs',
  GITHUB_CHECK_REPO: 'github:check-repo',
  PROJECT_ANALYZE: 'project:analyze',
  PROJECT_SIMULATE_LOCAL: 'project:simulate-local',
  PROJECT_START_UPLOAD: 'project:start-upload',
  PROJECT_CANCEL_UPLOAD: 'project:cancel-upload',
  PROJECT_LIST: 'project:list',
  PROJECT_REVERIFY: 'project:reverify',
  SHELL_OPEN_EXTERNAL: 'shell:open-external',
  // Events from main -> renderer
  EVENT_UPLOAD_PROGRESS: 'upload:progress',
  EVENT_AUTH_EXPIRED: 'auth:expired',
  EVENT_DEVICE_FLOW_STATUS: 'device-flow:status'
} as const;

export interface IpcErrorShape {
  title: string;
  message: string;
  actionHint?: string;
}

export interface IpcResult<T> {
  ok: boolean;
  data?: T;
  error?: IpcErrorShape;
}

export interface ProjectAnalyzeResponse {
  folderPath: string;
  suggestedRepoName: string;
  detection: ProjectDetectionResult;
  preflight: PreflightReport;
  strategy: PagesStrategyPlan;
  configPatch: ConfigPatchProposal | null;
}

export interface RepoCheckResponse {
  validation: RepoNameValidationResult;
  exists: boolean;
  existingRepoUrl?: string;
  existingDefaultBranch?: string;
}

export interface OpenExternalResponse {
  opened: boolean;
  requiresCustomDomainApproval?: boolean;
  hostname?: string;
  normalizedUrl?: string;
  reason?: string;
}

export interface ElectronApiBridge {
  getAuthStatus(): Promise<IpcResult<AuthSessionInfo>>;
  getScopeInfo(input: { includePrivate: boolean; needsWorkflow: boolean }): Promise<
    IpcResult<{ justifications: ScopeJustification[]; fineGrainedPermissions: readonly string[]; hasClientId: boolean }>
  >;
  startDeviceFlow(input: { includePrivate: boolean; needsWorkflow: boolean }): Promise<
    IpcResult<{ device: DeviceFlowStartResult }>
  >;
  cancelDeviceFlow(): Promise<IpcResult<void>>;
  loginWithPat(input: { token: string }): Promise<IpcResult<AuthSessionInfo>>;
  logout(): Promise<IpcResult<AuthSessionInfo>>;

  selectFolder(): Promise<IpcResult<{ folderPath: string | null }>>;
  listOrgs(): Promise<IpcResult<GitHubOrg[]>>;
  checkRepo(input: { owner: string; repo: string }): Promise<IpcResult<RepoCheckResponse>>;
  analyzeProject(input: {
    folderPath: string;
    owner?: string;
    repo?: string;
    preferredStrategy?: PagesStrategyType;
  }): Promise<IpcResult<ProjectAnalyzeResponse>>;
  simulateLocal(input: {
    folderPath: string;
    owner: string;
    repo: string;
  }): Promise<IpcResult<LocalSimulationResult>>;
  startUpload(input: UploadJobInput): Promise<IpcResult<UploadJobResult>>;
  cancelUpload(input: { jobId: string }): Promise<IpcResult<{ cancelled: boolean }>>;

  listProjects(): Promise<IpcResult<SavedProjectRecord[]>>;
  reverifyProject(input: { projectId: string; commitToReadme?: boolean }): Promise<IpcResult<SavedProjectRecord>>;
  openExternal(input: { url: string; approveCustomDomain?: boolean }): Promise<IpcResult<OpenExternalResponse>>;

  onUploadProgress(cb: (ev: UploadProgressEvent) => void): () => void;
  onAuthExpired(cb: (reason: string) => void): () => void;
  onDeviceFlowStatus(
    cb: (payload: { status?: DeviceFlowPollStatus; completedSession?: AuthSessionInfo; error?: IpcErrorShape }) => void
  ): () => void;
}
