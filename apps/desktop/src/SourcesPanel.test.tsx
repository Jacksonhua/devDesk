import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type {
  DesktopApi,
  Source,
  SourceSyncRecord,
} from './api';
import { SourcesPanel } from './pages/SourcesPanel';

const T0 = 1_797_610_000_000;
const GAP_MESSAGE = '工作副本目录不存在或当前不可访问。';

function makeRecord(overrides: Partial<SourceSyncRecord> = {}): SourceSyncRecord {
  return {
    id: 'sync-1',
    sourceId: 'git',
    startedAt: T0,
    finishedAt: T0 + 20,
    result: 'PARTIAL',
    error: null,
    coverage: [
      {
        scopeKey: 'project_path:a',
        scopeLabel: 'Alpha · F:\\work\\alpha',
        refreshed: true,
        confirmedAt: T0,
        reason: null,
      },
      {
        scopeKey: 'project_path:b',
        scopeLabel: 'Beta · F:\\work\\beta',
        refreshed: false,
        confirmedAt: null,
        reason: { code: 'worktree-unavailable', message: GAP_MESSAGE },
      },
    ],
    ...overrides,
  };
}

function makeSource(overrides: Partial<Source> = {}): Source {
  const latestSync = makeRecord();
  return {
    id: 'git',
    sourceType: 'GIT',
    providerKey: null,
    displayName: 'Git',
    enabled: true,
    health: { status: 'AVAILABLE', reason: null, checkedAt: T0 },
    refreshIntervalMs: 300_000,
    ttlMs: 900_000,
    freshness: 'STALE',
    lastSuccessAt: T0,
    latestSync,
    history: [latestSync],
    scopes: [
      {
        scopeKey: 'project_path:a',
        scopeLabel: 'Alpha · F:\\work\\alpha',
        lastConfirmedAt: T0,
        freshness: 'FRESH',
        refreshedInLatest: true,
        reason: null,
      },
      {
        scopeKey: 'project_path:b',
        scopeLabel: 'Beta · F:\\work\\beta',
        lastConfirmedAt: T0 - 400_000,
        freshness: 'STALE',
        refreshedInLatest: false,
        reason: { code: 'worktree-unavailable', message: GAP_MESSAGE },
      },
    ],
    ...overrides,
  };
}

function makeScanner(overrides: Partial<Source> = {}): Source {
  return makeSource({
    id: 'project_scanner',
    sourceType: 'PROJECT_SCANNER',
    displayName: 'Project Scanner',
    refreshIntervalMs: 900_000,
    ttlMs: 1_800_000,
    health: { status: 'UNKNOWN', reason: null, checkedAt: null },
    freshness: 'UNVERIFIED',
    lastSuccessAt: null,
    latestSync: null,
    history: [],
    scopes: [],
    ...overrides,
  });
}

function makeApi(overrides: {
  listSources: ReturnType<typeof vi.fn>;
  setSourceEnabled?: ReturnType<typeof vi.fn>;
  refreshSource?: ReturnType<typeof vi.fn>;
}): DesktopApi {
  return {
    listSources: overrides.listSources,
    setSourceEnabled: overrides.setSourceEnabled ?? vi.fn(),
    refreshSource: overrides.refreshSource ?? vi.fn(),
  } as unknown as DesktopApi;
}

