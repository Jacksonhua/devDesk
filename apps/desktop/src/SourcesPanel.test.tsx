import { useState } from 'react';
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

function makeApi(overrides: Partial<DesktopApi> = {}): DesktopApi {
  return {
    setSourceEnabled: vi.fn(),
    refreshSource: vi.fn(),
    ...overrides,
  } as unknown as DesktopApi;
}

function SourcesHarness({
  api,
  initialSources,
}: {
  api: DesktopApi;
  initialSources: Source[];
}): React.ReactElement {
  const [sources, setSources] = useState<Source[]>(initialSources);
  return (
    <SourcesPanel
      api={api}
      sources={sources}
      onSourceUpdated={(updated) => {
        setSources((current) => current.map((source) => (
          source.id === updated.id ? updated : source
        )));
      }}
    />
  );
}

function row(sourceId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-source-id="${sourceId}"]`);
  if (!element) throw new Error(`source row ${sourceId} is not rendered`);
  return element;
}

describe('Settings source rows', () => {
  it('shows concise state by default and expands separate health, sync and freshness facts', async () => {
    const api = makeApi();
    render(<SourcesHarness api={api} initialSources={[makeScanner(), makeSource()]} />);

    const git = within(row('git'));
    expect(git.getByRole('heading', { name: 'Git' })).toBeTruthy();
    expect(git.getByText('可用')).toBeTruthy();
    expect(git.getByText('已过期')).toBeTruthy();
    expect(git.getByText('部分完成')).toBeTruthy();
    expect(git.queryByText('AVAILABLE')).toBeNull();
    expect(git.queryByText('同步历史（1）')).toBeNull();

    fireEvent.click(git.getByRole('button', { name: '查看 Git 的详情' }));
    expect(row('git').getAttribute('data-health')).toBe('AVAILABLE');
    expect(row('git').getAttribute('data-freshness')).toBe('STALE');
    expect(git.getByText('AVAILABLE')).toBeTruthy();
    expect(git.getAllByText('STALE').length).toBeGreaterThanOrEqual(2);
    expect(git.getByText('PARTIAL')).toBeTruthy();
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

    fireEvent.click(screen.getByRole('button', { name: '查看 Project Scanner 的详情' }));
    const scanner = within(row('project_scanner'));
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
    const api = makeApi({ refreshSource, setSourceEnabled });
    render(<SourcesHarness api={api} initialSources={[initial]} />);

    fireEvent.click(screen.getByRole('button', { name: '查看 Git 的详情' }));
    fireEvent.click(screen.getByRole('button', { name: '手动刷新 Git' }));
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

  it('keeps the open detail visible and shows an inline error when refresh fails', async () => {
    const refreshSource = vi.fn().mockRejectedValue(new Error('Git 健康检查失败'));
    const api = makeApi({ refreshSource });
    render(<SourcesHarness api={api} initialSources={[makeSource()]} />);

    fireEvent.click(screen.getByRole('button', { name: '查看 Git 的详情' }));
    const refreshButton = screen.getByRole('button', { name: '手动刷新 Git' });
    fireEvent.click(refreshButton);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Git 健康检查失败')).toBeTruthy();
    expect(screen.getByText('PARTIAL')).toBeTruthy();
    expect(screen.getAllByText('Beta · F:\\work\\beta').length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: '手动刷新 Git' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a load error and exposes retry without inventing source rows', () => {
    const onRetry = vi.fn();
    const api = makeApi();
    const { rerender } = render(
      <SourcesPanel api={api} sources={null} error="database locked" onSourceUpdated={vi.fn()} onRetry={onRetry} />,
    );

    expect(screen.getByText('无法读取来源状态')).toBeTruthy();
    expect(screen.getByText('database locked')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(
      <SourcesPanel api={api} sources={[makeSource()]} onSourceUpdated={vi.fn()} />,
    );
    expect(screen.getByRole('heading', { name: 'Git' })).toBeTruthy();
  });

  it('does not repeat GitHub as a source card in the data-source section', () => {
    const github = makeSource({
      id: 'github',
      sourceType: 'GITHUB',
      displayName: 'GitHub',
    });
    render(<SourcesHarness api={makeApi()} initialSources={[github]} />);

    expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: '启用 GitHub' })).toBeNull();
    expect(screen.getByText('还没有其他可管理的本地数据源。')).toBeTruthy();
    expect(screen.getByText('GitHub 数据源的状态与启停由上方 GitHub 模块统一管理。')).toBeTruthy();
  });
});
