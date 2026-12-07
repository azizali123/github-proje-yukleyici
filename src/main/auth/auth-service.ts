import { GitHubApiClient, GitHubUser } from '../github-api/client';
import { GitHubApiError } from '../github-api/error-translator';
import {
  DeviceFlowPollStatus,
  DeviceFlowStartResult,
  pollDeviceFlowToken,
  startDeviceFlow
} from './device-flow';
import { AuthMethod, PersistenceMode, TokenStore } from './token-store';
import { logger } from '../security/logger';

export interface ScopeJustification {
  scope: string;
  title: string;
  reason: string;
}

export interface AuthSessionInfo {
  authenticated: boolean;
  user: {
    login: string;
    name: string | null;
    avatarUrl: string;
    htmlUrl: string;
    planName: string;
  } | null;
  method: AuthMethod | null;
  scopes: string[];
  persistenceMode: PersistenceMode;
  warnings: string[];
  hasWorkflowScope: boolean;
  hasPrivateRepoScope: boolean;
}

export const FINE_GRAINED_REQUIRED_PERMISSIONS = [
  'Repository access: All repositories (yeni repo oluşturabilmek için gereklidir)',
  'Administration: Read and write (veya Repository creation: Write)',
  'Contents: Read and write',
  'Workflows: Read and write (.github/workflows/pages.yml push için)',
  'Pages: Read and write',
  'Actions: Read and write (çalıştırma ve yeniden tetikleme için)',
  'Deployments: Read-only (yayın durumunu doğrulamak için)',
  'Metadata: Read-only (otomatik eklenir)'
] as const;

export function getScopeJustifications(includePrivate: boolean, needsWorkflow: boolean): ScopeJustification[] {
  const items: ScopeJustification[] = [];
  if (includePrivate) {
    items.push({
      scope: 'repo',
      title: 'repo (Genel ve Özel Repolar)',
      reason: 'Hem public hem private repo oluşturmak, kod yüklemek ve GitHub Pages ayarlarını yapmak için gerekir.'
    });
  } else {
    items.push({
      scope: 'public_repo',
      title: 'public_repo (Yalnızca Public Repolar)',
      reason: 'Yalnızca herkese açık (public) repo yükleyecekseniz daha dar yetki olan public_repo yeterlidir.'
    });
  }

  if (needsWorkflow) {
    items.push({
      scope: 'workflow',
      title: 'workflow (GitHub Actions Dosyaları)',
      reason: 'Build gerektiren (Vite, React, Next.js, Astro vb.) projelerde .github/workflows/pages.yml dosyasını repoya push edebilmek için zorunludur.'
    });
  }
  return items;
}

export function buildOAuthScopeString(includePrivate: boolean, needsWorkflow: boolean): string {
  const scopes: string[] = [includePrivate ? 'repo' : 'public_repo'];
  if (needsWorkflow) {
    scopes.push('workflow');
  }
  return scopes.join(' ');
}

export class AuthService {
  private currentToken: string | null = null;
  private currentSession: AuthSessionInfo;
  private activeDeviceFlowAbort: AbortController | null = null;
  private readonly onExpiredListeners = new Set<(reason: string) => void>();

  constructor(
    private readonly tokenStore: TokenStore,
    private readonly config: {
      clientId: string;
      apiBaseUrl?: string;
      oauthBaseUrl?: string;
      fetchImpl?: typeof fetch;
    }
  ) {
    this.currentSession = {
      authenticated: false,
      user: null,
      method: null,
      scopes: [],
      persistenceMode: tokenStore.getPersistenceMode(),
      warnings: [],
      hasWorkflowScope: false,
      hasPrivateRepoScope: false
    };
  }

  onSessionExpired(listener: (reason: string) => void): () => void {
    this.onExpiredListeners.add(listener);
    return () => this.onExpiredListeners.delete(listener);
  }

  getTokenInternal(): string | null {
    return this.currentToken;
  }

  getSessionInfo(): AuthSessionInfo {
    // Strictly return a renderer-safe clone with NO token field.
    return {
      authenticated: this.currentSession.authenticated,
      user: this.currentSession.user ? { ...this.currentSession.user } : null,
      method: this.currentSession.method,
      scopes: [...this.currentSession.scopes],
      persistenceMode: this.currentSession.persistenceMode,
      warnings: [...this.currentSession.warnings],
      hasWorkflowScope: this.currentSession.hasWorkflowScope,
      hasPrivateRepoScope: this.currentSession.hasPrivateRepoScope
    };
  }

  createApiClient(): GitHubApiClient {
    return new GitHubApiClient({
      getToken: () => this.currentToken,
      apiBaseUrl: this.config.apiBaseUrl,
      fetchImpl: this.config.fetchImpl,
      onUnauthorized: () => {
        this.handleUnauthorized();
      }
    });
  }

