import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import git from 'isomorphic-git';
import ignore from 'ignore';

const execFileAsync = promisify(execFile);

export interface SecretFinding {
  source: 'working-tree' | 'git-history';
  filePath: string;
  rule: string;
  severity: 'high' | 'medium';
  lineNumber?: number;
  commitSha?: string;
  maskedPreview: string;
}

export interface SecretScanResult {
  hasFindings: boolean;
  findings: SecretFinding[];
  scannedWorkingTreeFiles: number;
  scannedGitHistory: boolean;
}

const SENSITIVE_FILE_PATTERNS: Array<{ pattern: RegExp; rule: string; severity: 'high' | 'medium' }> = [
  { pattern: /(^|\/)\.env(\.(local|production|development|staging|test))?$/i, rule: 'Ortam değişkeni dosyası (.env)', severity: 'high' },
  { pattern: /\.pem$/i, rule: 'Özel anahtar / sertifika dosyası (*.pem)', severity: 'high' },
  { pattern: /\.key$/i, rule: 'Özel anahtar dosyası (*.key)', severity: 'high' },
  { pattern: /\.p12$|\.pfx$/i, rule: 'PKCS12 sertifika dosyası', severity: 'high' },
  { pattern: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, rule: 'SSH özel anahtarı', severity: 'high' },
  { pattern: /(^|\/)(credentials|service-account.*)\.json$/i, rule: 'Kimlik bilgisi JSON dosyası', severity: 'high' }
];

const CONTENT_SECRET_PATTERNS: Array<{ pattern: RegExp; rule: string; severity: 'high' | 'medium' }> = [
  { pattern: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/, rule: 'GitHub token kalıbı', severity: 'high' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, rule: 'GitHub fine-grained PAT kalıbı', severity: 'high' },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/, rule: 'AWS Access Key ID', severity: 'high' },
  { pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, rule: 'Özel anahtar bloğu (PRIVATE KEY)', severity: 'high' },
  { pattern: /\bsk_live_[0-9a-zA-Z]{16,}\b/, rule: 'Stripe canlı gizli anahtarı', severity: 'high' },
  { pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/, rule: 'Slack API token kalıbı', severity: 'high' },
  { pattern: /\bAIza[0-9A-Za-z\-_]{35}\b/, rule: 'Google API anahtarı', severity: 'high' },
  {
    pattern: /(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY|AUTH_TOKEN)\s*[:=]\s*['"]?([A-Za-z0-9_\-/+=]{16,})['"]?/i,
    rule: 'Genel API anahtarı / gizli değer ataması',
    severity: 'medium'
  }
];

const PLACEHOLDER_HINTS = ['example', 'placeholder', 'your_api_key', 'changeme', 'dummy', 'xxxx', 'test_only', '<'];
const MAX_SCAN_FILE_BYTES = 1024 * 1024; // 1 MB per text file

function maskMatch(line: string, matchText: string): string {
  const safeMatch =
    matchText.length <= 8
      ? '[MASKELENDI]'
      : `${matchText.slice(0, 4)}***${matchText.slice(-2)}`;
  return line.trim().slice(0, 120).split(matchText).join(safeMatch);
}

function isLikelyPlaceholder(text: string): boolean {
  const lower = text.toLowerCase();
  return PLACEHOLDER_HINTS.some((hint) => lower.includes(hint));
}

function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function buildGitIgnoreMatcher(projectDir: string): ReturnType<typeof ignore> {
  const ig = ignore();
  ig.add(['.git', '.git/**']);
  const gitignorePath = path.join(projectDir, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    try {
      const content = fs.readFileSync(gitignorePath, 'utf8');
      ig.add(content);
    } catch {
      // Ignore unreadable .gitignore
    }
  }
  return ig;
}

export function listCommitEligibleFiles(projectDir: string): string[] {
  const ig = buildGitIgnoreMatcher(projectDir);
  const results: string[] = [];

  function walk(currentDir: string, relPrefix: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const checkPath = entry.isDirectory() ? `${relPath}/` : relPath;
      if (ig.ignores(checkPath)) continue;

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile()) {
        results.push(relPath);
      }
    }
  }

  walk(projectDir, '');
  return results;
}

function scanTextLines(
  text: string,
  filePath: string,
  source: 'working-tree' | 'git-history',
  commitSha?: string
): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    for (const ruleDef of CONTENT_SECRET_PATTERNS) {
      const match = ruleDef.pattern.exec(line);
      if (!match) continue;
      const matchedValue = match[1] ?? match[0];
      if (ruleDef.severity === 'medium' && isLikelyPlaceholder(matchedValue)) {
        continue;
      }
      findings.push({
        source,
        filePath,
        rule: ruleDef.rule,
        severity: ruleDef.severity,
        lineNumber: i + 1,
        commitSha,
        maskedPreview: maskMatch(line, matchedValue)
      });
      break;
    }
  }

  return findings;
}

