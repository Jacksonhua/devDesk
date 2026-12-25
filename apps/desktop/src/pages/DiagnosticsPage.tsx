import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

import { tauriApi, type DesktopApi } from '../api';
import { StatePanel } from '../ui';
import { ThemeToggleButton } from '../ThemeToggleButton';
import { SettingsAlert } from './SettingsAlert';
import { SettingsGitHubSection } from './SettingsGitHubSection';
import { SettingsLocalDiagnostics } from './SettingsLocalDiagnostics';
import { SourcesPanel } from './SourcesPanel';
import { buildSettingsAlerts, type SettingsAlertItem } from './settingsModel';
import { useSettingsData } from './useSettingsData';
import './settings.css';

interface DiagnosticsPageProps {
  api?: DesktopApi;
}

interface ActiveTarget {
  id: string;
  nonce: number;
}

export default function DiagnosticsPage({ api = tauriApi }: DiagnosticsPageProps) {
  const data = useSettingsData(api);
  const location = useLocation();
  const [localExpanded, setLocalExpanded] = useState(false);
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);
  const [activeTarget, setActiveTarget] = useState<ActiveTarget | null>(null);
  const nonce = useRef(0);

  const requestedGithubConnection =
    (location.state as { scrollTo?: unknown } | null)?.scrollTo === 'github-connection';

  const alertView = useMemo(
    () => buildSettingsAlerts({
      health: data.health,
      sources: data.sources,
      githubRepos: data.githubRepos,
    }),
    [data.health, data.sources, data.githubRepos],
  );

  let localStateLabel = '本地状态未知';
  let localStateTone = 'unknown';
  if (data.loading && data.health === null) {
    localStateLabel = '正在检查…';
  } else if (data.health?.state === 'ready') {
    localStateLabel = '本地就绪';
    localStateTone = 'ready';
  } else if (data.health?.state === 'attention') {
    localStateLabel = '本地需要检查';
    localStateTone = 'attention';
  }

  useEffect(() => {
    if (!requestedGithubConnection || data.loading) return undefined;
    const timer = window.setTimeout(() => {
      document.getElementById('settings-github-section')?.scrollIntoView?.({ block: 'start' });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [requestedGithubConnection, data.loading, location.key]);

  useEffect(() => {
    if (activeTarget === null) return undefined;
    const focusTimer = window.setTimeout(() => {
      const target = document.getElementById(activeTarget.id);
      target?.scrollIntoView?.({ block: 'start' });
      target?.focus?.({ preventScroll: true });
    }, 0);
    const clearTimer = window.setTimeout(() => {
      setActiveTarget((current) => (current?.nonce === activeTarget.nonce ? null : current));
    }, 2600);
    return () => {
      window.clearTimeout(focusTimer);
      window.clearTimeout(clearTimer);
    };
  }, [activeTarget]);

  function locate(item: SettingsAlertItem) {
    if (item.area === 'local') setLocalExpanded(true);
    if (item.area === 'source' && item.sourceId !== null) setExpandedSourceId(item.sourceId);
    setActiveTarget({ id: item.targetId, nonce: ++nonce.current });
  }

  const highlightedSourceId =
    activeTarget?.id.startsWith('settings-source-')
      ? activeTarget.id.slice('settings-source-'.length)
      : null;

  return (
    <div className="page-frame settings-page">
      <header className="settings-page-header">
        <div>
          <h1 id="page-title">Settings</h1>
          <p>连接、数据同步与本地状态</p>
        </div>
        <div className="settings-header-actions">
          <span
            className={`settings-local-state is-${localStateTone}`}
            role="status"
            aria-live="polite"
          >
            {localStateLabel}
          </span>
          <ThemeToggleButton />
        </div>
      </header>

      {data.loading ? (
        <StatePanel
          kind="loading"
          title="正在读取本地状态…"
          description="正在读取本地数据库与设置概述。"
        />
      ) : (
        <>
          {alertView && <SettingsAlert view={alertView} onLocate={locate} />}

          <SettingsGitHubSection
            api={api}
            connection={data.connection}
            connectionError={data.errors.connection}
            sources={data.sources}
            sourcesError={data.errors.sources}
            githubRepos={data.githubRepos}
            githubReposError={data.errors.githubRepos}
            catalog={data.catalog}
            catalogError={data.errors.catalog}
            catalogLoading={data.catalogLoading}
            projects={data.projects}
            projectsError={data.errors.projects}
            highlighted={activeTarget?.id === 'settings-github-section'}
            openManagementOnMount={requestedGithubConnection}
            onRefresh={data.refresh}
            onSourceUpdated={data.updateSource}
          />

          <SourcesPanel
            api={api}
            sources={data.sources}
            error={data.errors.sources}
            onRetry={() => { void data.refresh(); }}
            onSourceUpdated={data.updateSource}
            expandedSourceId={expandedSourceId}
            onExpandedChange={setExpandedSourceId}
            highlightedSourceId={highlightedSourceId}
          />

          <SettingsLocalDiagnostics
            api={api}
            health={data.health}
            healthError={data.errors.health}
            checks={data.checks}
            checksError={data.errors.checks}
            expanded={localExpanded}
            refreshing={data.refreshing}
            highlighted={activeTarget?.id === 'settings-local-diagnostics'}
            onExpandedChange={setLocalExpanded}
            onRefresh={data.refresh}
            onCheckAdded={data.addCheck}
          />
        </>
      )}
    </div>
  );
}
