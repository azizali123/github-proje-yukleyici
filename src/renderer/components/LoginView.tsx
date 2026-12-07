import React, { useEffect, useState } from 'react';
import type { AuthSessionInfo, ScopeJustification } from '../../main/auth/auth-service';
import type { DeviceFlowStartResult } from '../../main/auth/device-flow';
import type { IpcErrorShape } from '../../main/ipc/channels';
import { ErrorBanner } from './ErrorBanner';

interface Props {
  onAuthenticated: (session: AuthSessionInfo) => void;
  sessionExpiredMessage?: string | null;
}

export const LoginView: React.FC<Props> = ({ onAuthenticated, sessionExpiredMessage }) => {
  const [tab, setTab] = useState<'device' | 'pat'>('device');
  const [includePrivate, setIncludePrivate] = useState(true);
  const [needsWorkflow, setNeedsWorkflow] = useState(true);
  const [justifications, setJustifications] = useState<ScopeJustification[]>([]);
  const [fineGrainedPerms, setFineGrainedPerms] = useState<readonly string[]>([]);
  const [hasClientId, setHasClientId] = useState(false);

  const [deviceInfo, setDeviceInfo] = useState<DeviceFlowStartResult | null>(null);
  const [deviceStatusMsg, setDeviceStatusMsg] = useState<string>('');
  const [patInput, setPatInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<IpcErrorShape | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    window.electronApi.getScopeInfo({ includePrivate, needsWorkflow }).then((res) => {
      if (res.ok && res.data) {
        setJustifications(res.data.justifications);
        setFineGrainedPerms(res.data.fineGrainedPermissions);
        setHasClientId(res.data.hasClientId);
      }
    });
  }, [includePrivate, needsWorkflow]);

  useEffect(() => {
    return window.electronApi.onDeviceFlowStatus((payload) => {
      if (payload.status) {
        setDeviceStatusMsg(payload.status.message);
      }
      if (payload.completedSession) {
        setDeviceInfo(null);
        setBusy(false);
        onAuthenticated(payload.completedSession);
      }
      if (payload.error) {
        setDeviceInfo(null);
        setBusy(false);
        setError(payload.error);
      }
    });
  }, [onAuthenticated]);

  const handleStartDeviceFlow = async (): Promise<void> => {
    setError(null);
    setBusy(true);
    setDeviceStatusMsg('Cihaz kodu alınıyor...');
    const res = await window.electronApi.startDeviceFlow({ includePrivate, needsWorkflow });
    if (!res.ok || !res.data) {
      setBusy(false);
      setError(res.error ?? { title: 'Hata', message: 'Device Flow başlatılamadı.' });
      return;
    }
    setDeviceInfo(res.data.device);
    setDeviceStatusMsg('Tarayıcıda kodu girip onaylayın; onay bekleniyor...');
  };

  const handleCancelDeviceFlow = async (): Promise<void> => {
    await window.electronApi.cancelDeviceFlow();
    setDeviceInfo(null);
    setBusy(false);
    setDeviceStatusMsg('');
  };

  const handleLoginPat = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const res = await window.electronApi.loginWithPat({ token: patInput });
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error ?? { title: 'Giriş Başarısız', message: 'Token doğrulanamadı.' });
      return;
    }
    setPatInput('');
    onAuthenticated(res.data);
  };

  const copyCode = async (): Promise<void> => {
    if (!deviceInfo) return;
    await navigator.clipboard.writeText(deviceInfo.userCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div style={{ maxWidth: 720, margin: '24px auto' }}>
      <div className="card">
        <h2>GitHub Hesabıyla Giriş Yap</h2>
        <p className="muted">
          Token yalnızca ana süreçte (Electron safeStorage ile şifreli) saklanır; arayüz katmanına asla geçirilmez.
        </p>

        {sessionExpiredMessage && (
          <div className="alert alert-warn" role="status">
            {sessionExpiredMessage}
          </div>
        )}

        <ErrorBanner error={error} onDismiss={() => setError(null)} />

        <div className="row" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`btn ${tab === 'device' ? 'btn-primary' : ''}`}
            onClick={() => setTab('device')}
          >
            OAuth Device Flow (Önerilen)
          </button>
          <button
            type="button"
            className={`btn ${tab === 'pat' ? 'btn-primary' : ''}`}
            onClick={() => setTab('pat')}
          >
            Personal Access Token (Yedek)
          </button>
        </div>

        <div className="alert alert-info">
          <strong>İstenen İzinlerin (Scope) Gerekçesi:</strong>
          <ul className="compact-list">
            {justifications.map((j) => (
              <li key={j.scope}>
                <strong>{j.title}:</strong> {j.reason}
              </li>
            ))}
          </ul>
        </div>

        {tab === 'device' ? (
          <div className="col">
            {!hasClientId && (
              <div className="alert alert-warn">
                <code>.env</code> dosyasında <code>GITHUB_CLIENT_ID</code> tanımlı değil. Device Flow için
                OAuth App Client ID ekleyin (client secret gerekmez) veya Personal Access Token sekmesini kullanın.
              </div>
            )}

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={includePrivate}
                onChange={(e) => setIncludePrivate(e.target.checked)}
                disabled={busy}
              />
              <span>Özel (Private) repolara da erişim iste (<code>repo</code>; kapalıysa yalnızca <code>public_repo</code>)</span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={needsWorkflow}
                onChange={(e) => setNeedsWorkflow(e.target.checked)}
                disabled={busy}
              />
              <span>GitHub Actions workflow izni iste (<code>workflow</code> — Vite/React/Next/Astro vb. build projeleri için gerekir)</span>
            </label>

            {!deviceInfo ? (
              <div className="row" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleStartDeviceFlow}
                  disabled={busy}
                >
                  GitHub Device Flow Başlat
                </button>
              </div>
            ) : (
              <div className="card" style={{ background: '#0f172a', marginTop: 12 }}>
                <p>1. Aşağıdaki doğrulama kodunu kopyalayın:</p>
                <div className="row">
                  <span className="device-code" data-testid="device-user-code">
                    {deviceInfo.userCode}
                  </span>
                  <button type="button" className="btn" onClick={copyCode}>
                    {copied ? 'Kopyalandı' : 'Kodu Kopyala'}
                  </button>
                </div>
                <p style={{ marginTop: 12 }}>2. GitHub doğrulama sayfasını açıp kodu onaylayın:</p>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => window.electronApi.openExternal({ url: deviceInfo.verificationUri })}
                  >
                    {deviceInfo.verificationUri} Adresini Aç
                  </button>
                  <button type="button" className="btn btn-danger" onClick={handleCancelDeviceFlow}>
                    İptal Et
                  </button>
                </div>
                <p className="muted" style={{ marginTop: 10 }}>
                  Durum: {deviceStatusMsg}
                </p>
                <p className="muted">
                  Not: Organizasyon hesabına yükleme yapacaksanız ve organizasyon OAuth App onayı gerektiriyorsa,
                  organizasyon yöneticisinin uygulamayı onaylaması gerekir.
                </p>
              </div>
            )}
          </div>
        ) : (
          <form onSubmit={handleLoginPat} className="col">
            <label className="label" htmlFor="pat-input">
              Personal Access Token (Öncelikli: Classic PAT — <code>repo</code> + <code>workflow</code>)
            </label>
            <input
              id="pat-input"
              data-testid="pat-input"
              type="password"
              className="input"
              placeholder="ghp_... veya github_pat_..."
              value={patInput}
              onChange={(e) => setPatInput(e.target.value)}
              autoComplete="off"
            />
            <div className="row">
              <button
                type="submit"
                data-testid="pat-submit-btn"
                className="btn btn-primary"
                disabled={busy || !patInput.trim()}
              >
                {busy ? 'Doğrulanıyor...' : 'Token ile Giriş Yap'}
              </button>
            </div>

            <details style={{ marginTop: 10 }}>
              <summary style={{ cursor: 'pointer', color: '#93c5fd', fontWeight: 600 }}>
                Fine-Grained PAT kullanmak istiyorsanız gereken izinler
              </summary>
              <div className="muted" style={{ marginTop: 8 }}>
                Resmî GitHub dokümantasyonuna göre yeni repo oluşturma, workflow push, Pages ve Actions için:
                <ul className="compact-list">
                  {fineGrainedPerms.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
                İzin hatası alırsanız Classic PAT (<code>repo</code> + <code>workflow</code>) kullanmanız önerilir.
              </div>
            </details>
          </form>
        )}
      </div>
    </div>
  );
};
