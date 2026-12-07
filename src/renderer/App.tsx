import React, { useCallback, useEffect, useState } from 'react';
import type { AuthSessionInfo } from '../main/auth/auth-service';
import type { SavedProjectRecord } from '../main/store/projects-store';
import { LoginView } from './components/LoginView';
import { UploadWizard } from './components/UploadWizard';
import { ProjectsListView } from './components/ProjectsListView';

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSessionInfo | null>(null);
  const [activeTab, setActiveTab] = useState<'wizard' | 'projects'>('wizard');
  const [projects, setProjects] = useState<SavedProjectRecord[]>([]);
  const [expiredMsg, setExpiredMsg] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    const res = await window.electronApi.listProjects();
    if (res.ok && res.data) {
      setProjects(res.data);
    }
  }, []);

  useEffect(() => {
    window.electronApi.getAuthStatus().then((res) => {
      if (res.ok && res.data) {
        setSession(res.data);
      }
    });
    loadProjects();

    return window.electronApi.onAuthExpired((reason) => {
      setExpiredMsg(reason);
      setSession((prev) =>
        prev
          ? { ...prev, authenticated: false, user: null, method: null, scopes: [] }
          : null
      );
    });
  }, [loadProjects]);

  const handleLogout = async (): Promise<void> => {
    const res = await window.electronApi.logout();
    if (res.ok && res.data) {
      setSession(res.data);
      setExpiredMsg(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>GitHub Proje Yükleyici</span>
          {session?.persistenceMode === 'memory-only' && session.authenticated && (
            <span className="badge badge-unverified" title="safeStorage kullanılamıyor">
              Yalnızca Bellek
            </span>
          )}
        </div>

        {session?.authenticated && (
          <nav className="nav-tabs">
            <button
              type="button"
              data-testid="tab-wizard"
              className={`nav-tab ${activeTab === 'wizard' ? 'active' : ''}`}
              onClick={() => setActiveTab('wizard')}
            >
              Yeni Proje Yükle
            </button>
            <button
              type="button"
              data-testid="tab-projects"
              className={`nav-tab ${activeTab === 'projects' ? 'active' : ''}`}
              onClick={() => {
                setActiveTab('projects');
                loadProjects();
              }}
            >
              Projelerim ({projects.length})
            </button>
          </nav>
        )}

        {session?.authenticated && session.user && (
          <div className="user-pill">
            {session.user.avatarUrl && (
              <img className="avatar" src={session.user.avatarUrl} alt={session.user.login} />
            )}
            <span data-testid="logged-in-user">{session.user.login}</span>
            <button type="button" className="btn" onClick={handleLogout}>
              Çıkış Yap
            </button>
          </div>
        )}
      </header>

      <main className="main-container">
        {!session?.authenticated ? (
          <LoginView
            sessionExpiredMessage={expiredMsg}
            onAuthenticated={(s) => {
              setSession(s);
              setExpiredMsg(null);
              loadProjects();
            }}
          />
        ) : (
          <>
            {session.warnings.length > 0 && (
              <div className="alert alert-warn">
                {session.warnings.map((w, i) => (
                  <div key={i}>{w}</div>
                ))}
              </div>
            )}

            {activeTab === 'wizard' ? (
              <UploadWizard session={session} onUploadFinished={loadProjects} />
            ) : (
              <ProjectsListView projects={projects} onRefresh={loadProjects} />
            )}
          </>
        )}
      </main>
    </div>
  );
};
