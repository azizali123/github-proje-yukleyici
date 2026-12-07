import React, { useEffect, useState } from 'react';
import type { AuthSessionInfo } from '../../main/auth/auth-service';
import type { GitHubOrg } from '../../main/github-api/client';
import type {
  IpcErrorShape,
  ProjectAnalyzeResponse,
  RepoCheckResponse
} from '../../main/ipc/channels';
import type { LocalSimulationResult } from '../../main/verifier/local-simulator';
import type { UploadJobResult, UploadProgressEvent } from '../../main/verifier/upload-orchestrator';
import type { SavedProjectRecord } from '../../main/store/projects-store';
import { ErrorBanner } from './ErrorBanner';

interface Props {
  session: AuthSessionInfo;
  onUploadFinished: () => void;
}

export const UploadWizard: React.FC<Props> = ({ session, onUploadFinished }) => {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [folderPath, setFolderPath] = useState('');
  const [analysis, setAnalysis] = useState<ProjectAnalyzeResponse | null>(null);
  const [orgs, setOrgs] = useState<GitHubOrg[]>([]);

  const [owner, setOwner] = useState(session.user?.login ?? '');
  const [isOrgOwner, setIsOrgOwner] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [repoCheck, setRepoCheck] = useState<RepoCheckResponse | null>(null);

  const [writeSuggestedGitignore, setWriteSuggestedGitignore] = useState(true);
  const [allowSecretsOverride, setAllowSecretsOverride] = useState(false);
  const [applyConfigPatch, setApplyConfigPatch] = useState(false);
  const [addSpa404Fallback, setAddSpa404Fallback] = useState(false);
  const [addReadmeDemoLink, setAddReadmeDemoLink] = useState(false); // Default OFF per Section 4.10
  const [simulation, setSimulation] = useState<LocalSimulationResult | null>(null);
  const [simBusy, setSimBusy] = useState(false);

  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<UploadProgressEvent | null>(null);
  const [uploadResult, setUploadResult] = useState<UploadJobResult | null>(null);
  const [currentProject, setCurrentProject] = useState<SavedProjectRecord | null>(null);
  const [verifyingReadme, setVerifyingReadme] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<IpcErrorShape | null>(null);

  useEffect(() => {
    window.electronApi.listOrgs().then((res) => {
      if (res.ok && res.data) setOrgs(res.data);
    });
  }, []);

  useEffect(() => {
    return window.electronApi.onUploadProgress((ev) => {
      setProgress(ev);
    });
  }, []);

  const handleSelectFolder = async (): Promise<void> => {
    setError(null);
    const res = await window.electronApi.selectFolder();
    if (!res.ok || !res.data?.folderPath) return;

    const selected = res.data.folderPath;
    setFolderPath(selected);
    const an = await window.electronApi.analyzeProject({
      folderPath: selected,
      owner: owner || session.user?.login
    });
    if (!an.ok || !an.data) {
      setError(an.error ?? { title: 'Analiz Hatası', message: 'Proje klasörü incelenemedi.' });
      return;
    }
    setAnalysis(an.data);
    setRepoName(an.data.suggestedRepoName);
    setSimulation(null);
    setAllowSecretsOverride(false);
    setApplyConfigPatch(false);
  };

  const handleCheckRepoAndReanalyze = async (): Promise<boolean> => {
    setError(null);
    const chk = await window.electronApi.checkRepo({ owner, repo: repoName });
    if (!chk.ok || !chk.data) {
      setError(chk.error ?? { title: 'Kontrol Hatası', message: 'Repo çakışması kontrol edilemedi.' });
      return false;
    }
    setRepoCheck(chk.data);
    if (!chk.data.validation.valid) {
      return false;
    }

    const an = await window.electronApi.analyzeProject({
      folderPath,
      owner,
      repo: chk.data.validation.normalized
    });
    if (an.ok && an.data) {
      setAnalysis(an.data);
    }
    return true;
  };

  const handleRunSimulation = async (): Promise<void> => {
    setError(null);
    setSimBusy(true);
    const res = await window.electronApi.simulateLocal({ folderPath, owner, repo: repoName });
    setSimBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error ?? { title: 'Simülasyon Hatası', message: 'Yerel simülasyon çalıştırılamadı.' });
      return;
    }
    setSimulation(res.data);
  };

  const handleStartUpload = async (): Promise<void> => {
    setError(null);
    const newJobId = `job-${Date.now()}`;
    setJobId(newJobId);
    setUploading(true);
    setUploadResult(null);
    setCurrentProject(null);
    setStep(4);

    const res = await window.electronApi.startUpload({
      jobId: newJobId,
      folderPath,
      owner,
      isOrgOwner,
      repoName,
      description: description || undefined,
      visibility,
      writeSuggestedGitignore,
      allowSecretsOverride,
      applyConfigPatch,
      addSpa404Fallback,
      addReadmeDemoLink,
      runLocalSimulation: false
    });

    setUploading(false);
    if (!res.ok || !res.data) {
      setError(res.error ?? { title: 'Yükleme Hatası', message: 'Yükleme başarısız oldu.' });
      return;
    }
    setUploadResult(res.data);
    if (res.data.ok && res.data.project) {
      setCurrentProject(res.data.project);
      onUploadFinished();
    }
  };

  const handleVerifyAndCommitReadme = async (): Promise<void> => {
    if (!currentProject) return;
    setError(null);
    setVerifyingReadme(true);
    const res = await window.electronApi.reverifyProject({
      projectId: currentProject.id,
      commitToReadme: true
    });
    setVerifyingReadme(false);
    if (!res.ok || !res.data) {
      setError(res.error ?? { title: 'Doğrulama Hatası', message: 'Web arayüzü doğrulanıp README.md\'ye eklenemedi.' });
      return;
    }
    setCurrentProject(res.data);
    onUploadFinished();
  };

  const handleCancelUpload = async (): Promise<void> => {
    if (!jobId) return;
    await window.electronApi.cancelUpload({ jobId });
  };

  const hasSecrets = Boolean(analysis?.preflight.secretScan.hasFindings);
  const hasBlockingLargeFiles = (analysis?.preflight.blockingLargeFiles.length ?? 0) > 0;
  const canStartUpload = !hasBlockingLargeFiles && (!hasSecrets || allowSecretsOverride);

  return (
    <div>
      <div className="stepper">
        <div className={`step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}>1. Proje Klasörü</div>
        <div className={`step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}>2. Repo Ayarları</div>
        <div className={`step-pill ${step === 3 ? 'active' : step > 3 ? 'done' : ''}`}>3. Ön Kontrol &amp; Pages</div>
        <div className={`step-pill ${step === 4 ? 'active' : ''}`}>4. Yükleme &amp; Doğrulama</div>
      </div>

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {step === 1 && (
        <div className="card">
          <h2>1. Yerel Proje Klasörünü Seçin</h2>
          <div className="row" style={{ marginBottom: 14 }}>
            <button
              type="button"
              data-testid="select-folder-btn"
              className="btn btn-primary"
              onClick={handleSelectFolder}
            >
              Klasör Seç...
            </button>
            {folderPath && <code data-testid="selected-folder-path">{folderPath}</code>}
          </div>

          {analysis && (
            <div className="card" style={{ background: '#0f172a' }}>
              <h3>Otomatik Proje Analizi</h3>
              <div className="grid-2">
                <div>
                  <div className="label">Algılanan Proje Türü</div>
                  <strong data-testid="detected-framework">{analysis.detection.displayName}</strong>
                  <p className="muted">{analysis.detection.summary}</p>
                </div>
                <div>
                  <div className="label">Araç Zinciri</div>
                  <div>Paket yöneticisi: <strong>{analysis.detection.packageManager}</strong> {analysis.detection.hasLockfile ? '(lock dosyası var)' : '(lock dosyası yok)'}</div>
                  <div>Node sürümü: <strong>{analysis.detection.nodeVersion}</strong></div>
                  <div>Pages Stratejisi: <strong>{analysis.strategy.strategy}</strong></div>
                </div>
              </div>

              <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  data-testid="wizard-step1-next"
                  className="btn btn-primary"
                  onClick={() => setStep(2)}
                >
                  Devam Et &rarr;
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="card">
          <h2>2. GitHub Repo Ayarları</h2>
          <div className="col" style={{ gap: 14 }}>
            <div>
              <label className="label" htmlFor="owner-select">Hedef Hesap veya Organizasyon</label>
              <select
                id="owner-select"
                className="select"
                value={owner}
                onChange={(e) => {
                  const val = e.target.value;
                  setOwner(val);
                  setIsOrgOwner(val !== session.user?.login);
                }}
              >
                {session.user && <option value={session.user.login}>{session.user.login} (Kişisel Hesap)</option>}
                {orgs.map((o) => (
                  <option key={o.id} value={o.login}>
                    {o.login} (Organizasyon)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="label" htmlFor="repo-name-input">Repo Adı</label>
              <input
                id="repo-name-input"
                data-testid="repo-name-input"
                className="input"
                value={repoName}
                onChange={(e) => setRepoName(e.target.value)}
                placeholder="ornek-proje"
              />
              {repoCheck && !repoCheck.validation.valid && (
                <div className="alert alert-error" style={{ marginTop: 8 }}>
                  {repoCheck.validation.errors.join(' ')}
                </div>
              )}
              {repoCheck?.exists && (
                <div className="alert alert-info" style={{ marginTop: 8 }}>
                  Bu isimde bir repo zaten mevcut ({repoCheck.existingRepoUrl}). Devam ettiğinizde
                  <strong> mevcut repoya güncelleme</strong> akışı çalışacaktır.
                </div>
              )}
            </div>

            <div>
              <label className="label" htmlFor="repo-desc-input">Açıklama (İsteğe bağlı)</label>
              <input
                id="repo-desc-input"
                className="input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Projenin kısa açıklaması"
              />
            </div>

            <div>
              <label className="label">Görünürlük</label>
              <div className="row" style={{ marginTop: 6 }}>
                <label className="checkbox-row">
                  <input
                    type="radio"
                    name="visibility"
                    checked={visibility === 'public'}
                    onChange={() => setVisibility('public')}
                  />
                  <span>Herkese Açık (Public)</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="radio"
                    name="visibility"
                    checked={visibility === 'private'}
                    onChange={() => setVisibility('private')}
                  />
                  <span>Özel (Private)</span>
                </label>
              </div>
              {visibility === 'private' && session.user?.planName === 'free' && analysis?.detection.hasWebUi && (
                <div className="alert alert-warn" style={{ marginTop: 8 }}>
                  Uyarı: Ücretsiz GitHub planında özel (private) repolar için GitHub Pages kullanılamaz.
                </div>
              )}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
              <button type="button" className="btn" onClick={() => setStep(1)}>
                &larr; Geri
              </button>
              <button
                type="button"
                data-testid="wizard-step2-next"
                className="btn btn-primary"
                onClick={async () => {
                  const ok = await handleCheckRepoAndReanalyze();
                  if (ok) setStep(3);
                }}
              >
                Kontrol Et ve Devam Et &rarr;
              </button>
            </div>
          </div>
        </div>
      )}

      {step === 3 && analysis && (
        <div className="col">
          <div className="card">
            <h2>3. Ön Kontroller ve GitHub Pages Yapılandırması</h2>

            {/* Existing .git info */}
            {analysis.preflight.gitInfo.hasGitDir && (
              <div className="alert alert-info">
                <strong>Mevcut .git Deposu Tespit Edildi:</strong> Dal: <code>{analysis.preflight.gitInfo.currentBranch ?? 'yok'}</code>,
                Commit sayısı: <strong>{analysis.preflight.gitInfo.commitCount}</strong>,
                Remote sayısı: <strong>{analysis.preflight.gitInfo.remotes.length}</strong>
                {analysis.preflight.gitInfo.remotes.length > 0 && (
                  <ul className="compact-list">
                    {analysis.preflight.gitInfo.remotes.map((r) => (
                      <li key={r.name}>{r.name}: <code>{r.url}</code></li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* .gitignore suggestion */}
            {!analysis.preflight.hasGitignore && analysis.preflight.suggestedGitignore && (
              <div className="alert alert-warn">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={writeSuggestedGitignore}
                    onChange={(e) => setWriteSuggestedGitignore(e.target.checked)}
                  />
                  <span>Projede <code>.gitignore</code> yok. Önerilen <code>.gitignore</code> dosyası otomatik oluşturulsun.</span>
                </label>
              </div>
            )}

            {/* Large files */}
            {analysis.preflight.sizeWarnings.length > 0 && (
              <div className="alert alert-warn">
                <strong>50 MB Üzeri Dosya Uyarısı:</strong>
                <ul className="compact-list">
                  {analysis.preflight.sizeWarnings.map((f) => (
                    <li key={f.filePath}>{f.filePath} ({f.sizeMB} MB)</li>
                  ))}
                </ul>
              </div>
            )}

            {hasBlockingLargeFiles && (
              <div className="alert alert-error">
                <strong>Push Engellendi — 100 MB Üzeri Dosyalar (Git LFS önerilir):</strong>
                <ul className="compact-list">
                  {analysis.preflight.blockingLargeFiles.map((f) => (
                    <li key={f.filePath}>{f.filePath} ({f.sizeMB} MB)</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Secret scan */}
            {hasSecrets && (
              <div className="alert alert-error">
                <strong>Gizli Bilgi / Anahtar Taraması Bulguları ({analysis.preflight.secretScan.findings.length}):</strong>
                <ul className="compact-list">
                  {analysis.preflight.secretScan.findings.slice(0, 10).map((f, idx) => (
                    <li key={idx}>
                      [{f.source === 'git-history' ? `Git Geçmişi ${f.commitSha ?? ''}` : 'Çalışma Ağacı'}] <code>{f.filePath}</code> — {f.rule}: <code>{f.maskedPreview}</code>
                    </li>
                  ))}
                </ul>
                <label className="checkbox-row" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={allowSecretsOverride}
                    onChange={(e) => setAllowSecretsOverride(e.target.checked)}
                  />
                  <span>Riski anlıyorum; bu bulgulara rağmen yüklemeye devam etmeyi açıkça onaylıyorum.</span>
                </label>
              </div>
            )}

            {/* Pages Strategy & Warnings */}
            <div className="card" style={{ background: '#0f172a' }}>
              <h3>GitHub Pages Stratejisi</h3>
              <p><strong>Seçilen Strateji:</strong> {analysis.strategy.strategy} — {analysis.strategy.reason}</p>
              {analysis.strategy.strategy !== 'none' && (
                <p><strong>Hedef Alt Yol (Base Path):</strong> <code>{analysis.strategy.basePath}</code> | <strong>.nojekyll:</strong> {analysis.strategy.needsNojekyll ? 'Eklenecek' : 'Gerekmez'}</p>
              )}

              {analysis.strategy.warnings.length > 0 && (
                <div className="alert alert-warn">
                  <strong>Pages ve 404 Önleme Uyarıları:</strong>
                  <ul className="compact-list">
                    {analysis.strategy.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {analysis.configPatch && (
                <div style={{ marginTop: 10 }}>
                  <strong>Önerilen Kaynak Yapılandırma Değişikliği (Önce yedek alınır):</strong>
                  <div className="code-box" style={{ marginTop: 6 }}>{analysis.configPatch.unifiedDiff}</div>
                  <label className="checkbox-row" style={{ marginTop: 8 }}>
                    <input
                      type="checkbox"
                      checked={applyConfigPatch}
                      onChange={(e) => setApplyConfigPatch(e.target.checked)}
                    />
                    <span>Bu değişikliği yedek alarak (<code>.bak</code>) uygulamayı onaylıyorum.</span>
                  </label>
                </div>
              )}

              {analysis.detection.router.usesHistoryRouter && (
                <label className="checkbox-row" style={{ marginTop: 10 }}>
                  <input
                    type="checkbox"
                    checked={addSpa404Fallback}
                    onChange={(e) => setAddSpa404Fallback(e.target.checked)}
                  />
                  <span>SPA derin bağlantıları için build sonrası <code>index.html</code> dosyasını <code>404.html</code> olarak kopyala (Uyarı: sayfa açılsa da HTTP durum kodu yine 404 döner).</span>
                </label>
              )}

              <label className="checkbox-row" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={addReadmeDemoLink}
                  onChange={(e) => setAddReadmeDemoLink(e.target.checked)}
                />
                <span>Yayın doğrulandıktan sonra <code>README.md</code> dosyasına "Canlı Demo" bağlantısı ekle (varsayılan kapalı).</span>
              </label>

              {/* Pre-upload local simulation */}
              {analysis.strategy.strategy !== 'none' && analysis.detection.outputDirExists && (
                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    data-testid="run-simulation-btn"
                    className="btn"
                    onClick={handleRunSimulation}
                    disabled={simBusy}
                  >
                    {simBusy ? 'Simüle ediliyor...' : `Yükleme Öncesi Yerel Simülasyon (${analysis.strategy.basePath})`}
                  </button>

                  {simulation && (
                    <div
                      data-testid="simulation-result"
                      className={`alert ${simulation.ok ? 'alert-success' : 'alert-error'}`}
                      style={{ marginTop: 10 }}
                    >
                      <strong>{simulation.summary}</strong>
                      {simulation.brokenAssets.length > 0 && (
                        <ul className="compact-list">
                          {simulation.brokenAssets.map((b, i) => (
                            <li key={i}>
                              <code>{b.reference}</code> (HTTP {b.status}) — {b.probableCause}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
              <button type="button" className="btn" onClick={() => setStep(2)}>
                &larr; Geri
              </button>
              <button
                type="button"
                data-testid="start-upload-btn"
                className="btn btn-primary"
                disabled={!canStartUpload}
                onClick={handleStartUpload}
              >
                GitHub'a Yükle ve Yayınla
              </button>
            </div>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="card">
          <h2>4. Yükleme ve Yayın Sonrası Doğrulama</h2>
          {progress && (
            <div className="col" style={{ marginBottom: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>
                  Adım {progress.step}/{progress.totalSteps}: {progress.phase}
                </strong>
                <span className="muted">{Math.round((progress.step / progress.totalSteps) * 100)}%</span>
              </div>
              <div className="progress-bar-track">
                <div
                  className="progress-bar-fill"
                  style={{ width: `${Math.round((progress.step / progress.totalSteps) * 100)}%` }}
                />
              </div>
              <div className="muted">{progress.message}</div>
            </div>
          )}

          {uploading && (
            <button type="button" className="btn btn-danger" onClick={handleCancelUpload}>
              İşlemi İptal Et
            </button>
          )}

          {uploadResult && !uploadResult.ok && (
            <div className="alert alert-error">
              <strong>{uploadResult.conflict ? 'Dal Çakışması (Force Push Yapılmadı)' : 'Yükleme Tamamlanamadı'}</strong>
              <div>{uploadResult.errorMessage}</div>
              {uploadResult.actionHint && <div style={{ marginTop: 6 }}>{uploadResult.actionHint}</div>}
              {uploadResult.conflictOptions && (
                <ul className="compact-list">
                  {uploadResult.conflictOptions.map((opt) => (
                    <li key={opt}>{opt}</li>
                  ))}
                </ul>
              )}
              <div className="row" style={{ marginTop: 10 }}>
                <button type="button" className="btn" onClick={() => setStep(3)}>
                  Ön Kontrole Dön
                </button>
              </div>
            </div>
          )}

          {uploadResult?.ok && currentProject && (
            <div className="alert alert-success" data-testid="upload-success-panel">
              <h3>Yükleme Tamamlandı</h3>
              <p>
                Repo: <strong>{currentProject.owner}/{currentProject.repo}</strong>
              </p>
              {currentProject.pagesMessage && <p>{currentProject.pagesMessage}</p>}
              {currentProject.readmeLinkCommitted && (currentProject.verifiedWebUrl || currentProject.pagesUrl) && (
                <p data-testid="step4-readme-committed">
                  <strong>README.md&apos;ye commit edildi:</strong>{' '}
                  <code>{currentProject.verifiedWebUrl || currentProject.pagesUrl}</code>
                </p>
              )}
              <div className="row" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => window.electronApi.openExternal({ url: currentProject.repoUrl })}
                >
                  GitHub&apos;da Aç
                </button>
                {currentProject.strategy !== 'none' && (
                  <button
                    type="button"
                    data-testid="step4-verify-readme-btn"
                    className="btn btn-primary"
                    disabled={verifyingReadme}
                    onClick={handleVerifyAndCommitReadme}
                  >
                    {verifyingReadme ? 'Doğrulanıyor ve Commit Ediliyor...' : "Doğrula ve README'ye Ekle"}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="open-web-ui-btn"
                  className="btn btn-success"
                  disabled={
                    currentProject.pagesStatus !== 'live' ||
                    !(currentProject.verifiedWebUrl || currentProject.pagesUrl)
                  }
                  onClick={() => {
                    const targetUrl = currentProject.verifiedWebUrl || currentProject.pagesUrl;
                    if (targetUrl) {
                      window.electronApi.openExternal({ url: targetUrl });
                    }
                  }}
                >
                  Web Arayüzünü Aç
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
