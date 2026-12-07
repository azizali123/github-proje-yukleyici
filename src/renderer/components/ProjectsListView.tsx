import React, { useState } from 'react';
import type { SavedProjectRecord } from '../../main/store/projects-store';
import type { IpcErrorShape } from '../../main/ipc/channels';
import { ErrorBanner } from './ErrorBanner';

interface Props {
  projects: SavedProjectRecord[];
  onRefresh: () => void;
}

const BADGE_MAP: Record<SavedProjectRecord['pagesStatus'], { label: string; cls: string }> = {
  live: { label: 'Yayında', cls: 'badge-live' },
  building: { label: 'Hazırlanıyor', cls: 'badge-building' },
  live_broken: { label: 'Yayında ama bozuk', cls: 'badge-broken' },
  unverified: { label: 'Doğrulanamadı', cls: 'badge-unverified' },
  none: { label: 'Yok', cls: 'badge-none' }
};

export const ProjectsListView: React.FC<Props> = ({ projects, onRefresh }) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<IpcErrorShape | null>(null);
  const [pendingDomain, setPendingDomain] = useState<{ url: string; hostname: string } | null>(null);

  const handleOpenExternal = async (url: string, approveCustomDomain = false): Promise<void> => {
    setError(null);
    const res = await window.electronApi.openExternal({ url, approveCustomDomain });
    if (!res.ok || !res.data) {
      setError(res.error ?? { title: 'Bağlantı Açılamadı', message: 'Dış bağlantı doğrulanamadı.' });
      return;
    }
    if (!res.data.opened && res.data.requiresCustomDomainApproval && res.data.hostname) {
      setPendingDomain({ url, hostname: res.data.hostname });
      return;
    }
    if (!res.data.opened) {
      setError({ title: 'Güvenlik Politikası Engelledi', message: res.data.reason ?? 'Bağlantı izinli değil.' });
    } else {
      setPendingDomain(null);
    }
  };

  const handleReverify = async (projectId: string): Promise<void> => {
    setError(null);
    setBusyId(projectId);
    const res = await window.electronApi.reverifyProject({ projectId });
    setBusyId(null);
    if (!res.ok) {
      setError(res.error ?? { title: 'Doğrulama Hatası', message: 'Site yeniden doğrulanamadı.' });
      return;
    }
    onRefresh();
  };

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14 }}>
        <h2 style={{ margin: 0 }}>Projelerim</h2>
        <button type="button" className="btn" onClick={onRefresh}>
          Listeyi Yenile
        </button>
      </div>

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      {pendingDomain && (
        <div className="alert alert-warn">
          <strong>Özel Alan Adı Onayı:</strong> <code>{pendingDomain.hostname}</code> alan adı varsayılan{' '}
          <code>github.com</code> / <code>*.github.io</code> listesinde değil. İzinli listeye ekleyip tarayıcıda açmak istiyor musunuz?
          <div className="row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => handleOpenExternal(pendingDomain.url, true)}
            >
              Onayla ve Aç
            </button>
            <button type="button" className="btn" onClick={() => setPendingDomain(null)}>
              Vazgeç
            </button>
          </div>
        </div>
      )}

      {projects.length === 0 ? (
        <div className="card">
          <p className="muted">Henüz bu uygulamadan yüklenmiş bir proje bulunmuyor. "Yeni Proje Yükle" sekmesinden başlayabilirsiniz.</p>
        </div>
      ) : (
        projects.map((p) => {
          const badge = BADGE_MAP[p.pagesStatus];
          return (
            <div className="card" key={p.id} data-testid={`project-card-${p.repo}`}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="row">
                  <strong style={{ fontSize: '1.05rem' }}>{p.owner}/{p.repo}</strong>
                  <span className="badge badge-none">{p.visibility === 'private' ? 'Private' : 'Public'}</span>
                  <span className={`badge ${badge.cls}`} data-testid={`pages-badge-${p.repo}`}>
                    {badge.label}
                  </span>
                </div>
                <span className="muted">
                  Son yükleme: {new Date(p.lastUploadedAt).toLocaleString('tr-TR')}
                </span>
              </div>

              {p.pagesMessage && <p className="muted" style={{ margin: '8px 0' }}>{p.pagesMessage}</p>}

              {p.brokenAssets.length > 0 && (
                <div className="alert alert-error" style={{ marginTop: 8 }}>
                  <strong>404 Veren Varlıklar ({p.brokenAssets.length}):</strong>
                  <ul className="compact-list">
                    {p.brokenAssets.slice(0, 6).map((b, i) => (
                      <li key={i}>
                        <code>{b.reference}</code> (HTTP {b.status}) — {b.probableCause}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="row" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => handleOpenExternal(p.repoUrl)}
                >
                  GitHub'da Aç
                </button>
                <button
                  type="button"
                  data-testid={`card-open-web-${p.repo}`}
                  className="btn btn-success"
                  disabled={p.pagesStatus !== 'live' || !p.pagesUrl}
                  onClick={() => p.pagesUrl && handleOpenExternal(p.pagesUrl)}
                >
                  Web Arayüzünü Aç
                </button>
                {p.pagesUrl && (
                  <button
                    type="button"
                    className="btn"
                    disabled={busyId === p.id}
                    onClick={() => handleReverify(p.id)}
                  >
                    {busyId === p.id ? 'Doğrulanıyor...' : 'Yeniden Doğrula'}
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
};
