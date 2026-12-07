import fs from 'node:fs';
import path from 'node:path';
import { PagesDeployStatusBadge } from '../verifier/post-deploy-verifier';
import { BrokenAssetRecord } from '../verifier/local-simulator';

export interface SavedProjectRecord {
  id: string;
  owner: string;
  repo: string;
  localPath: string;
  visibility: 'public' | 'private';
  lastUploadedAt: string;
  repoUrl: string;
  pagesUrl: string | null;
  verifiedWebUrl?: string | null;
  readmeLinkCommitted?: boolean;
  readmeCommitSha?: string | null;
  readmeCommittedAt?: string | null;
  pagesStatus: PagesDeployStatusBadge;
  pagesMessage?: string;
  brokenAssets: BrokenAssetRecord[];
  warnings: string[];
  strategy: 'branch' | 'workflow' | 'copy-to-docs' | 'none';
  checkSpaDeepLink?: boolean;
}

interface ProjectsStoreShape {
  projects: SavedProjectRecord[];
  approvedCustomDomains: string[];
}

export class ProjectsStore {
  private data: ProjectsStoreShape = { projects: [], approvedCustomDomains: [] };

  constructor(private readonly filePath: string) {
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.data = { projects: [], approvedCustomDomains: [] };
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<ProjectsStoreShape>;
      this.data = {
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        approvedCustomDomains: Array.isArray(parsed.approvedCustomDomains)
          ? parsed.approvedCustomDomains
          : []
      };
    } catch {
      this.data = { projects: [], approvedCustomDomains: [] };
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  listProjects(): SavedProjectRecord[] {
    return [...this.data.projects].sort((a, b) => b.lastUploadedAt.localeCompare(a.lastUploadedAt));
  }

  getProject(id: string): SavedProjectRecord | undefined {
    return this.data.projects.find((p) => p.id === id);
  }

  upsertProject(record: SavedProjectRecord): SavedProjectRecord {
    const idx = this.data.projects.findIndex(
      (p) => p.id === record.id || (p.owner === record.owner && p.repo === record.repo)
    );
    if (idx >= 0) {
      this.data.projects[idx] = { ...record };
    } else {
      this.data.projects.push({ ...record });
    }
    this.save();
    return record;
  }

  getApprovedCustomDomains(): string[] {
    return [...this.data.approvedCustomDomains];
  }

  approveCustomDomain(hostname: string): void {
    const lower = hostname.trim().toLowerCase();
    if (lower && !this.data.approvedCustomDomains.includes(lower)) {
      this.data.approvedCustomDomains.push(lower);
      this.save();
    }
  }
}
