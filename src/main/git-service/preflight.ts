import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import git from 'isomorphic-git';
import { listCommitEligibleFiles, scanSecrets, SecretScanResult } from './secret-scanner';

const execFileAsync = promisify(execFile);

export const WARN_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
export const BLOCK_FILE_SIZE_BYTES = 100 * 1024 * 1024; // 100 MB

export interface ExistingGitInfo {
  hasGitDir: boolean;
  currentBranch: string | null;
  remotes: Array<{ name: string; url: string }>;
  commitCount: number;
  recentCommits: Array<{ sha: string; message: string; date: string }>;
  hasUncommittedChanges: boolean;
  coreIgnoreCase: boolean | null;
}

export interface LargeFileItem {
  filePath: string;
  sizeBytes: number;
  sizeMB: number;
}

export interface PreflightReport {
  gitInfo: ExistingGitInfo;
  hasGitignore: boolean;
  suggestedGitignore: string | null;
  sizeWarnings: LargeFileItem[];
  blockingLargeFiles: LargeFileItem[];
  secretScan: SecretScanResult;
  canProceedWithoutConfirmation: boolean;
  blockingReasons: string[];
}

export function generateGitignoreSuggestion(projectKind?: string): string {
  const common = [
    '# Ortam ve gizli dosyalar',
    '.env',
    '.env.*',
    '!.env.example',
    '*.pem',
    '*.key',
    '',
    '# İşletim sistemi ve editör',
    '.DS_Store',
    'Thumbs.db',
    '.vscode/',
    '.idea/'
  ];

  const byKind: Record<string, string[]> = {
    node: ['# Node.js / Frontend', 'node_modules/', 'dist/', 'build/', '.next/', 'out/', '.nuxt/', '.svelte-kit/', '.vite/', '*.log'],
    python: ['# Python', '__pycache__/', '*.py[cod]', '.venv/', 'venv/', '.pytest_cache/', 'dist/', 'build/'],
    rust: ['# Rust', 'target/', '**/*.rs.bk'],
    static: ['# Loglar', '*.log']
  };

  let bucket = byKind.node!;
  if (projectKind === 'python') bucket = byKind.python!;
  else if (projectKind === 'rust') bucket = byKind.rust!;
  else if (projectKind === 'static-root' || projectKind === 'static-docs') bucket = byKind.static!;

  return [...bucket, '', ...common, ''].join('\n');
}

async function inspectExistingGitWithIsomorphic(projectDir: string): Promise<ExistingGitInfo> {
  const currentBranch =
    (await git.currentBranch({ fs, dir: projectDir, fullname: false }).catch(() => undefined)) ?? null;

  const rawRemotes = await git.listRemotes({ fs, dir: projectDir }).catch(() => []);
  const remotes = rawRemotes.map((r) => ({ name: r.remote, url: r.url }));

  let commits: Awaited<ReturnType<typeof git.log>> = [];
  try {
    commits = await git.log({ fs, dir: projectDir, depth: 500 });
  } catch {
    commits = [];
  }

  const recentCommits = commits.slice(0, 5).map((c) => ({
    sha: c.oid.slice(0, 7),
    message: (c.commit.message ?? '').split(/\r?\n/)[0] ?? '',
    date: new Date((c.commit.author?.timestamp ?? 0) * 1000).toISOString()
  }));

  let hasUncommittedChanges = false;
  try {
    const matrix = await git.statusMatrix({ fs, dir: projectDir });
    hasUncommittedChanges = matrix.some(([, head, workdir, stage]) => head !== workdir || workdir !== stage);
  } catch {
    hasUncommittedChanges = false;
  }

  let coreIgnoreCase: boolean | null = null;
  try {
    const cfg = await git.getConfig({ fs, dir: projectDir, path: 'core.ignorecase' });
    if (typeof cfg === 'boolean') coreIgnoreCase = cfg;
    else if (typeof cfg === 'string') {
      coreIgnoreCase = cfg.toLowerCase() === 'true' ? true : cfg.toLowerCase() === 'false' ? false : null;
    }
  } catch {
    coreIgnoreCase = null;
  }

  return {
    hasGitDir: true,
    currentBranch,
    remotes,
    commitCount: commits.length,
    recentCommits,
    hasUncommittedChanges,
    coreIgnoreCase
  };
}

