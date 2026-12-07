import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { GitRunner } from '../../src/main/git-service/git-runner';
import { inspectExistingGit, runPreflight } from '../../src/main/git-service/preflight';

describe('GitRunner and Preflight integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-git-service-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('initializes repo, renames master -> main, commits incrementally, and writes token-free remote', async () => {
    // Create repo on master first
    execFileSync('git', ['init', '-b', 'master'], { cwd: tmpDir });
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Hello</h1>');

    const runner = new GitRunner('system');
    const firstCommit = await runner.stageAndCommit(tmpDir, 'initial commit');
    expect(firstCommit.committed).toBe(true);
    expect(firstCommit.commitSha).toBeTruthy();

    const branch = await runner.ensureMainBranch(tmpDir);
    expect(branch).toBe('main');

    // Second commit with no changes should not commit
    const noChange = await runner.stageAndCommit(tmpDir, 'no-op');
    expect(noChange.committed).toBe(false);

    // Update file -> commits only change
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Updated</h1>');
    const secondCommit = await runner.stageAndCommit(tmpDir, 'update');
    expect(secondCommit.committed).toBe(true);
    expect(secondCommit.changedFilesCount).toBe(1);

    // Clean remote URL (no token in .git/config)
    const token = 'ghp_mustNeverBeInGitConfig1234567890';
    await runner.setCleanRemote(tmpDir, 'origin', `https://x-access-token:${token}@github.com/user/demo.git`);
    const gitConfig = fs.readFileSync(path.join(tmpDir, '.git', 'config'), 'utf8');
    expect(gitConfig).not.toContain(token);
    expect(gitConfig).toContain('https://github.com/user/demo.git');
  });

  it('handles Windows case-only rename with caseSafeRename', async () => {
    const runner = new GitRunner('system');
    await runner.initIfNeeded(tmpDir, 'main');
    fs.writeFileSync(path.join(tmpDir, 'Index.html'), '<h1>Case</h1>');
    await runner.stageAndCommit(tmpDir, 'add uppercase Index.html');

    await runner.caseSafeRename(tmpDir, 'Index.html', 'index.html');
    const entries = fs.readdirSync(tmpDir);
    expect(entries).toContain('index.html');
    expect(entries).not.toContain('Index.html');
  });

  it('works with isomorphic-git fallback engine', async () => {
    const runner = new GitRunner('isomorphic');
    await runner.initIfNeeded(tmpDir, 'main');
    fs.writeFileSync(path.join(tmpDir, 'hello.txt'), 'world');
    const res = await runner.stageAndCommit(tmpDir, 'iso commit');
    expect(res.committed).toBe(true);
    expect(res.commitSha).toBeTruthy();

    await runner.setCleanRemote(tmpDir, 'origin', 'https://github.com/user/iso-demo.git');
    const gitConfig = fs.readFileSync(path.join(tmpDir, '.git', 'config'), 'utf8');
    expect(gitConfig).toContain('https://github.com/user/iso-demo.git');

    // Inspect existing git repo using pure JS isomorphic-git (no system git binary needed)
    const info = await inspectExistingGit(tmpDir, { forceIsomorphic: true });
    expect(info.hasGitDir).toBe(true);
    expect(info.currentBranch).toBe('main');
    expect(info.commitCount).toBe(1);
    expect(info.remotes).toEqual([{ name: 'origin', url: 'https://github.com/user/iso-demo.git' }]);
    expect(info.recentCommits[0]?.message).toBe('iso commit');
  });

  it('reports 50MB warning and 100MB blocking file sizes in preflight (using custom thresholds)', async () => {
    fs.writeFileSync(path.join(tmpDir, 'medium.bin'), Buffer.alloc(600));
    fs.writeFileSync(path.join(tmpDir, 'huge.bin'), Buffer.alloc(1200));

    const report = await runPreflight(tmpDir, {
      projectKind: 'node',
      warnBytes: 500,
      blockBytes: 1000
    });

    expect(report.hasGitignore).toBe(false);
    expect(report.suggestedGitignore).toContain('node_modules/');
    expect(report.sizeWarnings.map((f) => f.filePath)).toEqual(['medium.bin']);
    expect(report.blockingLargeFiles.map((f) => f.filePath)).toEqual(['huge.bin']);
    expect(report.canProceedWithoutConfirmation).toBe(false);
  });
});