  async restoreSession(): Promise<AuthSessionInfo> {
    const loaded = this.tokenStore.load();
    if (!loaded.record) {
      this.currentSession = {
        authenticated: false,
        user: null,
        method: null,
        scopes: [],
        persistenceMode: loaded.persistenceMode,
        warnings: loaded.warning ? [loaded.warning] : [],
        hasWorkflowScope: false,
        hasPrivateRepoScope: false
      };
      return this.getSessionInfo();
    }

    try {
      return await this.validateAndActivateToken(
        loaded.record.token,
        loaded.record.method,
        false,
        loaded.warning ? [loaded.warning] : []
      );
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 401) {
        this.handleUnauthorized();
      } else {
        logger.warn('Kayıtlı oturum doğrulanamadı.', err);
      }
      return this.getSessionInfo();
    }
  }

  async loginWithPat(rawToken: string): Promise<AuthSessionInfo> {
    const token = rawToken.trim();
    if (!token) {
      throw new GitHubApiError(
        'unauthorized',
        401,
        'Boş token',
        'Lütfen geçerli bir GitHub Personal Access Token girin.',
        'Classic PAT (repo + workflow) oluşturup yapıştırın.'
      );
    }

    const method: AuthMethod = token.startsWith('github_pat_') ? 'fine-grained-pat' : 'classic-pat';
    return this.validateAndActivateToken(token, method, true);
  }

  async startOAuthDeviceFlow(options: {
    includePrivate: boolean;
    needsWorkflow: boolean;
    onStatus?: (status: DeviceFlowPollStatus) => void;
  }): Promise<{
    device: DeviceFlowStartResult;
    completion: Promise<AuthSessionInfo>;
  }> {
    this.cancelDeviceFlow();
    const abortController = new AbortController();
    this.activeDeviceFlowAbort = abortController;

    const scope = buildOAuthScopeString(options.includePrivate, options.needsWorkflow);
    const device = await startDeviceFlow({
      clientId: this.config.clientId,
      scope,
      oauthBaseUrl: this.config.oauthBaseUrl,
      fetchImpl: this.config.fetchImpl,
      signal: abortController.signal
    });

    const completion = (async (): Promise<AuthSessionInfo> => {
      try {
        const tokenRes = await pollDeviceFlowToken({
          clientId: this.config.clientId,
          deviceCode: device.deviceCode,
          intervalSeconds: device.interval,
          expiresInSeconds: device.expiresIn,
          oauthBaseUrl: this.config.oauthBaseUrl,
          fetchImpl: this.config.fetchImpl,
          signal: abortController.signal,
          onStatus: options.onStatus
        });
        return await this.validateAndActivateToken(tokenRes.accessToken, 'device-flow', true);
      } finally {
        if (this.activeDeviceFlowAbort === abortController) {
          this.activeDeviceFlowAbort = null;
        }
      }
    })();

    return { device, completion };
  }

  cancelDeviceFlow(): void {
    if (this.activeDeviceFlowAbort) {
      this.activeDeviceFlowAbort.abort();
      this.activeDeviceFlowAbort = null;
    }
  }

  logout(): AuthSessionInfo {
    this.cancelDeviceFlow();
    this.currentToken = null;
    this.tokenStore.clear();
    this.currentSession = {
      authenticated: false,
      user: null,
      method: null,
      scopes: [],
      persistenceMode: this.tokenStore.getPersistenceMode(),
      warnings: [],
      hasWorkflowScope: false,
      hasPrivateRepoScope: false
    };
    return this.getSessionInfo();
  }

  handleUnauthorized(reason = 'GitHub token geçersiz veya iptal edilmiş (HTTP 401). Lütfen tekrar giriş yapın.'): void {
    this.currentToken = null;
    this.tokenStore.clear();
    this.currentSession = {
      authenticated: false,
      user: null,
      method: null,
      scopes: [],
      persistenceMode: this.tokenStore.getPersistenceMode(),
      warnings: [reason],
      hasWorkflowScope: false,
      hasPrivateRepoScope: false
    };
    for (const listener of this.onExpiredListeners) {
      listener(reason);
    }
  }

  private async validateAndActivateToken(
    token: string,
    method: AuthMethod,
    persist: boolean,
    extraWarnings: string[] = []
  ): Promise<AuthSessionInfo> {
    const previousToken = this.currentToken;
    this.currentToken = token;

    try {
      const client = this.createApiClient();
      const { user, scopes } = await client.getAuthenticatedUser();

      const warnings = [...extraWarnings];
      let persistenceMode = this.tokenStore.getPersistenceMode();

      if (persist) {
        const saved = this.tokenStore.save({
          token,
          method,
          savedAt: new Date().toISOString()
        });
        persistenceMode = saved.persistenceMode;
        if (saved.warning) {
          warnings.push(saved.warning);
        }
      }

      let hasWorkflowScope = scopes.includes('workflow');
      let hasPrivateRepoScope = scopes.includes('repo');

      if (method === 'fine-grained-pat') {
        // GitHub does not return x-oauth-scopes for fine-grained PATs.
        hasWorkflowScope = true;
        hasPrivateRepoScope = true;
        warnings.push(
          'Fine-grained PAT kullanıyorsunuz. GitHub fine-grained token izinlerini API başlığında döndürmediği için yeni repo oluşturma, workflow push, Pages ve Actions işlemlerinde hata alırsanız Classic PAT (repo + workflow) kullanmanız önerilir.'
        );
      } else {
        if (!scopes.includes('repo') && !scopes.includes('public_repo')) {
          warnings.push(
            'Token üzerinde "repo" veya "public_repo" kapsamı görünmüyor. Repo oluşturma ve kod yükleme işlemleri başarısız olabilir.'
          );
        }
        if (!scopes.includes('workflow')) {
          warnings.push(
            'Token üzerinde "workflow" kapsamı eksik. Build gerektiren projelerde .github/workflows/pages.yml yüklenemez.'
          );
        }
      }

      this.currentSession = {
        authenticated: true,
        user: mapUser(user),
        method,
        scopes,
        persistenceMode,
        warnings,
        hasWorkflowScope,
        hasPrivateRepoScope
      };

      return this.getSessionInfo();
    } catch (err) {
      this.currentToken = previousToken;
      throw err;
    }
  }
}

function mapUser(user: GitHubUser): NonNullable<AuthSessionInfo['user']> {
  return {
    login: user.login,
    name: user.name,
    avatarUrl: user.avatar_url,
    htmlUrl: user.html_url,
    planName: user.plan?.name ?? 'free'
  };
}
