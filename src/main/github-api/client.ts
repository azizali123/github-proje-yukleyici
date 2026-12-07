import { logger, maskSecrets } from '../security/logger';
import { GitHubApiError, translateGitHubApiError } from './error-translator';

export interface GitHubUser {
  login: string;
  id: number;
  avatar_url: string;
  name: string | null;
  html_url: string;
  plan?: {
    name?: string;
  };
}

export interface GitHubOrg {
  login: string;
  id: number;
  avatar_url: string;
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  html_url: string;
  clone_url: string;
  default_branch: string;
  homepage: string | null;
  description: string | null;
  has_pages?: boolean;
  owner: {
    login: string;
  };
}

export interface GitHubPagesInfo {
  url?: string;
  status: 'built' | 'building' | 'errored' | null;
  cname?: string | null;
  html_url?: string;
  build_type?: 'legacy' | 'workflow';
  source?: {
    branch: string;
    path: string;
  };
}

export interface GitHubWorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  head_branch: string;
  created_at: string;
  path?: string;
}

export interface GitHubDeployment {
  id: number;
  environment: string;
  created_at: string;
}

export interface GitHubDeploymentStatus {
  id: number;
  state: 'error' | 'failure' | 'inactive' | 'in_progress' | 'queued' | 'pending' | 'success';
  environment_url?: string;
  description?: string;
  created_at: string;
}

export interface GitHubActionsPermissions {
  enabled: boolean;
  allowed_actions?: string;
}

export interface GitHubClientOptions {
  getToken: () => string | null;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  onUnauthorized?: () => void;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  maxRetries?: number;
}

