import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { http as mswHttp, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { GitHubApiClient } from '../../src/main/github-api/client';
import { GitRunner } from '../../src/main/git-service/git-runner';
import { ProjectsStore } from '../../src/main/store/projects-store';
import { executeUploadJob } from '../../src/main/verifier/upload-orchestrator';

const mswServer = setupServer();

beforeAll(() => mswServer.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => mswServer.resetHandlers());
afterAll(() => mswServer.close());

describe('Upload orchestrator integration (MSW mocked GitHub API)', () => {
  it('handles workflow Pages empty-repo 422 fallback -> push -> enable -> rerun -> verify -> homepage PATCH', async () => {
    // Local mock Pages site server
    const pagesSrv = http.createServer((req, res) => {
      const p = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (p === '/demo-vite/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>Live Vite</h1></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('404');
    });
    await new Promise<void>((resolve) => pagesSrv.listen(0, '127.0.0.1', () => resolve()));
    const { port: pagesPort } = pagesSrv.address() as AddressInfo;
    const liveUrl = `http://127.0.0.1:${pagesPort}/demo-vite/`;

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-flow-'));
    const projectDir = path.join(tmpDir, 'proj');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, 'package.json'),
      JSON.stringify({ scripts: { build: 'vite build' }, devDependencies: { vite: '^6.0.0' } })
    );

    let pagesEnableCalls = 0;
    let rerunCalled = false;
    let homepagePatchedTo: string | null = null;
    let pagesEnabled = false;

    mswServer.use(
      mswHttp.get('https://api.github.com/repos/octocat/demo-vite', () =>
        HttpResponse.json({ message: 'Not Found' }, { status: 404 })
      ),
      mswHttp.post('https://api.github.com/user/repos', () =>
        HttpResponse.json(
          {
            id: 101,
            name: 'demo-vite',
            full_name: 'octocat/demo-vite',
            private: false,
            html_url: 'https://github.com/octocat/demo-vite',
            clone_url: 'https://github.com/octocat/demo-vite.git',
            default_branch: 'main',
            homepage: null,
            description: 'Demo',
            owner: { login: 'octocat' }
          },
          { status: 201 }
        )
      ),
      mswHttp.get('https://api.github.com/repos/octocat/demo-vite/pages', () => {
        if (!pagesEnabled) {
          return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
        }
        return HttpResponse.json({
          status: 'built',
          build_type: 'workflow',
          html_url: liveUrl
        });
      }),
      mswHttp.post('https://api.github.com/repos/octocat/demo-vite/pages', () => {
        pagesEnableCalls++;
        if (pagesEnableCalls === 1) {
          // Simulate empty repo rejecting early workflow Pages enable
          return HttpResponse.json({ message: 'Repository is empty' }, { status: 422 });
        }
        pagesEnabled = true;
        return HttpResponse.json(
          { status: null, build_type: 'workflow', html_url: liveUrl },
          { status: 201 }
        );
      }),
      mswHttp.get('https://api.github.com/repos/octocat/demo-vite/actions/runs', () => {
        if (!rerunCalled) {
          // First run failed before Pages was enabled
          return HttpResponse.json({
            workflow_runs: [
              {
                id: 555,
                name: 'Deploy to GitHub Pages',
                status: 'completed',
                conclusion: 'failure',
                html_url: 'https://github.com/octocat/demo-vite/actions/runs/555',
                head_branch: 'main',
                created_at: new Date().toISOString()
              }
            ]
          });
        }
        return HttpResponse.json({
          workflow_runs: [
            {
              id: 555,
              name: 'Deploy to GitHub Pages',
              status: 'completed',
              conclusion: 'success',
              html_url: 'https://github.com/octocat/demo-vite/actions/runs/555',
              head_branch: 'main',
              created_at: new Date().toISOString()
            }
          ]
        });
      }),
      mswHttp.post('https://api.github.com/repos/octocat/demo-vite/actions/runs/555/rerun', () => {
        rerunCalled = true;
        return new HttpResponse(null, { status: 201 });
      }),
      mswHttp.get('https://api.github.com/repos/octocat/demo-vite/deployments', () =>
        HttpResponse.json([{ id: 777, environment: 'github-pages', created_at: new Date().toISOString() }])
      ),
      mswHttp.get('https://api.github.com/repos/octocat/demo-vite/deployments/777/statuses', () =>
        HttpResponse.json([{ id: 888, state: 'success', environment_url: liveUrl, created_at: new Date().toISOString() }])
      ),
      mswHttp.patch('https://api.github.com/repos/octocat/demo-vite', async ({ request }) => {
        const body = (await request.json()) as { homepage?: string };
        homepagePatchedTo = body.homepage ?? null;
        return HttpResponse.json({
          id: 101,
          name: 'demo-vite',
          full_name: 'octocat/demo-vite',
          private: false,
          html_url: 'https://github.com/octocat/demo-vite',
          clone_url: 'https://github.com/octocat/demo-vite.git',
          default_branch: 'main',
          homepage: homepagePatchedTo,
          description: 'Demo',
          owner: { login: 'octocat' }
        });
      })
    );

    // Stub push so we don't talk to real github.com over git
    const gitRunner = new GitRunner('system');
    gitRunner.push = async () => ({
      ok: true,
      conflict: false,
      engine: 'system',
      message: 'mock pushed'
    });

    const client = new GitHubApiClient({
      getToken: () => 'ghp_mocktoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });
    const store = new ProjectsStore(path.join(tmpDir, 'projects.json'));

    try {
      const result = await executeUploadJob({
        input: {
          jobId: 'job-1',
          folderPath: projectDir,
          owner: 'octocat',
          isOrgOwner: false,
          repoName: 'demo-vite',
          visibility: 'public',
          addReadmeDemoLink: false
        },
        client,
        token: 'ghp_mocktoken1234567890abcdefghij',
        userPlanName: 'free',
        hasWorkflowScope: true,
        gitRunner,
        projectsStore: store,
        verifyBackoffMs: [10],
        verifyMaxWaitMs: 5000
      });

      expect(result.ok).toBe(true);
      expect(pagesEnableCalls).toBe(2);
      expect(rerunCalled).toBe(true);
      expect(result.project?.pagesStatus).toBe('live');
      expect(homepagePatchedTo).toBe(liveUrl);
      expect(fs.existsSync(path.join(projectDir, '.github', 'workflows', 'pages.yml'))).toBe(true);
      // README must NOT be created/modified when addReadmeDemoLink is false
      expect(fs.existsSync(path.join(projectDir, 'README.md'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => pagesSrv.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
