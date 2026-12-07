import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerSecret } from '../security/logger';

export const ASKPASS_TOKEN_ENV = 'GH_UPLOADER_ASKPASS_TOKEN';

export interface GitAskPassContext {
  env: NodeJS.ProcessEnv;
  scriptPath: string;
  tempDir: string;
}

/**
 * Creates a short-lived GIT_ASKPASS helper script and passes the GitHub token
 * exclusively through a child-process environment variable (never CLI args,
 * never remote URL, never .git/config). Always cleans up in finally.
 */
export async function withGitAskPass<T>(
  token: string,
  fn: (ctx: GitAskPassContext) => Promise<T>
): Promise<T> {
  registerSecret(token);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-askpass-'));
  const isWindows = process.platform === 'win32';
  const scriptPath = path.join(tempDir, isWindows ? 'askpass.cmd' : 'askpass.sh');

  try {
    if (isWindows) {
      const cmdContent = [
        '@echo off',
        'setlocal EnableDelayedExpansion',
        'set "PROMPT_ARG=%~1"',
        'echo !PROMPT_ARG! | findstr /I "Username" >nul',
        'if !errorlevel!==0 (',
        '  echo x-access-token',
        ') else (',
        `  echo !${ASKPASS_TOKEN_ENV}!`,
        ')'
      ].join('\r\n');
      fs.writeFileSync(scriptPath, cmdContent, { encoding: 'utf8', mode: 0o700 });
    } else {
      const shContent = [
        '#!/bin/sh',
        'case "$1" in',
        '  *Username*|*username*) printf "%s\\n" "x-access-token" ;;',
        `  *) printf "%s\\n" "$${ASKPASS_TOKEN_ENV}" ;;`,
        'esac'
      ].join('\n');
      fs.writeFileSync(scriptPath, shContent, { encoding: 'utf8', mode: 0o700 });
      fs.chmodSync(scriptPath, 0o700);
    }

    // Forward slashes help MSYS/Git-for-Windows handle paths containing spaces
    const gitAskPassValue = isWindows ? scriptPath.replace(/\\/g, '/') : scriptPath;

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_ASKPASS: gitAskPassValue,
      SSH_ASKPASS: gitAskPassValue,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      [ASKPASS_TOKEN_ENV]: token
    };

    return await fn({ env, scriptPath, tempDir });
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}

/**
 * Strips any embedded username/password from an HTTPS Git remote URL.
 */
export function sanitizeRemoteUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.username = '';
  parsed.password = '';
  return parsed.toString();
}