const DEFAULT_API_BASE = 'https://api.github.com';

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('İşlem iptal edildi.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('İşlem iptal edildi.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function resolveSafeApiBaseUrl(envOverride?: string, isTestMode = false): string {
  if (!isTestMode || !envOverride) {
    return DEFAULT_API_BASE;
  }
  try {
    const parsed = new URL(envOverride);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // fallback to default
  }
  return DEFAULT_API_BASE;
}

export class GitHubApiClient {
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly maxRetries: number;

  constructor(private readonly options: GitHubClientOptions) {
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    this.fetchFn = options.fetchImpl ?? fetch;
    this.sleepFn = options.sleepImpl ?? defaultSleep;
    this.maxRetries = options.maxRetries ?? 3;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    endpoint: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<{ data: T; headers: Headers; status: number }> {
    const token = this.options.getToken();
    if (!token) {
      throw new GitHubApiError(
        'unauthorized',
        401,
        'Oturum bulunamadı',
        'GitHub işlemi için geçerli bir oturum gerekiyor.',
        'Lütfen GitHub hesabınızla giriş yapın.'
      );
    }

    const url = `${this.apiBaseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (signal?.aborted) {
        throw new Error('İstek kullanıcı tarafından iptal edildi.');
      }

      try {
        const response = await this.fetchFn(url, {
          method,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'GitHub-Proje-Yukleyici',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal
        });

        const text = response.status === 204 ? '' : await response.text();
        let json: unknown;
        if (text) {
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
        }

        if (response.ok) {
          return { data: json as T, headers: response.headers, status: response.status };
        }

        const apiError = translateGitHubApiError({
          status: response.status,
          endpoint,
          responseText: text,
          responseJson: json as { message?: string; errors?: Array<{ message?: string }> } | undefined,
          headers: response.headers
        });

        if (response.status === 401) {
          this.options.onUnauthorized?.();
          throw apiError;
        }

        const isRetryable =
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504 ||
          (apiError.code === 'rate_limited' &&
            apiError.retryAfterSeconds !== undefined &&
            apiError.retryAfterSeconds <= 10);

        if (isRetryable && attempt < this.maxRetries) {
          const waitMs =
            apiError.retryAfterSeconds !== undefined
              ? apiError.retryAfterSeconds * 1000
              : Math.min(4000, 500 * Math.pow(2, attempt - 1));
          logger.warn(`GitHub API ${method} ${endpoint} yeniden deneniyor (${attempt}/${this.maxRetries})...`);
          await this.sleepFn(waitMs, signal);
          continue;
        }

        throw apiError;
      } catch (err) {
        if (err instanceof GitHubApiError) {
          throw err;
        }
        if (signal?.aborted) {
          throw new Error('İstek kullanıcı tarafından iptal edildi.');
        }

        lastError = err;
        if (attempt < this.maxRetries) {
          const waitMs = Math.min(3000, 400 * Math.pow(2, attempt - 1));
          logger.warn(`Ağ hatası (${method} ${endpoint}), yeniden deneniyor (${attempt}/${this.maxRetries})`);
          await this.sleepFn(waitMs, signal);
          continue;
        }
      }
    }

    const msg = lastError instanceof Error ? maskSecrets(lastError.message) : 'Ağ bağlantısı kurulamadı.';
    throw new GitHubApiError(
      'network_error',
      0,
      'GitHub bağlantı hatası',
      `GitHub sunucularına ulaşılamadı: ${msg}`,
      'İnternet bağlantınızı, güvenlik duvarını veya vekil sunucu (proxy) ayarlarınızı kontrol edin.'
    );
  }

  async getAuthenticatedUser(signal?: AbortSignal): Promise<{
    user: GitHubUser;
    scopes: string[];
  }> {
    const { data, headers } = await this.request<GitHubUser>('GET', '/user', undefined, signal);
    const scopeHeader = headers.get('x-oauth-scopes') ?? '';
    const scopes = scopeHeader
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { user: data, scopes };
  }

  async listOrganizations(signal?: AbortSignal): Promise<GitHubOrg[]> {
    const { data } = await this.request<GitHubOrg[]>('GET', '/user/orgs?per_page=100', undefined, signal);
    return data ?? [];
  }

  async listUserRepos(signal?: AbortSignal): Promise<GitHubRepo[]> {
    const { data } = await this.request<GitHubRepo[]>(
      'GET',
      '/user/repos?sort=updated&per_page=100',
      undefined,
      signal
    );
    return data ?? [];
  }

  async getRepo(owner: string, repo: string, signal?: AbortSignal): Promise<GitHubRepo | null> {
    try {
      const { data } = await this.request<GitHubRepo>(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        undefined,
        signal
      );
      return data;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async createUserRepo(
    payload: { name: string; description?: string; private: boolean; auto_init?: boolean },
    signal?: AbortSignal
  ): Promise<GitHubRepo> {
    const { data } = await this.request<GitHubRepo>('POST', '/user/repos', payload, signal);
    return data;
  }

  async createOrgRepo(
    org: string,
    payload: { name: string; description?: string; private: boolean; auto_init?: boolean },
    signal?: AbortSignal
  ): Promise<GitHubRepo> {
    const { data } = await this.request<GitHubRepo>(
      'POST',
      `/orgs/${encodeURIComponent(org)}/repos`,
      payload,
      signal
    );
    return data;
  }

  async updateRepoHomepage(
    owner: string,
    repo: string,
    homepage: string,
    signal?: AbortSignal
  ): Promise<GitHubRepo> {
    const { data } = await this.request<GitHubRepo>(
      'PATCH',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      { homepage },
      signal
    );
    return data;
  }

  async getActionsPermissions(
    owner: string,
    repo: string,
    signal?: AbortSignal
  ): Promise<GitHubActionsPermissions> {
    const { data } = await this.request<GitHubActionsPermissions>(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/permissions`,
      undefined,
      signal
    );
    return data;
  }

  async getPages(owner: string, repo: string, signal?: AbortSignal): Promise<GitHubPagesInfo | null> {
    try {
      const { data } = await this.request<GitHubPagesInfo>(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pages`,
        undefined,
        signal
      );
      return data;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async enablePages(
    owner: string,
    repo: string,
    body: { build_type: 'workflow' } | { source: { branch: string; path: '/' | '/docs' } },
    signal?: AbortSignal
  ): Promise<GitHubPagesInfo> {
    const { data } = await this.request<GitHubPagesInfo>(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pages`,
      body,
      signal
    );
    return data;
  }

  async updatePages(
    owner: string,
    repo: string,
    body: { build_type?: 'legacy' | 'workflow'; source?: { branch: string; path: '/' | '/docs' } },
    signal?: AbortSignal
  ): Promise<void> {
    await this.request<void>(
      'PUT',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pages`,
      body,
      signal
    );
  }

  async listWorkflowRuns(
    owner: string,
    repo: string,
    signal?: AbortSignal
  ): Promise<GitHubWorkflowRun[]> {
    const { data } = await this.request<{ workflow_runs?: GitHubWorkflowRun[] }>(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=20`,
      undefined,
      signal
    );
    return data?.workflow_runs ?? [];
  }

  async rerunWorkflow(owner: string, repo: string, runId: number, signal?: AbortSignal): Promise<void> {
    await this.request<void>(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/rerun`,
      undefined,
      signal
    );
  }

  async dispatchWorkflow(
    owner: string,
    repo: string,
    workflowFile: string,
    ref: string,
    signal?: AbortSignal
  ): Promise<void> {
    await this.request<void>(
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
      { ref },
      signal
    );
  }

  async listDeployments(
    owner: string,
    repo: string,
    environment = 'github-pages',
    signal?: AbortSignal
  ): Promise<GitHubDeployment[]> {
    const { data } = await this.request<GitHubDeployment[]>(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/deployments?environment=${encodeURIComponent(environment)}&per_page=10`,
      undefined,
      signal
    );
    return data ?? [];
  }

  async listDeploymentStatuses(
    owner: string,
    repo: string,
    deploymentId: number,
    signal?: AbortSignal
  ): Promise<GitHubDeploymentStatus[]> {
    const { data } = await this.request<GitHubDeploymentStatus[]>(
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/deployments/${deploymentId}/statuses?per_page=10`,
      undefined,
      signal
    );
    return data ?? [];
  }

  async getFileContent(
    owner: string,
    repo: string,
    filePath: string,
    ref?: string,
    signal?: AbortSignal
  ): Promise<{ sha: string; contentText: string } | null> {
    const encodedPath = filePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    try {
      const { data } = await this.request<{
        sha: string;
        content?: string;
        encoding?: string;
      }>(
        'GET',
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${query}`,
        undefined,
        signal
      );
      const rawContent = data.content ? data.content.replace(/\n/g, '') : '';
      const contentText =
        data.encoding === 'base64' ? Buffer.from(rawContent, 'base64').toString('utf8') : rawContent;
      return { sha: data.sha, contentText };
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async putFileContent(
    owner: string,
    repo: string,
    filePath: string,
    payload: { message: string; contentText: string; sha?: string; branch?: string },
    signal?: AbortSignal
  ): Promise<{ commitSha: string; htmlUrl?: string }> {
    const encodedPath = filePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const body: Record<string, string> = {
      message: payload.message,
      content: Buffer.from(payload.contentText, 'utf8').toString('base64')
    };
    if (payload.sha) body.sha = payload.sha;
    if (payload.branch) body.branch = payload.branch;

    const { data } = await this.request<{
      commit?: { sha?: string };
      content?: { html_url?: string };
    }>(
      'PUT',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
      body,
      signal
    );

    return {
      commitSha: data?.commit?.sha ?? '',
      htmlUrl: data?.content?.html_url
    };
  }
}
