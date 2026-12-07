import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import { sanitizeRemoteUrl, withGitAskPass } from './git-auth-env';
import { logger, maskSecrets } from '../security/logger';
import { listCommitEligibleFiles } from './secret-scanner';

const execFileAsync = promisify(execFile);

export type GitEngineMode = 'auto' | 'system' | 'isomorphic';

export interface GitCommitResult {
  committed: boolean;
  commitSha?: string;
  changedFilesCount: number;
}

export interface GitPushResult {
  ok: boolean;
  conflict: boolean;
  engine: 'system' | 'isomorphic';
  message: string;
  conflictOptions?: string[];
}

export class GitRunner {
  private systemGitAvailable: boolean | null = null;

  constructor(private readonly engineMode: GitEngineMode = 'auto') {}

  async resolveEngine(): Promise<'system' | 'isomorphic'> {
    if (this.engineMode === 'isomorphic') return 'isomorphic';
    if (this.engineMode === 'system') return 'system';
    if (this.systemGitAvailable !== null) {
      return this.systemGitAvailable ? 'system' : 'isomorphic';
    }
    try {
      await execFileAsync('git', ['--version']);
      this.systemGitAvailable = true;
      return 'system';
    } catch {
      this.systemGitAvailable = false;
      logger.warn('Sistem git bulunamadı; isomorphic-git yedek motoru kullanılacak.');
      return 'isomorphic';
    }
  }

