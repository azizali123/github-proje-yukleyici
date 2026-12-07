import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  withGitAskPass,
  sanitizeRemoteUrl,
  ASKPASS_TOKEN_ENV
} from '../../src/main/git-service/git-auth-env';

describe('git-auth-env (GIT_ASKPASS isolation)', () => {
  it('provides username and token via env-backed askpass script and cleans up afterward', async () => {
    const token = 'ghp_askpassTestSecret1234567890abcdef';
    let capturedScriptPath = '';
    let capturedTempDir = '';

    await withGitAskPass(token, async ({ env, scriptPath, tempDir }) => {
      capturedScriptPath = scriptPath;
      capturedTempDir = tempDir;

      expect(fs.existsSync(scriptPath)).toBe(true);
      expect(env[ASKPASS_TOKEN_ENV]).toBe(token);
      expect(env.GIT_TERMINAL_PROMPT).toBe('0');

      // Script itself must NOT contain the plaintext token
      const scriptBody = fs.readFileSync(scriptPath, 'utf8');
      expect(scriptBody).not.toContain(token);

      // Actually execute the askpass script on Windows/POSIX
      const isWin = process.platform === 'win32';
      const userOut = isWin
        ? execFileSync('cmd.exe', ['/c', scriptPath, "Username for 'https://github.com':"], {
            env,
            encoding: 'utf8'
          }).trim()
        : execFileSync(scriptPath, ["Username for 'https://github.com':"], {
            env,
            encoding: 'utf8'
          }).trim();

      const passOut = isWin
        ? execFileSync('cmd.exe', ['/c', scriptPath, "Password for 'https://x-access-token@github.com':"], {
            env,
            encoding: 'utf8'
          }).trim()
        : execFileSync(scriptPath, ["Password for 'https://x-access-token@github.com':"], {
            env,
            encoding: 'utf8'
          }).trim();

      expect(userOut).toBe('x-access-token');
      expect(passOut).toBe(token);
    });

    expect(fs.existsSync(capturedScriptPath)).toBe(false);
    expect(fs.existsSync(capturedTempDir)).toBe(false);
  });

  it('strips embedded credentials from remote URLs', () => {
    const dirty = 'https://x-access-token:ghp_secret@github.com/octocat/repo.git';
    expect(sanitizeRemoteUrl(dirty)).toBe('https://github.com/octocat/repo.git');
  });
});
