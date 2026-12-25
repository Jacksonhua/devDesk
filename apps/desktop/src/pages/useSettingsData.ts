import { useCallback, useEffect, useRef, useState } from 'react';

import {
  errorMessage,
  type DesktopApi,
  type GitHubConnection,
  type GitHubRepo,
  type GitHubRepositoryCatalog,
  type HealthReport,
  type PersistenceCheck,
  type Project,
  type Source,
} from '../api';
import { useAfterAutoRefresh } from '../autoRefresh';

export interface SettingsDataErrors {
  health: string | null;
  checks: string | null;
  sources: string | null;
  connection: string | null;
  githubRepos: string | null;
  catalog: string | null;
  projects: string | null;
}

export interface SettingsData {
  health: HealthReport | null;
  checks: PersistenceCheck[];
  sources: Source[] | null;
  connection: GitHubConnection | null;
  githubRepos: GitHubRepo[] | null;
  catalog: GitHubRepositoryCatalog | null;
  projects: Project[] | null;
  errors: SettingsDataErrors;
  /** Initial read only; later refreshes keep the current values visible. */
  loading: boolean;
  refreshing: boolean;
  catalogLoading: boolean;
  refresh: () => Promise<void>;
  updateSource: (source: Source) => void;
  addCheck: (check: PersistenceCheck) => void;
}

const EMPTY_ERRORS: SettingsDataErrors = {
  health: null,
  checks: null,
  sources: null,
  connection: null,
  githubRepos: null,
  catalog: null,
  projects: null,
};

const INITIAL_STATE: Omit<SettingsData, 'refresh' | 'updateSource' | 'addCheck'> = {
  health: null,
  checks: [],
  sources: null,
  connection: null,
  githubRepos: null,
  catalog: null,
  projects: null,
  errors: EMPTY_ERRORS,
  loading: true,
  refreshing: false,
  catalogLoading: false,
};

/**
 * Loads the Settings overview from existing read APIs. Sections fail
 * independently: one rejected IPC call never hides the others or turns an
 * unknown status into an invented healthy/empty value. A refresh keeps the
 * last successful values visible until its replacement arrives.
 */
export function useSettingsData(api: DesktopApi): SettingsData {
  const [state, setState] = useState(INITIAL_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  const generationRef = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++generationRef.current;
    const previous = stateRef.current;
    setState((current) => ({
      ...current,
      refreshing: true,
      catalogLoading: current.connection?.state === 'CONNECTED',
    }));

    const [health, checks, sources, connection, githubRepos, projects] = await Promise.allSettled([
      api.getHealth(),
      api.listPersistenceChecks(),
      api.listSources(),
      api.getGitHubConnection(),
      api.listGithubRepos(),
      api.listProjects(),
    ]);
    if (generation !== generationRef.current) return;

    const errors: SettingsDataErrors = { ...previous.errors };
    const take = <T,>(
      result: PromiseSettledResult<T>,
      errorKey: keyof SettingsDataErrors,
      fallback: T,
    ): T => {
      if (result.status === 'fulfilled') {
        errors[errorKey] = null;
        return (result.value ?? fallback) as T;
      }
      errors[errorKey] = errorMessage(result.reason);
      return fallback;
    };

    const nextHealth = take(health, 'health', previous.health);
    const nextChecks = take(checks, 'checks', previous.checks);
    const nextSources = take(sources, 'sources', previous.sources);
    const nextConnection = take(connection, 'connection', previous.connection);
    const nextRepos = take(githubRepos, 'githubRepos', previous.githubRepos);
    const nextProjects = take(projects, 'projects', previous.projects);
    const connected = nextConnection?.state === 'CONNECTED';

    // Show the loaded connection/repository data while the optional network
    // catalog read (the authorized-repository count) is still in flight.
    setState((current) => ({
      ...current,
      health: nextHealth,
      checks: nextChecks,
      sources: nextSources,
      connection: nextConnection,
      githubRepos: nextRepos,
      projects: nextProjects,
      errors: { ...errors },
      loading: false,
      refreshing: connected,
      catalogLoading: connected,
      ...(connected ? {} : { catalog: null }),
    }));

    if (!connected) {
      setState((current) => ({
        ...current,
        catalog: null,
        errors: { ...current.errors, catalog: null },
        refreshing: false,
      }));
      return;
    }

    try {
      const catalog = await api.listGithubAvailableRepositories();
      if (generation !== generationRef.current) return;
      setState((current) => ({
        ...current,
        catalog,
        errors: { ...current.errors, catalog: null },
        loading: false,
        refreshing: false,
        catalogLoading: false,
      }));
    } catch (error) {
      if (generation !== generationRef.current) return;
      setState((current) => ({
        ...current,
        catalog: null,
        errors: { ...current.errors, catalog: errorMessage(error) },
        loading: false,
        refreshing: false,
        catalogLoading: false,
      }));
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    return () => {
      generationRef.current += 1;
    };
  }, [refresh]);

  useAfterAutoRefresh(() => {
    void refresh();
  });

  const updateSource = useCallback((updated: Source) => {
    setState((current) => ({
      ...current,
      sources:
        current.sources === null
          ? current.sources
          : current.sources.map((source) => (source.id === updated.id ? updated : source)),
    }));
  }, []);

  const addCheck = useCallback((check: PersistenceCheck) => {
    setState((current) => ({
      ...current,
      checks: [check, ...current.checks],
    }));
  }, []);

  return { ...state, refresh, updateSource, addCheck };
}
