import { describe, it, expect, beforeEach } from 'vitest';
import {
  maskSecrets,
  registerSecret,
  clearRegisteredSecrets,
  logger
} from '../../src/main/security/logger';

describe('token masking and logger', () => {
  beforeEach(() => {
    clearRegisteredSecrets();
    logger.clearLogs();
  });

  it('masks classic PAT, OAuth token, and fine-grained PAT patterns', () => {
    const classic = 'ghp_1234567890abcdefghijklmnopQRSTUV';
    const oauth = 'gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
    const fine = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnop';

    const masked = maskSecrets(`tokens: ${classic} | ${oauth} | ${fine}`);
    expect(masked).not.toContain(classic);
    expect(masked).not.toContain(oauth);
    expect(masked).not.toContain(fine);
    expect(masked).toContain('[MASKELENDI]');
  });

  it('masks Authorization headers and basic-auth URLs', () => {
    const input =
      'Authorization: Bearer my-custom-secret-value and https://x-access-token:supersecret123@github.com/o/r.git';
    const masked = maskSecrets(input);
    expect(masked).not.toContain('my-custom-secret-value');
    expect(masked).not.toContain('supersecret123');
  });

  it('masks explicitly registered arbitrary secrets in logger messages and metadata', () => {
    const secret = 'custom_runtime_token_987654321';
    registerSecret(secret);

    const entry = logger.error(`Failed with ${secret}`, { header: `Bearer ${secret}` });
    expect(entry.message).not.toContain(secret);
    expect(entry.meta).not.toContain(secret);
    expect(entry.message).toContain('[MASKELENDI]');
  });
});
