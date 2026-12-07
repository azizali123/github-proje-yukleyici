import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TokenStore, SafeStorageLike } from '../../src/main/auth/token-store';
import {
  startDeviceFlow,
  pollDeviceFlowToken,
  DeviceFlowError
} from '../../src/main/auth/device-flow';
import { AuthService } from '../../src/main/auth/auth-service';

function makeFakeSafeStorage(available: boolean): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('ENC:')) throw new Error('corrupt');
      return s.slice(4);
    }
  };
}

describe('TokenStore (safeStorage)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-token-store-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('encrypts and persists token when safeStorage encryption is available', () => {
    const filePath = path.join(tmpDir, 'auth.enc');
    const store = new TokenStore(filePath, makeFakeSafeStorage(true));
    const token = 'ghp_1234567890abcdefghijklmnopQRSTUV';

    const saveRes = store.save({ token, method: 'classic-pat', savedAt: new Date().toISOString() });
    expect(saveRes.persisted).toBe(true);
    expect(saveRes.persistenceMode).toBe('encrypted');
    expect(fs.existsSync(filePath)).toBe(true);
    // Must never store plaintext token on disk
    const rawDisk = fs.readFileSync(filePath, 'utf8');
    expect(rawDisk).not.toContain(token);

    const store2 = new TokenStore(filePath, makeFakeSafeStorage(true));
    const loaded = store2.load();
    expect(loaded.record?.token).toBe(token);
  });

  it('keeps token only in memory and writes NOTHING to disk when safeStorage is unavailable', () => {
    const filePath = path.join(tmpDir, 'auth.enc');
    const store = new TokenStore(filePath, makeFakeSafeStorage(false));
    const token = 'ghp_memoryonlytoken1234567890abcdef';

    const saveRes = store.save({ token, method: 'classic-pat', savedAt: new Date().toISOString() });
    expect(saveRes.persisted).toBe(false);
    expect(saveRes.persistenceMode).toBe('memory-only');
    expect(saveRes.warning).toContain('safeStorage');
    expect(fs.existsSync(filePath)).toBe(false);

    expect(store.load().record?.token).toBe(token);
    store.clear();
    expect(store.load().record).toBeNull();
  });
});

describe('OAuth Device Flow', () => {
  it('handles authorization_pending and slow_down by honoring and increasing interval', async () => {
    const sleptMs: number[] = [];
    let pollCount = 0;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/login/device/code')) {
        return new Response(
          JSON.stringify({
            device_code: 'dev-123',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      pollCount++;
      if (pollCount === 1) {
        return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 200 });
      }
      if (pollCount === 2) {
        return new Response(JSON.stringify({ error: 'slow_down', interval: 10 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          access_token: 'gho_deviceflowtoken1234567890abcdef',
          token_type: 'bearer',
          scope: 'repo workflow'
        }),
        { status: 200 }
      );
    };

    const start = await startDeviceFlow({
      clientId: 'Iv1.testclientid',
      scope: 'repo workflow',
      fetchImpl: fakeFetch
    });
    expect(start.userCode).toBe('ABCD-1234');
    expect(start.interval).toBe(5);

    const tokenRes = await pollDeviceFlowToken({
      clientId: 'Iv1.testclientid',
      deviceCode: start.deviceCode,
      intervalSeconds: start.interval,
      expiresInSeconds: start.expiresIn,
      fetchImpl: fakeFetch,
      sleepImpl: async (ms) => {
        sleptMs.push(ms);
      }
    });

    expect(tokenRes.accessToken).toBe('gho_deviceflowtoken1234567890abcdef');
    expect(sleptMs).toEqual([5000, 5000, 10000]);
  });

  it('throws expired_token and access_denied distinctly', async () => {
    const expiredFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'expired_token' }), { status: 200 });

    await expect(
      pollDeviceFlowToken({
        clientId: 'Iv1.test',
        deviceCode: 'd1',
        intervalSeconds: 1,
        expiresInSeconds: 60,
        fetchImpl: expiredFetch,
        sleepImpl: async () => {}
      })
    ).rejects.toMatchObject({ code: 'expired_token' } satisfies Partial<DeviceFlowError>);

    const deniedFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'access_denied' }), { status: 200 });

    await expect(
      pollDeviceFlowToken({
        clientId: 'Iv1.test',
        deviceCode: 'd1',
        intervalSeconds: 1,
        expiresInSeconds: 60,
        fetchImpl: deniedFetch,
        sleepImpl: async () => {}
      })
    ).rejects.toMatchObject({ code: 'access_denied' } satisfies Partial<DeviceFlowError>);
  });
});

describe('AuthService renderer isolation and 401 invalidation', () => {
  it('never exposes raw token in getSessionInfo() and clears session on 401', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-auth-svc-'));
    try {
      const store = new TokenStore(path.join(tmpDir, 'auth.enc'), makeFakeSafeStorage(true));
      let revoked = false;
      const rawToken = 'ghp_superSecretTokenForUnitTest123456';

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (revoked) {
          return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
        }
        if (url.endsWith('/user')) {
          return new Response(
            JSON.stringify({
              login: 'octocat',
              id: 1,
              avatar_url: 'https://avatars.githubusercontent.com/u/1',
              name: 'Octocat',
              html_url: 'https://github.com/octocat',
              plan: { name: 'free' }
            }),
            { status: 200, headers: { 'x-oauth-scopes': 'repo, workflow' } }
          );
        }
        return new Response(JSON.stringify([]), { status: 200 });
      };

      const auth = new AuthService(store, { clientId: '', fetchImpl: fakeFetch });
      const session = await auth.loginWithPat(rawToken);
      expect(session.authenticated).toBe(true);
      expect(session.user?.login).toBe('octocat');
      expect(JSON.stringify(session)).not.toContain(rawToken);
      expect('token' in session).toBe(false);

      let expiredNotified = false;
      auth.onSessionExpired(() => {
        expiredNotified = true;
      });

      revoked = true;
      const client = auth.createApiClient();
      await expect(client.listOrganizations()).rejects.toMatchObject({ status: 401 });
      expect(expiredNotified).toBe(true);
      expect(auth.getSessionInfo().authenticated).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
