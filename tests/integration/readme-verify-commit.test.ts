import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { http as mswHttp, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { GitHubApiClient } from '../../src/main/github-api/client';
import { ProjectsStore, SavedProjectRecord } from '../../src/main/store/projects-store';
import { verifyAndCommitWebLink } from '../../src/main/pages-service/verify-and-commit-readme';

const mswServer = setupServer();

beforeAll(() => mswServer.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => mswServer.resetHandlers());
afterAll(() => mswServer.close());

describe('verifyAndCommitWebLink integration', () => {
  it('verifies live site, commits clickable URL to README.md via GitHub API, and syncs local README', async () => {
    const pagesSrv = http.createServer((req, res) => {
      const p = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (p === '/dino-run-game/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h1>DinoRun</h1></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('404');
    });
    await new Promise<void>((resolve) => pagesSrv.listen(0, '127.0.0.1', () => resolve()));
    const pagesUrl = `http://127.0.0.1:${(pagesSrv.address() as AddressInfo).port}/dino-run-game/`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-readme-commit-'));
    const localRepoDir = path.join(tmpDir, 'dino-run-game');
    fs.mkdirSync(localRepoDir, { recursive: true });

    const originalReadme = [
      '# 🦖 DinoRun',
      '',
      '---',
      '',
      '## ✨ Öne Çıkan Özellikler',
      '',
      '### 🎮 Oyun Özellikleri'
    ].join('\n');

    let committedContent: string | null = null;
    let homepagePatched = false;

    mswServer.use(
      mswHttp.get('https://api.github.com/repos/meteorolojitest/dino-run-game/pages', () =>
        HttpResponse.json({ status: 'built', build_type: 'legacy', html_url: pagesUrl })
      ),
      mswHttp.patch('https://api.github.com/repos/meteorolojitest/dino-run-game', () => {
        homepagePatched = true;
        return HttpResponse.json({ id: 1, homepage: pagesUrl });
      }),
      mswHttp.get('https://api.github.com/repos/meteorolojitest/dino-run-game/contents/README.md', () =>
        HttpResponse.json({
          path: 'README.md',
          sha: 'abc123sha',
          encoding: 'base64',
          content: Buffer.from(originalReadme, 'utf8').toString('base64')
        })
      ),
      mswHttp.put('https://api.github.com/repos/meteorolojitest/dino-run-game/contents/README.md', async ({ request }) => {
        const body = (await request.json()) as { content: string; sha?: string; message: string };
        expect(body.sha).toBe('abc123sha');
        committedContent = Buffer.from(body.content, 'base64').toString('utf8');
        return HttpResponse.json({
          commit: { sha: 'newcommit999' },
          content: { html_url: 'https://github.com/meteorolojitest/dino-run-game/blob/main/README.md' }
        });
      })
    );

    const store = new ProjectsStore(path.join(tmpDir, 'projects.json'));
    const initial: SavedProjectRecord = {
      id: 'meteorolojitest/dino-run-game',
      owner: 'meteorolojitest',
      repo: 'dino-run-game',
      localPath: localRepoDir,
      visibility: 'public',
      lastUploadedAt: new Date().toISOString(),
      repoUrl: 'https://github.com/meteorolojitest/dino-run-game',
      pagesUrl,
      pagesStatus: 'building',
      brokenAssets: [],
      warnings: [],
      strategy: 'branch'
    };
    store.upsertProject(initial);

    const client = new GitHubApiClient({
      getToken: () => 'ghp_testtoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });

    try {
      const updated = await verifyAndCommitWebLink({
        project: initial,
        client,
        projectsStore: store,
        commitToReadme: true,
        backoffMs: [10],
        maxWaitMs: 3000
      });

      expect(homepagePatched).toBe(true);
      expect(updated.pagesStatus).toBe('live');
      expect(updated.verifiedWebUrl).toBe(pagesUrl);
      expect(updated.readmeLinkCommitted).toBe(true);
      expect(updated.readmeCommitSha).toBe('newcommit999');
      expect(committedContent).toContain(`## ✨ Öne Çıkan Özellikler\n\n[${pagesUrl}](${pagesUrl})\n\n### 🎮 Oyun Özellikleri`);

      // Local README.md synced too
      const localReadme = fs.readFileSync(path.join(localRepoDir, 'README.md'), 'utf8');
      expect(localReadme).toContain(`[${pagesUrl}](${pagesUrl})`);
    } finally {
      await new Promise<void>((resolve) => pagesSrv.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does NOT commit to README.md when live site returns 404', async () => {
    const pagesSrv = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end("There isn't a GitHub Pages site here.");
    });
    await new Promise<void>((resolve) => pagesSrv.listen(0, '127.0.0.1', () => resolve()));
    const pagesUrl = `http://127.0.0.1:${(pagesSrv.address() as AddressInfo).port}/broken/`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-readme-404-'));
    let putCalled = false;

    mswServer.use(
      mswHttp.get('https://api.github.com/repos/u/broken/pages', () =>
        HttpResponse.json({ status: 'built', build_type: 'legacy', html_url: pagesUrl })
      ),
      mswHttp.put('https://api.github.com/repos/u/broken/contents/README.md', () => {
        putCalled = true;
        return HttpResponse.json({ commit: { sha: 'never' } });
      })
    );

    const store = new ProjectsStore(path.join(tmpDir, 'projects.json'));
    const initial: SavedProjectRecord = {
      id: 'u/broken',
      owner: 'u',
      repo: 'broken',
      localPath: tmpDir,
      visibility: 'public',
      lastUploadedAt: new Date().toISOString(),
      repoUrl: 'https://github.com/u/broken',
      pagesUrl,
      pagesStatus: 'unverified',
      brokenAssets: [],
      warnings: [],
      strategy: 'branch'
    };
    store.upsertProject(initial);

    const client = new GitHubApiClient({
      getToken: () => 'ghp_testtoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });

    try {
      const updated = await verifyAndCommitWebLink({
        project: initial,
        client,
        projectsStore: store,
        commitToReadme: true,
        backoffMs: [10],
        maxWaitMs: 30
      });

      expect(updated.pagesStatus).toBe('unverified');
      expect(updated.readmeLinkCommitted).toBe(false);
      expect(putCalled).toBe(false);
    } finally {
      await new Promise<void>((resolve) => pagesSrv.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