function card(sourceId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-source-id="${sourceId}"]`);
  if (!element) throw new Error(`source card ${sourceId} is not rendered`);
  return element;
}

describe('SourcesPanel', () => {
  it('shows health, sync result, coverage gaps and freshness as separate facts', async () => {
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([makeScanner(), makeSource()]),
    });
    render(<SourcesPanel api={api} />);

    await screen.findByRole('heading', { name: 'Git' });
    const git = within(card('git'));
    expect(card('git').getAttribute('data-health')).toBe('AVAILABLE');
    expect(card('git').getAttribute('data-freshness')).toBe('STALE');
    expect(git.getByText('AVAILABLE')).toBeTruthy();
    expect(git.getAllByText('STALE').length).toBeGreaterThanOrEqual(2);
    expect(git.getByText('PARTIAL')).toBeTruthy();
    expect(git.getByText('部分完成')).toBeTruthy();
    expect(git.getAllByText('Alpha · F:\\work\\alpha').length).toBeGreaterThan(0);
    expect(git.getAllByText('Beta · F:\\work\\beta').length).toBeGreaterThan(0);
    expect(git.getAllByText(GAP_MESSAGE).length).toBeGreaterThan(0);
    expect(git.getByText('已刷新')).toBeTruthy();
    expect(git.getAllByText(/未覆盖/).length).toBeGreaterThan(0);
    expect(git.getByText('同步历史（1）')).toBeTruthy();
    expect(git.getByText('内部刷新周期：5 分钟（只读）')).toBeTruthy();
    expect(git.getByText('内部 TTL：15 分钟（只读）')).toBeTruthy();
    expect(git.queryByRole('spinbutton')).toBeNull();
    expect(git.queryByRole('textbox')).toBeNull();

    const scanner = within(card('project_scanner'));
    expect(card('project_scanner').getAttribute('data-health')).toBe('UNKNOWN');
    expect(card('project_scanner').getAttribute('data-freshness')).toBe('UNVERIFIED');
    expect(scanner.getByText('UNKNOWN')).toBeTruthy();
    expect(scanner.getByText('UNVERIFIED')).toBeTruthy();
    expect(scanner.getByText('尚无同步记录。')).toBeTruthy();
    expect(scanner.getByText('尚无当前覆盖范围。')).toBeTruthy();
    expect(scanner.queryByText('FRESH')).toBeNull();
    expect(scanner.queryByText('AVAILABLE')).toBeNull();
  });

  it('refreshes and toggles through IPC and renders the returned Source', async () => {
    const initial = makeSource();
    const successRecord = makeRecord({
      id: 'sync-2',
      result: 'SUCCEEDED',
      coverage: initial.latestSync!.coverage.map((coverage) => ({
        ...coverage,
        refreshed: true,
        confirmedAt: T0 + 1_000,
        reason: null,
      })),
    });
    const refreshed = makeSource({
      latestSync: successRecord,
      history: [successRecord, initial.latestSync!],
      lastSuccessAt: T0 + 1_000,
      freshness: 'FRESH',
      health: { status: 'AVAILABLE', reason: null, checkedAt: T0 + 1_000 },
      scopes: initial.scopes.map((scope) => ({
        ...scope,
        lastConfirmedAt: T0 + 1_000,
        freshness: 'FRESH',
        refreshedInLatest: true,
        reason: null,
      })),
    });
    const disabled = { ...refreshed, enabled: false };
    const refreshSource = vi.fn().mockResolvedValue(refreshed);
    const setSourceEnabled = vi.fn().mockResolvedValue(disabled);
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([initial]),
      refreshSource,
      setSourceEnabled,
    });
    render(<SourcesPanel api={api} />);

    const refreshButton = await screen.findByRole('button', { name: '手动刷新 Git' });
    fireEvent.click(refreshButton);
    await waitFor(() => expect(refreshSource).toHaveBeenCalledWith('git'));
    await waitFor(() => expect(screen.getAllByText('完整成功').length).toBeGreaterThan(0));
    expect(screen.getAllByText('SUCCEEDED').length).toBeGreaterThan(0);
    expect(screen.getByText('同步历史（2）')).toBeTruthy();

    const checkbox = screen.getByRole('checkbox', { name: '启用 Git' }) as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    await waitFor(() => expect(setSourceEnabled).toHaveBeenCalledWith('git', false));
    await waitFor(() => {
      expect((screen.getByRole('checkbox', { name: '启用 Git' }) as HTMLInputElement).checked).toBe(false);
    });
    expect((screen.getByRole('button', { name: '手动刷新 Git' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('来源已停用；启用后才能刷新。')).toBeTruthy();
  });

  it('keeps the existing diagnostics and shows an inline error when refresh fails', async () => {
    const refreshSource = vi.fn().mockRejectedValue(new Error('Git 健康检查失败'));
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([makeSource()]),
      refreshSource,
    });
    render(<SourcesPanel api={api} />);

    const refreshButton = await screen.findByRole('button', { name: '手动刷新 Git' });
    fireEvent.click(refreshButton);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Git 健康检查失败')).toBeTruthy();
    expect(screen.getByText('PARTIAL')).toBeTruthy();
    expect(screen.getAllByText('Beta · F:\\work\\beta').length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: '手动刷新 Git' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows an independent load error and recovers on retry', async () => {
    const listSources = vi
      .fn()
      .mockRejectedValueOnce(new Error('database locked'))
      .mockResolvedValueOnce([makeSource()]);
    const api = makeApi({ listSources });
    render(<SourcesPanel api={api} />);

    expect(await screen.findByText('无法读取来源状态')).toBeTruthy();
    expect(screen.getByText('database locked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('heading', { name: 'Git' })).toBeTruthy();
    expect(listSources).toHaveBeenCalledTimes(2);
  });

  it('delegates GitHub source authorization and refresh to the connection panel', async () => {
    const github = makeSource({
      id: 'github',
      sourceType: 'GITHUB',
      displayName: 'GitHub',
    });
    const api = makeApi({
      listSources: vi.fn().mockResolvedValue([github]),
    });
    render(<SourcesPanel api={api} />);

    expect(await screen.findByRole('heading', { name: 'GitHub' })).toBeTruthy();
    expect(screen.getByText('GitHub 的授权与刷新由“GitHub 连接”管理。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '手动刷新 GitHub' })).toBeNull();
  });
});
