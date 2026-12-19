import type { DataFreshness, Source, SourceHealthStatus, SyncResult } from '../api';
import type { BadgeTone } from '../ui';

/** Raw enum values stay visible next to these Chinese labels; status never relies on color. */
export const GITHUB_HEALTH_LABEL: Record<SourceHealthStatus, string> = {
  AVAILABLE: '可用',
  UNAVAILABLE: '不可用',
  PERMISSION_DENIED: '权限被拒绝',
  UNSUPPORTED: '不支持',
  ERROR: '错误',
  UNKNOWN: '未知',
};

export const GITHUB_FRESHNESS_LABEL: Record<DataFreshness, string> = {
  UNVERIFIED: '尚未确认',
  FRESH: '新鲜',
  STALE: '已过期',
};

export const GITHUB_SYNC_LABEL: Record<SyncResult, string> = {
  SUCCEEDED: '完整成功',
  PARTIAL: '部分完成',
  FAILED: '失败',
  CANCELLED: '已取消',
};

export function githubHealthTone(status: SourceHealthStatus): BadgeTone {
  if (status === 'AVAILABLE') return 'success';
  if (status === 'UNKNOWN' || status === 'UNSUPPORTED') return 'neutral';
  return 'attention';
}

export function githubFreshnessTone(freshness: DataFreshness): BadgeTone {
  if (freshness === 'FRESH') return 'success';
  if (freshness === 'STALE') return 'attention';
  return 'neutral';
}

export function githubSyncTone(result: SyncResult): BadgeTone {
  if (result === 'SUCCEEDED') return 'success';
  if (result === 'PARTIAL' || result === 'FAILED') return 'attention';
  return 'neutral';
}

/** Internal TTL is read-only in V1; display only, never an editable setting. */
export function formatSourceTtl(ttlMs: number): string {
  const minutes = ttlMs / 60_000;
  if (Number.isInteger(minutes)) return `${minutes} 分钟`;
  return `${Math.round(ttlMs / 1000)} 秒`;
}

/** The unique GitHub Source, identified by its stable source id (type fallback for safety). */
export function findGithubSource(sources: Source[]): Source | null {
  return (
    sources.find((source) => source.id === 'github') ??
    sources.find((source) => source.sourceType === 'GITHUB') ??
    null
  );
}
