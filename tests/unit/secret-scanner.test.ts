import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanSecrets } from '../../src/main/git-service/secret-scanner';

describe('scanSecrets (working tree + git history)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-secret-scan-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('ignores files excluded by .gitignore while catching commit-eligible secrets', async () => {
    const rawAwsKey = 'AKIAIOSFODNN7EXAMPLE';
    const rawGhToken = 'ghp_1234567890abcdefghijklmnopQRSTUV';

    fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'ignored.env\nignored-dir/\n');
    fs.writeFileSync(path.join(tmpDir, 'ignored.env'), `GITHUB_TOKEN=${rawGhToken}\n`);
    fs.mkdirSync(path.join(tmpDir, 'ignored-dir'));
    fs.writeFileSync(path.join(tmpDir, 'ignored-dir', 'secret.pem'), '-----BEGIN PRIVATE KEY-----\n');

    // Commit-eligible files
    fs.writeFileSync(path.join(tmpDir, '.env'), 'PORT=3000\n');
    fs.writeFileSync(path.join(tmpDir, 'config.ts'), `export const key = "${rawAwsKey}";\n`);
    fs.writeFileSync(path.join(tmpDir, '.env.example'), 'API_KEY=your_api_key_placeholder\n');

    const res = await scanSecrets({ projectDir: tmpDir, includeGitHistory: false });
    expect(res.hasFindings).toBe(true);

    const files = res.findings.map((f) => f.filePath);
    expect(files).not.toContain('ignored.env');
    expect(files).not.toContain('ignored-dir/secret.pem');
    expect(files).not.toContain('.env.example');
    expect(files).toContain('.env');
    expect(files).toContain('config.ts');

    // Ensure raw secret value is NEVER leaked in maskedPreview
    for (const f of res.findings) {
      expect(f.maskedPreview).not.toContain(rawAwsKey);
      expect(f.maskedPreview).not.toContain(rawGhToken);
    }
  });

  it('detects secrets committed in git history even after deletion from working tree', async () => {
    const leakedToken = 'ghp_deletedFromHeadButInHistory123456';
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmpDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir });

    fs.writeFileSync(path.join(tmpDir, 'leak.txt'), `TOKEN=${leakedToken}\n`);
    execFileSync('git', ['add', 'leak.txt'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'add leak'], { cwd: tmpDir });

    // Remove the file in a subsequent commit
    fs.unlinkSync(path.join(tmpDir, 'leak.txt'));
    execFileSync('git', ['add', '-A'], { cwd: tmpDir });
    execFileSync('git', ['commit', '-m', 'remove leak'], { cwd: tmpDir });

    const res = await scanSecrets({ projectDir: tmpDir, includeGitHistory: true });
    expect(res.scannedGitHistory).toBe(true);
    expect(res.hasFindings).toBe(true);
    const historyFinding = res.findings.find((f) => f.source === 'git-history');
    expect(historyFinding).toBeDefined();
    expect(historyFinding?.filePath).toBe('leak.txt');
    expect(historyFinding?.maskedPreview).not.toContain(leakedToken);

    // Zero-system-git mode (pure JS isomorphic-git fallback) must also detect it
    const isoRes = await scanSecrets({
      projectDir: tmpDir,
      includeGitHistory: true,
      forceIsomorphic: true
    });
    expect(isoRes.scannedGitHistory).toBe(true);
    expect(isoRes.hasFindings).toBe(true);
    const isoFinding = isoRes.findings.find((f) => f.source === 'git-history' && f.filePath === 'leak.txt');
    expect(isoFinding).toBeDefined();
    expect(isoFinding?.maskedPreview).not.toContain(leakedToken);
  });
});
