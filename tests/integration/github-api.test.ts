import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { GitHubApiClient } from '../../src/main/github-api/client';
import { GitHubApiError } from '../../src/main/github-api/error-translator';

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('GitHubApiClient with MSW', () => {
  it('retries transient 503 errors and succeeds', async () => {
    let attempts = 0;
    server.use(
      http.get('https://api.github.com/user', () => {
        attempts++;
        if (attempts === 1) {
          return HttpResponse.json({ message: 'Service Unavailable' }, { status: 503 });
        }
        return HttpResponse.json(
          {
            login: 'devuser',
            id: 42,
            avatar_url: 'https://avatars.githubusercontent.com/u/42',
            name: 'Dev User',
            html_url: 'https://github.com/devuser'
          },
          { status: 200, headers: { 'x-oauth-scopes': 'public_repo, workflow' } }
        );
      })
    );

    const client = new GitHubApiClient({
      getToken: () => 'ghp_testtoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });

    const { user, scopes } = await client.getAuthenticatedUser();
    expect(attempts).toBe(2);
    expect(user.login).toBe('devuser');
    expect(scopes).toEqual(['public_repo', 'workflow']);
  });

  it('translates org OAuth App approval 403 into actionable Turkish error', async () => {
    server.use(
      http.post('https://api.github.com/orgs/acme-org/repos', () =>
        HttpResponse.json(
          {
            message:
              'Although you appear to have the correct authorization credentials, the `acme-org` organization has enabled OAuth App access restrictions.'
          },
          { status: 403 }
        )
      )
    );

    const client = new GitHubApiClient({
      getToken: () => 'gho_testtoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });

    await expect(
      client.createOrgRepo('acme-org', { name: 'demo', private: false })
    ).rejects.toMatchObject({
      code: 'org_oauth_approval_required',
      status: 403
    } satisfies Partial<GitHubApiError>);
  });

  it('translates private repo Pages restriction 403/422 cleanly', async () => {
    server.use(
      http.post('https://api.github.com/repos/devuser/secret-app/pages', () =>
        HttpResponse.json(
          { message: 'Your current plan does not support GitHub Pages for private repositories.' },
          { status: 422 }
        )
      )
    );

    const client = new GitHubApiClient({
      getToken: () => 'ghp_testtoken1234567890abcdefghij',
      sleepImpl: async () => {}
    });

    await expect(
      client.enablePages('devuser', 'secret-app', { build_type: 'workflow' })
    ).rejects.toMatchObject({
      code: 'private_pages_restricted',
      status: 422
    } satisfies Partial<GitHubApiError>);
  });
});
