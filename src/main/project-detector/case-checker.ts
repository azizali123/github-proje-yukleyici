import fs from 'node:fs';
import path from 'node:path';

export interface CaseIssue {
  kind: 'index-html-case' | 'asset-case-mismatch';
  referencedPath: string;
  actualPath: string;
  message: string;
}

/**
 * Checks exact filesystem entry name in a directory (immune to Windows case-insensitivity).
 */
export function findExactDirEntry(
  dirPath: string,
  targetLower: string
): { exactMatch: boolean; actualName: string | null } {
  if (!fs.existsSync(dirPath)) {
    return { exactMatch: false, actualName: null };
  }
  let entries: string[];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return { exactMatch: false, actualName: null };
  }

  for (const name of entries) {
    if (name === targetLower) {
      return { exactMatch: true, actualName: name };
    }
  }
  for (const name of entries) {
    if (name.toLowerCase() === targetLower.toLowerCase()) {
      return { exactMatch: false, actualName: name };
    }
  }
  return { exactMatch: false, actualName: null };
}

/**
 * Resolves a relative path segment-by-segment using fs.readdirSync to detect
 * exact-case mismatches on Windows.
 */
function resolveExactRelativePath(
  rootDir: string,
  relPath: string
): { exists: boolean; caseMatches: boolean; actualRelPath: string } {
  const clean = relPath.replace(/^\/+/, '').split(/[?#]/)[0] ?? '';
  if (!clean) return { exists: false, caseMatches: true, actualRelPath: '' };

  const segments = clean.split('/').filter(Boolean);
  let currentDir = rootDir;
  const actualSegments: string[] = [];
  let caseMatches = true;

  for (const seg of segments) {
    if (!fs.existsSync(currentDir)) {
      return { exists: false, caseMatches: true, actualRelPath: '' };
    }
    let entries: string[];
    try {
      entries = fs.readdirSync(currentDir);
    } catch {
      return { exists: false, caseMatches: true, actualRelPath: '' };
    }

    const exact = entries.find((e) => e === seg);
    if (exact) {
      actualSegments.push(exact);
      currentDir = path.join(currentDir, exact);
      continue;
    }

    const insensitive = entries.find((e) => e.toLowerCase() === seg.toLowerCase());
    if (insensitive) {
      caseMatches = false;
      actualSegments.push(insensitive);
      currentDir = path.join(currentDir, insensitive);
      continue;
    }

    return { exists: false, caseMatches: true, actualRelPath: '' };
  }

  return { exists: true, caseMatches, actualRelPath: actualSegments.join('/') };
}

export function checkCaseSensitivityIssues(publishRootDir: string): CaseIssue[] {
  const issues: CaseIssue[] = [];
  if (!fs.existsSync(publishRootDir)) {
    return issues;
  }

  const indexCheck = findExactDirEntry(publishRootDir, 'index.html');
  if (indexCheck.actualName && !indexCheck.exactMatch) {
    issues.push({
      kind: 'index-html-case',
      referencedPath: 'index.html',
      actualPath: indexCheck.actualName,
      message: `"${indexCheck.actualName}" dosyası küçük harf "index.html" olmalıdır. GitHub Pages büyük/küçük harfe duyarlıdır; Windows'ta yeniden adlandırma için "git mv" kullanın.`
    });
  }

  const indexName = indexCheck.actualName;
  if (!indexName) {
    return issues;
  }

  const indexFullPath = path.join(publishRootDir, indexName);
  let html = '';
  try {
    html = fs.readFileSync(indexFullPath, 'utf8');
  } catch {
    return issues;
  }

  const refRegex = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  const seen = new Set<string>();
  let match: RegExpExecArray | null;

  while ((match = refRegex.exec(html)) !== null) {
    const rawRef = match[1]!.trim();
    if (
      !rawRef ||
      rawRef.startsWith('http://') ||
      rawRef.startsWith('https://') ||
      rawRef.startsWith('//') ||
      rawRef.startsWith('data:') ||
      rawRef.startsWith('#') ||
      rawRef.startsWith('mailto:') ||
      rawRef.includes('%PUBLIC_URL%')
    ) {
      continue;
    }

    const normalizedRef = rawRef.replace(/^\.\//, '').replace(/^\/+/, '').split(/[?#]/)[0] ?? '';
    if (!normalizedRef || seen.has(normalizedRef)) continue;
    seen.add(normalizedRef);

    const resolved = resolveExactRelativePath(publishRootDir, normalizedRef);
    if (resolved.exists && !resolved.caseMatches) {
      issues.push({
        kind: 'asset-case-mismatch',
        referencedPath: normalizedRef,
        actualPath: resolved.actualRelPath,
        message: `Büyük/küçük harf uyuşmazlığı: kod "${normalizedRef}" yolunu istiyor ancak diskte "${resolved.actualRelPath}" var. GitHub Pages'te 404 verecektir; Windows'ta "git mv" ile düzeltin.`
      });
    }
  }

  return issues;
}
