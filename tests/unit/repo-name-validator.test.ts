import { describe, it, expect } from 'vitest';
import { validateRepoName } from '../../src/main/git-service/repo-name-validator';

describe('validateRepoName', () => {
  it('accepts valid GitHub repository names', () => {
    expect(validateRepoName('my-awesome-app').valid).toBe(true);
    expect(validateRepoName('octocat.github.io').valid).toBe(true);
    expect(validateRepoName('Project_123').valid).toBe(true);
  });

  it('rejects empty, overly long, illegal characters, dot names, and .git suffix', () => {
    expect(validateRepoName('').valid).toBe(false);
    expect(validateRepoName('   ').valid).toBe(false);
    expect(validateRepoName('.').valid).toBe(false);
    expect(validateRepoName('..').valid).toBe(false);
    expect(validateRepoName('my repo').valid).toBe(false);
    expect(validateRepoName('türkçe-repo').valid).toBe(false);
    expect(validateRepoName('my-repo.git').valid).toBe(false);
    expect(validateRepoName('a'.repeat(101)).valid).toBe(false);
  });

  it('warns on leading or trailing dots/hyphens while remaining valid', () => {
    const res = validateRepoName('-leading-dash');
    expect(res.valid).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });
});
