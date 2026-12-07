import fs from 'node:fs';
import path from 'node:path';
import { GitHubApiClient } from '../github-api/client';
import { ProjectsStore, SavedProjectRecord } from '../store/projects-store';
import { BrowserProbeRunner } from '../verifier/local-simulator';
import { verifyLiveDeployment } from '../verifier/post-deploy-verifier';
import { insertVerifiedWebLinkIntoReadme } from './readme-updater';

export interface VerifyAndCommitOptions {
  project: SavedProjectRecord;
  client: GitHubApiClient;
  projectsStore: ProjectsStore;
  browserCheckRunner?: BrowserProbeRunner;
  commitToReadme?: boolean;
  backoffMs?: number[];
  maxWaitMs?: number;
  signal?: AbortSignal;
}

/**
 * Verifies the live GitHub Pages URL (all 3 conditions: pipeline ready, HTTP 200 root,
 * zero 404 assets). When verified LIVE:
 *  1. Updates repo `homepage` with the exact verified URL,
 *  2. Commits the clickable link into `README.md` via GitHub Contents API (idempotent)
 *     and syncs local `README.md` if the local folder exists,
 *  3. Persists `verifiedWebUrl` and `readmeLinkCommitted: true` so "Web Arayüzünü Aç"
 *     always opens the exact verified & committed URL.
 */
export async function verifyAndCommitWebLink(
  options: VerifyAndCommitOptions
): Promise<SavedProjectRecord> {
  const {
    project,
    client,
    projectsStore,
    browserCheckRunner,
    commitToReadme = true,
    backoffMs,
    maxWaitMs,
    signal
  } = options;

  const latestPages = await client.getPages(project.owner, project.repo, signal);
  const targetPagesUrl = latestPages?.html_url || project.pagesUrl;
  if (!targetPagesUrl) {
    throw new Error(
      'Doğrulanacak GitHub Pages adresi henüz oluşmamış. GitHub repo ayarlarından Pages yayınını kontrol edin.'
    );
  }

  const verification = await verifyLiveDeployment({
    htmlUrl: targetPagesUrl,
    getDeployPipelineState: async () => {
      const pages = await client.getPages(project.owner, project.repo, signal);
      if (project.strategy === 'workflow') {
        const runs = await client.listWorkflowRuns(project.owner, project.repo, signal);
        const latest = runs[0];
        if (latest && latest.status === 'completed' && latest.conclusion !== 'success') {
          return {
            ready: false,
            failed: true,
            detail: `Workflow başarısız (${latest.conclusion ?? 'failed'})`
          };
        }
        return {
          ready: latest?.conclusion === 'success' || pages?.status === 'built',
          failed: false,
          detail: 'Hazır'
        };
      }
      return {
        ready: pages?.status === 'built',
        failed: pages?.status === 'errored',
        detail: pages?.status ?? 'bekleniyor'
      };
    },
    browserCheckRunner,
    checkSpaDeepLink: project.checkSpaDeepLink,
    backoffMs,
    maxWaitMs,
    signal
  });

  let verifiedWebUrl = project.verifiedWebUrl ?? null;
  let readmeLinkCommitted = project.readmeLinkCommitted ?? false;
  let readmeCommitSha = project.readmeCommitSha ?? null;
  let readmeCommittedAt = project.readmeCommittedAt ?? null;
  let pagesMessage = verification.message;

  if (verification.status === 'live') {
    await client.updateRepoHomepage(project.owner, project.repo, targetPagesUrl, signal);
    verifiedWebUrl = targetPagesUrl;

    if (commitToReadme) {
      const remoteReadme = await client.getFileContent(
        project.owner,
        project.repo,
        'README.md',
        undefined,
        signal
      );
      const { content, changed } = insertVerifiedWebLinkIntoReadme(
        remoteReadme?.contentText ?? null,
        project.repo,
        targetPagesUrl
      );

      if (changed) {
        const putRes = await client.putFileContent(
          project.owner,
          project.repo,
          'README.md',
          {
            message: 'docs: doğrulanmış web arayüzü bağlantısı README.md dosyasına eklendi',
            contentText: content,
            sha: remoteReadme?.sha
          },
          signal
        );
        readmeCommitSha = putRes.commitSha || null;
        readmeCommittedAt = new Date().toISOString();
        pagesMessage = `Web arayüzü doğrulandı (200 OK) ve tıklanabilir bağlantı README.md dosyasına commit edildi (${targetPagesUrl}).`;
      } else {
        readmeCommittedAt = readmeCommittedAt ?? new Date().toISOString();
        pagesMessage = `Web arayüzü doğrulandı (200 OK); tıklanabilir bağlantı README.md dosyasında zaten mevcut (${targetPagesUrl}).`;
      }

      readmeLinkCommitted = true;

      // Best-effort sync of local README.md if local directory still exists
      try {
        if (project.localPath && fs.existsSync(project.localPath)) {
          fs.writeFileSync(path.join(project.localPath, 'README.md'), content, 'utf8');
        }
      } catch {
        // Remote commit already succeeded; local sync is best-effort
      }
    }
  }

  return projectsStore.upsertProject({
    ...project,
    pagesUrl: targetPagesUrl,
    verifiedWebUrl,
    readmeLinkCommitted,
    readmeCommitSha,
    readmeCommittedAt,
    pagesStatus: verification.status,
    pagesMessage,
    brokenAssets: verification.brokenAssets,
    warnings: Array.from(new Set([...project.warnings, ...verification.warnings]))
  });
}