export async function inspectExistingGit(
  projectDir: string,
  options?: { forceIsomorphic?: boolean }
): Promise<ExistingGitInfo> {
  const gitDir = path.join(projectDir, '.git');
  if (!fs.existsSync(gitDir)) {
    return {
      hasGitDir: false,
      currentBranch: null,
      remotes: [],
      commitCount: 0,
      recentCommits: [],
      hasUncommittedChanges: false,
      coreIgnoreCase: null
    };
  }

  if (options?.forceIsomorphic) {
    return inspectExistingGitWithIsomorphic(projectDir);
  }

  let hasSystemGit = true;
  try {
    await execFileAsync('git', ['--version']);
  } catch {
    hasSystemGit = false;
  }

  if (!hasSystemGit) {
    return inspectExistingGitWithIsomorphic(projectDir);
  }

  const safeGit = async (args: string[]): Promise<string> => {
    try {
      const { stdout } = await execFileAsync('git', args, { cwd: projectDir });
      return stdout.trim();
    } catch {
      return '';
    }
  };

  const currentBranch = (await safeGit(['symbolic-ref', '--short', 'HEAD'])) || (await safeGit(['rev-parse', '--abbrev-ref', 'HEAD'])) || null;
  const remoteRaw = await safeGit(['remote', '-v']);
  const remotesMap = new Map<string, string>();
  for (const line of remoteRaw.split(/\r?\n/)) {
    const match = /^(\S+)\s+(\S+)\s+\(push\)$/.exec(line.trim());
    if (match) {
      remotesMap.set(match[1]!, match[2]!);
    }
  }

  const countRaw = await safeGit(['rev-list', '--count', 'HEAD']);
  const commitCount = /^\d+$/.test(countRaw) ? Number(countRaw) : 0;

  const logRaw = commitCount > 0 ? await safeGit(['log', '-n', '5', '--pretty=format:%h|%s|%ci']) : '';
  const recentCommits = logRaw
    ? logRaw.split(/\r?\n/).map((line) => {
        const [sha = '', message = '', date = ''] = line.split('|');
        return { sha, message, date };
      })
    : [];

  const statusRaw = await safeGit(['status', '--porcelain']);
  const ignoreCaseRaw = await safeGit(['config', '--get', 'core.ignorecase']);
  const coreIgnoreCase =
    ignoreCaseRaw.toLowerCase() === 'true'
      ? true
      : ignoreCaseRaw.toLowerCase() === 'false'
        ? false
        : null;

  return {
    hasGitDir: true,
    currentBranch,
    remotes: Array.from(remotesMap.entries()).map(([name, url]) => ({ name, url })),
    commitCount,
    recentCommits,
    hasUncommittedChanges: statusRaw.length > 0,
    coreIgnoreCase
  };
}

export function scanFileSizes(
  projectDir: string,
  warnBytes = WARN_FILE_SIZE_BYTES,
  blockBytes = BLOCK_FILE_SIZE_BYTES
): { sizeWarnings: LargeFileItem[]; blockingLargeFiles: LargeFileItem[] } {
  const files = listCommitEligibleFiles(projectDir);
  const sizeWarnings: LargeFileItem[] = [];
  const blockingLargeFiles: LargeFileItem[] = [];

  for (const relPath of files) {
    const fullPath = path.join(projectDir, relPath);
    try {
      const stat = fs.statSync(fullPath);
      const sizeMB = Number((stat.size / (1024 * 1024)).toFixed(2));
      if (stat.size > blockBytes) {
        blockingLargeFiles.push({ filePath: relPath, sizeBytes: stat.size, sizeMB });
      } else if (stat.size > warnBytes) {
        sizeWarnings.push({ filePath: relPath, sizeBytes: stat.size, sizeMB });
      }
    } catch {
      // Ignore unreadable files
    }
  }

  return { sizeWarnings, blockingLargeFiles };
}

export async function runPreflight(
  projectDir: string,
  options?: {
    projectKind?: string;
    warnBytes?: number;
    blockBytes?: number;
  }
): Promise<PreflightReport> {
  const gitInfo = await inspectExistingGit(projectDir);
  const hasGitignore = fs.existsSync(path.join(projectDir, '.gitignore'));
  const suggestedGitignore = hasGitignore ? null : generateGitignoreSuggestion(options?.projectKind);

  const { sizeWarnings, blockingLargeFiles } = scanFileSizes(
    projectDir,
    options?.warnBytes,
    options?.blockBytes
  );
  const secretScan = await scanSecrets({ projectDir, includeGitHistory: true });

  const blockingReasons: string[] = [];
  if (blockingLargeFiles.length > 0) {
    blockingReasons.push(
      `100 MB üzeri ${blockingLargeFiles.length} dosya tespit edildi. GitHub 100 MB üzeri dosyaları reddeder; Git LFS kullanın veya bu dosyaları .gitignore'a ekleyin.`
    );
  }
  if (secretScan.hasFindings) {
    blockingReasons.push(
      `${secretScan.findings.length} adet olası gizli bilgi/anahtar tespit edildi. Yüklemeye devam etmek için açık onayınız gereklidir.`
    );
  }

  return {
    gitInfo,
    hasGitignore,
    suggestedGitignore,
    sizeWarnings,
    blockingLargeFiles,
    secretScan,
    canProceedWithoutConfirmation: blockingReasons.length === 0,
    blockingReasons
  };
}
