import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';

import './styles.css';
import { AppShell } from './AppShell';
import { StartupGate } from './StartupGate';
import { tauriApi, type DesktopApi } from './api';
import { MODULES, type PlaceholderKey } from './navigation';
import { ModulePlaceholder } from './pages/ModulePlaceholder';
import DiagnosticsPage from './pages/DiagnosticsPage';
import OverviewPage from './pages/OverviewPage';
import ProjectsPage from './pages/ProjectsPage';
import ProjectDetailPage from './pages/ProjectDetailPage';
import TasksPage from './pages/TasksPage';
import ActivityPage from './pages/ActivityPage';
import GitHubPage from './pages/GitHubPage';
import GitHubRepoDetailPage from './pages/GitHubRepoDetailPage';
import GitHubPullRequestsPage from './pages/GitHubPullRequestsPage';
import GitHubPullRequestDetailPage from './pages/GitHubPullRequestDetailPage';
import GitHubIssuesPage from './pages/GitHubIssuesPage';
import GitHubIssueDetailPage from './pages/GitHubIssueDetailPage';

interface AppProps {
  api?: DesktopApi;
}

const PLACEHOLDER_KEYS: PlaceholderKey[] = ['agents'];

export function ApplicationRoutes({ api = tauriApi }: AppProps) {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate to={MODULES.settings.path} replace />} />
        {PLACEHOLDER_KEYS.map((key) => (
          <Route key={key} path={MODULES[key].path.slice(1)} element={<ModulePlaceholder moduleKey={key} />} />
        ))}
        <Route path="overview" element={<OverviewPage api={api} />} />
        <Route path="projects" element={<ProjectsPage api={api} />} />
        <Route path="projects/:projectId" element={<ProjectDetailPage api={api} />} />
        <Route path="tasks" element={<TasksPage api={api} />} />
        <Route path="activity" element={<ActivityPage api={api} />} />
        <Route path="github" element={<GitHubPage api={api} />} />
        <Route path="github/pull-requests" element={<GitHubPullRequestsPage api={api} />} />
        <Route
          path="github/pull-requests/:repositoryId/:pullRequestId"
          element={<GitHubPullRequestDetailPage api={api} />}
        />
        <Route path="github/issues" element={<GitHubIssuesPage api={api} />} />
        <Route
          path="github/issues/:repositoryId/:issueId"
          element={<GitHubIssueDetailPage api={api} />}
        />
        <Route path="github/:repositoryId" element={<GitHubRepoDetailPage api={api} />} />
        <Route path="settings" element={<DiagnosticsPage api={api} />} />
        <Route path="*" element={<Navigate to={MODULES.settings.path} replace />} />
      </Route>
    </Routes>
  );
}

export default function App({ api = tauriApi }: AppProps) {
  return (
    <HashRouter>
      <StartupGate api={api}>
        <ApplicationRoutes api={api} />
      </StartupGate>
    </HashRouter>
  );
}
