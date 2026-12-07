export interface RepoNameValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  normalized: string;
}

const REPO_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

export function validateRepoName(rawName: string): RepoNameValidationResult {
  const normalized = rawName.trim();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (normalized.length === 0) {
    errors.push('Repo adı boş olamaz.');
    return { valid: false, errors, warnings, normalized };
  }

  if (normalized.length > 100) {
    errors.push('Repo adı en fazla 100 karakter olabilir.');
  }

  if (normalized === '.' || normalized === '..') {
    errors.push('Repo adı "." veya ".." olamaz.');
  }

  if (!REPO_NAME_PATTERN.test(normalized)) {
    errors.push('Repo adı yalnızca harf (A-Z, a-z), rakam (0-9), nokta (.), tire (-) ve alt çizgi (_) içerebilir.');
  }

  if (normalized.toLowerCase().endsWith('.git')) {
    errors.push('Repo adı ".git" uzantısı ile bitemez.');
  }

  if (normalized.startsWith('.') || normalized.startsWith('-')) {
    warnings.push('Repo adının nokta veya tire ile başlaması önerilmez.');
  }

  if (normalized.endsWith('.') || normalized.endsWith('-')) {
    warnings.push('Repo adının nokta veya tire ile bitmesi önerilmez.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized
  };
}