  async initIfNeeded(projectDir: string, defaultBranch = 'main'): Promise<void> {
    if (fs.existsSync(path.join(projectDir, '.git'))) {
      return;
    }
    const engine = await this.resolveEngine();
    if (engine === 'system') {
      try {
        await this.runSystemGit(projectDir, ['init', '-b', defaultBranch]);
      } catch {
        await this.runSystemGit(projectDir, ['init']);
        await this.runSystemGit(projectDir, ['symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`]);
      }
    } else {
      await git.init({ fs, dir: projectDir, defaultBranch });
    }
  }

  async ensureMainBranch(projectDir: string): Promise<string> {
    const engine = await this.resolveEngine();
    if (engine === 'system') {
      const current = (await this.trySystemGit(projectDir, ['symbolic-ref', '--short', 'HEAD'])) || '';
      if (current === 'master') {
        const mainExists = Boolean(await this.trySystemGit(projectDir, ['rev-parse', '--verify', 'refs/heads/main']));
        if (!mainExists) {
          const hasCommits = Boolean(await this.trySystemGit(projectDir, ['rev-parse', '--verify', 'HEAD']));
          if (hasCommits) {
            await this.runSystemGit(projectDir, ['branch', '-m', 'master', 'main']);
          } else {
            await this.runSystemGit(projectDir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
          }
          return 'main';
        }
      }
      return current || 'main';
    }

    const current = (await git.currentBranch({ fs, dir: projectDir, fullname: false })) || 'main';
    if (current === 'master') {
      const branches = await git.listBranches({ fs, dir: projectDir });
      if (!branches.includes('main')) {
        if (branches.includes('master')) {
          await git.renameBranch({ fs, dir: projectDir, oldref: 'master', ref: 'main', checkout: true });
        } else {
          await git.branch({ fs, dir: projectDir, ref: 'main', checkout: true });
        }
        return 'main';
      }
    }
    return current;
  }

  /**
   * Handles Windows core.ignorecase=true case-only renames (e.g. Index.html -> index.html)
   * using a two-step git mv.
   */
  async caseSafeRename(projectDir: string, oldRelPath: string, newRelPath: string): Promise<void> {
    const engine = await this.resolveEngine();
    const tmpRelPath = `${oldRelPath}.__case_tmp_${Date.now()}__`;

    if (engine === 'system' && fs.existsSync(path.join(projectDir, '.git'))) {
      const isTracked = Boolean(await this.trySystemGit(projectDir, ['ls-files', '--error-unmatch', oldRelPath]));
      if (isTracked) {
        await this.runSystemGit(projectDir, ['mv', oldRelPath, tmpRelPath]);
        await this.runSystemGit(projectDir, ['mv', tmpRelPath, newRelPath]);
        return;
      }
    }

    const oldFull = path.join(projectDir, oldRelPath);
    const tmpFull = path.join(projectDir, tmpRelPath);
    const newFull = path.join(projectDir, newRelPath);
    fs.renameSync(oldFull, tmpFull);
    fs.renameSync(tmpFull, newFull);
  }

  async setCleanRemote(projectDir: string, remoteName: string, rawHttpsUrl: string): Promise<string> {
    const cleanUrl = sanitizeRemoteUrl(rawHttpsUrl);
    const engine = await this.resolveEngine();

    if (engine === 'system') {
      const existing = await this.trySystemGit(projectDir, ['remote', 'get-url', remoteName]);
      if (existing) {
        await this.runSystemGit(projectDir, ['remote', 'set-url', remoteName, cleanUrl]);
      } else {
        await this.runSystemGit(projectDir, ['remote', 'add', remoteName, cleanUrl]);
      }
    } else {
      await git.addRemote({ fs, dir: projectDir, remote: remoteName, url: cleanUrl, force: true });
    }

    return cleanUrl;
  }

  async stageAndCommit(
    projectDir: string,
    message: string,
    author: { name: string; email: string } = {
      name: 'GitHub Proje Yukleyici',
      email: 'noreply@users.noreply.github.com'
    }
  ): Promise<GitCommitResult> {
    const engine = await this.resolveEngine();

    if (engine === 'system') {
      await this.runSystemGit(projectDir, ['add', '-A']);
      const statusOut = await this.runSystemGit(projectDir, ['status', '--porcelain']);
      const changedLines = statusOut
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      if (changedLines.length === 0) {
        return { committed: false, changedFilesCount: 0 };
      }

      // Ensure local user.name/email exist for commit without modifying global git config
      const existingName = await this.trySystemGit(projectDir, ['config', 'user.name']);
      const existingEmail = await this.trySystemGit(projectDir, ['config', 'user.email']);
      if (!existingName) {
        await this.runSystemGit(projectDir, ['config', 'user.name', author.name]);
      }
      if (!existingEmail) {
        await this.runSystemGit(projectDir, ['config', 'user.email', author.email]);
      }

      await this.runSystemGit(projectDir, ['commit', '-m', message]);
      const sha = await this.runSystemGit(projectDir, ['rev-parse', 'HEAD']);
      return { committed: true, commitSha: sha, changedFilesCount: changedLines.length };
    }

    // isomorphic-git incremental staging
    const files = listCommitEligibleFiles(projectDir);
    const matrix = await git.statusMatrix({ fs, dir: projectDir });
    const trackedPaths = new Set<string>();
    let changedCount = 0;

    for (const [filepath, headStatus, workdirStatus, stageStatus] of matrix) {
      trackedPaths.add(filepath);
      if (headStatus === 1 && workdirStatus === 0) {
        await git.remove({ fs, dir: projectDir, filepath });
        changedCount++;
      } else if (workdirStatus !== headStatus || stageStatus !== workdirStatus) {
        if (files.includes(filepath)) {
          await git.add({ fs, dir: projectDir, filepath });
          changedCount++;
        }
      }
    }

    for (const relPath of files) {
      if (!trackedPaths.has(relPath)) {
        await git.add({ fs, dir: projectDir, filepath: relPath });
        changedCount++;
      }
    }

    if (changedCount === 0) {
      return { committed: false, changedFilesCount: 0 };
    }

    const sha = await git.commit({
      fs,
      dir: projectDir,
      message,
      author
    });
    return { committed: true, commitSha: sha, changedFilesCount: changedCount };
  }

  async push(
    projectDir: string,
    options: {
      remote: string;
      branch: string;
      token: string;
      signal?: AbortSignal;
      onProgress?: (msg: string) => void;
    }
  ): Promise<GitPushResult> {
    const engine = await this.resolveEngine();

    if (engine === 'system') {
      return withGitAskPass(options.token, async ({ env }) => {
        // NEVER use --force or pass token in CLI args (-c ...)
        const result = await this.spawnSystemGit(
          projectDir,
          ['push', '-u', options.remote, options.branch],
          env,
          options.signal,
          options.onProgress
        );

        if (result.exitCode === 0) {
          return {
            ok: true,
            conflict: false,
            engine: 'system',
            message: `Kod başarıyla ${options.remote}/${options.branch} dalına gönderildi.`
          };
        }

        const combined = maskSecrets(`${result.stdout}\n${result.stderr}`);
        const isConflict =
          /non-fast-forward|fetch first|rejected|failed to push some refs/i.test(combined);

        if (isConflict) {
          return {
            ok: false,
            conflict: true,
            engine: 'system',
            message:
              'Uzak repoda yerelinizde olmayan yeni commitler var. Güvenlik gereği zorla gönderim (force push) yapılmadı.',
            conflictOptions: [
              'Önce uzak değişiklikleri çekip birleştirin (git pull --rebase)',
              'Değişiklikleri yeni bir dala gönderin',
              'İşlemi iptal edin'
            ]
          };
        }

        if (/refusing to allow.*without `workflow` scope/i.test(combined)) {
          throw new Error(
            'GitHub, .github/workflows/ dosyasını push etmeyi reddetti: token üzerinde "workflow" izni eksik.'
          );
        }

        throw new Error(`Git push başarısız oldu: ${combined.trim()}`);
      });
    }

    // isomorphic-git fallback (never force push, token kept only in memory via onAuth)
    try {
      const pushRes = await git.push({
        fs,
        http,
        dir: projectDir,
        remote: options.remote,
        ref: options.branch,
        force: false,
        onAuth: () => ({ username: 'x-access-token', password: options.token }),
        onMessage: (msg) => options.onProgress?.(maskSecrets(msg))
      });

      if (!pushRes.ok) {
        return {
          ok: false,
          conflict: true,
          engine: 'isomorphic',
          message:
            'Uzak repo ile dal çakışması oluştu. Zorla gönderim (force push) yapılmadı.',
          conflictOptions: [
            'Önce uzak değişiklikleri çekin',
            'Yeni bir dala gönderin',
            'İşlemi iptal edin'
          ]
        };
      }

      return {
        ok: true,
        conflict: false,
        engine: 'isomorphic',
        message: `Kod başarıyla ${options.remote}/${options.branch} dalına gönderildi (isomorphic-git).`
      };
    } catch (err) {
      const msg = err instanceof Error ? maskSecrets(err.message) : 'Bilinmeyen push hatası';
      if (/non-fast-forward|rejected|conflict/i.test(msg)) {
        return {
          ok: false,
          conflict: true,
          engine: 'isomorphic',
          message: 'Uzak repo ile dal çakışması oluştu. Zorla gönderim (force push) yapılmadı.'
        };
      }
      throw new Error(`Git push başarısız oldu (isomorphic-git): ${msg}`);
    }
  }

  private async runSystemGit(cwd: string, args: string[]): Promise<string> {
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 10 * 1024 * 1024 });
    return stdout.trim();
  }

  private async trySystemGit(cwd: string, args: string[]): Promise<string | null> {
    try {
      return await this.runSystemGit(cwd, args);
    } catch {
      return null;
    }
  }

  private spawnSystemGit(
    cwd: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    signal?: AbortSignal,
    onProgress?: (msg: string) => void
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Git işlemi kullanıcı tarafından iptal edildi.'));
        return;
      }

      const child = spawn('git', args, { cwd, env, windowsHide: true });
      let stdout = '';
      let stderr = '';

      const onAbort = (): void => {
        child.kill();
        reject(new Error('Git işlemi kullanıcı tarafından iptal edildi.'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        onProgress?.(maskSecrets(text.trim()));
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        onProgress?.(maskSecrets(text.trim()));
      });

      child.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    });
  }
}
