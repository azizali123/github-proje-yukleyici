import { describe, it, expect } from 'vitest';
import { validateExternalUrl } from '../../src/main/security/url-policy';

describe('validateExternalUrl', () => {
  it('accepts https://github.com and https://<user>.github.io URLs', () => {
    expect(validateExternalUrl('https://github.com/octocat/hello-world').allowed).toBe(true);
    expect(validateExternalUrl('https://github.com/login/device').allowed).toBe(true);
    expect(validateExternalUrl('https://octocat.github.io/my-app/').allowed).toBe(true);
    expect(validateExternalUrl('https://my-org-123.github.io/').allowed).toBe(true);
  });

  it('rejects non-HTTPS protocols', () => {
    expect(validateExternalUrl('http://github.com/octocat/repo').allowed).toBe(false);
    expect(validateExternalUrl('http://octocat.github.io/app').allowed).toBe(false);
    expect(validateExternalUrl('javascript:alert(1)').allowed).toBe(false);
    expect(validateExternalUrl('file:///C:/Windows/System32/cmd.exe').allowed).toBe(false);
  });

  it('rejects substring spoofing tricks containing github.io or github.com', () => {
    const evil1 = validateExternalUrl('https://evil.com/github.io/app');
    expect(evil1.allowed).toBe(false);
    expect(evil1.requiresCustomDomainApproval).toBe(true);

    const evil2 = validateExternalUrl('https://github.io.evil.com/');
    expect(evil2.allowed).toBe(false);
    expect(evil2.requiresCustomDomainApproval).toBe(true);

    const evil3 = validateExternalUrl('https://notgithub.com/user/repo');
    expect(evil3.allowed).toBe(false);

    const bareGithubIo = validateExternalUrl('https://github.io/');
    expect(bareGithubIo.allowed).toBe(false);

    const dotGithubIo = validateExternalUrl('https://.github.io/');
    expect(dotGithubIo.allowed).toBe(false);
  });

  it('rejects URLs containing embedded credentials', () => {
    const res = validateExternalUrl('https://x-access-token:ghp_secret@github.com/u/r');
    expect(res.allowed).toBe(false);
    expect(res.requiresCustomDomainApproval).toBeUndefined();
  });

  it('requires user approval for custom domains and allows once approved', () => {
    const unapproved = validateExternalUrl('https://docs.example.org/app');
    expect(unapproved.allowed).toBe(false);
    expect(unapproved.requiresCustomDomainApproval).toBe(true);
    expect(unapproved.hostname).toBe('docs.example.org');

    const approved = validateExternalUrl('https://docs.example.org/app', ['docs.example.org']);
    expect(approved.allowed).toBe(true);
  });
});