async function scanGitHistoryWithIsomorphicGit(projectDir: string): Promise<SecretFinding[]> {
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();

  let commits: Awaited<ReturnType<typeof git.log>> = [];
  try {
    commits = await git.log({ fs, dir: projectDir, depth: 100 });
  } catch {
    return findings;
  }

  for (const commit of commits) {
    const shortSha = commit.oid.slice(0, 8);
    try {
      await git.walk({
        fs,
        dir: projectDir,
        trees: [git.TREE({ ref: commit.oid })],
        map: async (filepath, entries) => {
          if (filepath === '.') return undefined;
          const entry = entries?.[0];
          if (!entry) return undefined;
          const type = await entry.type();
          if (type !== 'blob') return undefined;

          const baseName = path.basename(filepath).toLowerCase();
          const isEnvTemplate =
            baseName === '.env.example' || baseName === '.env.sample' || baseName === '.env.template';

          if (!isEnvTemplate) {
            for (const fileRule of SENSITIVE_FILE_PATTERNS) {
              if (fileRule.pattern.test(filepath)) {
                const key = `iso-file:${shortSha}:${filepath}:${fileRule.rule}`;
                if (!seenKeys.has(key)) {
                  seenKeys.add(key);
                  findings.push({
                    source: 'git-history',
                    filePath: filepath,
                    rule: fileRule.rule,
                    severity: fileRule.severity,
                    commitSha: shortSha,
                    maskedPreview: `Geçmiş commit (${shortSha}) içinde hassas dosya tespit edildi.`
                  });
                }
              }
            }
          }

          const rawContent = await entry.content();
          if (!rawContent || rawContent.length > 512 * 1024) return undefined;
          const buf = Buffer.from(rawContent);
          if (isBinaryBuffer(buf)) return undefined;

          const text = buf.toString('utf8');
          for (const f of scanTextLines(text, filepath, 'git-history', shortSha)) {
            const key = `iso-content:${shortSha}:${filepath}:${f.rule}`;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              findings.push(f);
            }
          }
          return undefined;
        }
      });
    } catch {
      // Skip unreadable tree
    }
  }

  return findings;
}

async function scanGitHistoryWithCli(projectDir: string): Promise<{ usedCli: boolean; findings: SecretFinding[] }> {
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['log', '--all', '-p', '-n', '200', '--no-color'],
      { cwd: projectDir, maxBuffer: 25 * 1024 * 1024 }
    );

    let currentCommit = '';
    let currentFile = '';

    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith('commit ')) {
        currentCommit = line.slice(7, 15).trim();
        continue;
      }
      if (line.startsWith('+++ b/')) {
        currentFile = line.slice(6).trim();
        // Also check sensitive file name in history
        for (const fileRule of SENSITIVE_FILE_PATTERNS) {
          if (fileRule.pattern.test(currentFile) && !currentFile.endsWith('.env.example')) {
            const key = `hist-file:${currentCommit}:${currentFile}:${fileRule.rule}`;
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              findings.push({
                source: 'git-history',
                filePath: currentFile,
                rule: fileRule.rule,
                severity: fileRule.severity,
                commitSha: currentCommit,
                maskedPreview: `Geçmiş commit (${currentCommit}) içinde hassas dosya tespit edildi.`
              });
            }
          }
        }
        continue;
      }
      if (!line.startsWith('+') || line.startsWith('+++')) continue;

      const addedContent = line.slice(1);
      for (const ruleDef of CONTENT_SECRET_PATTERNS) {
        const match = ruleDef.pattern.exec(addedContent);
        if (!match) continue;
        const matchedValue = match[1] ?? match[0];
        if (ruleDef.severity === 'medium' && isLikelyPlaceholder(matchedValue)) {
          continue;
        }
        const key = `hist-content:${currentCommit}:${currentFile}:${ruleDef.rule}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          findings.push({
            source: 'git-history',
            filePath: currentFile || '(git-history)',
            rule: ruleDef.rule,
            severity: ruleDef.severity,
            commitSha: currentCommit,
            maskedPreview: maskMatch(addedContent, matchedValue)
          });
        }
        break;
      }
    }
    return { usedCli: true, findings };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return { usedCli: false, findings: [] };
    }
    // Empty repo (no commits yet)
    return { usedCli: true, findings };
  }
}

export async function scanSecrets(options: {
  projectDir: string;
  includeGitHistory?: boolean;
  forceIsomorphic?: boolean;
}): Promise<SecretScanResult> {
  const { projectDir, includeGitHistory = true, forceIsomorphic = false } = options;
  const findings: SecretFinding[] = [];
  const files = listCommitEligibleFiles(projectDir);

  for (const relPath of files) {
    // Skip .env.example / .env.sample templates
    const baseName = path.basename(relPath).toLowerCase();
    const isEnvTemplate = baseName === '.env.example' || baseName === '.env.sample' || baseName === '.env.template';

    if (!isEnvTemplate) {
      for (const fileRule of SENSITIVE_FILE_PATTERNS) {
        if (fileRule.pattern.test(relPath)) {
          findings.push({
            source: 'working-tree',
            filePath: relPath,
            rule: fileRule.rule,
            severity: fileRule.severity,
            maskedPreview: `Hassas dosya adı: ${relPath}`
          });
        }
      }
    }

    const fullPath = path.join(projectDir, relPath);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.size > MAX_SCAN_FILE_BYTES) continue;
      const buf = fs.readFileSync(fullPath);
      if (isBinaryBuffer(buf)) continue;
      const text = buf.toString('utf8');
      const lineFindings = scanTextLines(text, relPath, 'working-tree');
      findings.push(...lineFindings);
    } catch {
      // Skip unreadable files
    }
  }

  let scannedGitHistory = false;
  if (includeGitHistory && fs.existsSync(path.join(projectDir, '.git'))) {
    scannedGitHistory = true;
    if (forceIsomorphic) {
      findings.push(...(await scanGitHistoryWithIsomorphicGit(projectDir)));
    } else {
      const cliRes = await scanGitHistoryWithCli(projectDir);
      if (cliRes.usedCli) {
        findings.push(...cliRes.findings);
      } else {
        findings.push(...(await scanGitHistoryWithIsomorphicGit(projectDir)));
      }
    }
  }

  return {
    hasFindings: findings.length > 0,
    findings,
    scannedWorkingTreeFiles: files.length,
    scannedGitHistory
  };
}
