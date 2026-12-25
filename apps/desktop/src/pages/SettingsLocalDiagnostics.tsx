import { useState, type FormEvent } from 'react';
import { ChevronDown } from 'lucide-react';

import {
  errorMessage,
  type DesktopApi,
  type HealthReport,
  type PersistenceCheck,
} from '../api';
import { Button, StatePanel, StatusBadge } from '../ui';
import { DatabaseBackupPanel } from './DatabaseBackupPanel';

interface SettingsLocalDiagnosticsProps {
  api: DesktopApi;
  health: HealthReport | null;
  healthError: string | null;
  checks: PersistenceCheck[];
  checksError: string | null;
  expanded: boolean;
  refreshing: boolean;
  highlighted: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onRefresh: () => void | Promise<void>;
  onCheckAdded: (check: PersistenceCheck) => void;
}

const EMPTY_PROBES = '还没有验证记录。写入一条，然后完全退出并重新打开 DevDesk。';

function localTimestamp(milliseconds: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(milliseconds));
}

/**
 * Technical details stay collapsed by default. Expansion keeps every existing
 * database, Migration, persistence-probe and backup/restore capability.
 */
export function SettingsLocalDiagnostics({
  api,
  health,
  healthError,
  checks,
  checksError,
  expanded,
  refreshing,
  highlighted,
  onExpandedChange,
  onRefresh,
  onCheckAdded,
}: SettingsLocalDiagnosticsProps) {
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function saveProbe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = note.trim();
    setFormError(null);
    setSavedNotice(null);
    if (!trimmed) {
      setFormError('保存内容不能为空');
      return;
    }
    if ([...trimmed].length > 280) {
      setFormError('保存内容不能超过 280 个字符');
      return;
    }
    setSaving(true);
    try {
      const saved = await api.createPersistenceCheck(trimmed);
      onCheckAdded(saved);
      setNote('');
      setSavedNotice('已保存到 SQLite。完全退出并重新打开 DevDesk 后应仍然存在。');
    } catch (error) {
      setFormError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const ready = health?.state === 'ready';
  const charCount = [...note].length;

  return (
    <section
      id="settings-local-diagnostics"
      className={`settings-card settings-diagnostics${expanded ? ' is-expanded' : ''}${highlighted ? ' is-target' : ''}`}
      aria-labelledby="settings-diagnostics-title"
      tabIndex={-1}
    >
      <header className="settings-diagnostics-head">
        <div>
          <p className="settings-section-kicker">系统</p>
          <h2 id="settings-diagnostics-title">本地诊断</h2>
          <p className="settings-section-note">数据库、Migration、持久化与备份，技术细节按需查看。</p>
        </div>
        <button
          type="button"
          className="settings-row-disclosure settings-diagnostics-toggle"
          aria-expanded={expanded}
          aria-controls="settings-local-diagnostics-body"
          onClick={() => onExpandedChange(!expanded)}
        >
          <span>{expanded ? '收起' : '展开诊断'}</span>
          <ChevronDown
            size={15}
            strokeWidth={1.8}
            aria-hidden="true"
            className={expanded ? 'is-open' : ''}
          />
        </button>
      </header>

      {expanded && (
        <div id="settings-local-diagnostics-body" className="settings-diagnostics-body">
          {healthError && (
            <StatePanel
              kind="error"
              title="无法读取本地状态"
              description={healthError}
              action={(
                <Button onClick={() => { void onRefresh(); }} disabled={refreshing}>
                  {refreshing ? '正在检查…' : '重新检查'}
                </Button>
              )}
            />
          )}

          {!health && !healthError && (
            <p className="settings-loading-line" role="status">正在读取本地状态…</p>
          )}

          {health && (
            <>
              <div className="settings-diagnostics-summary">
                <div>
                  <StatusBadge tone={ready ? 'success' : 'attention'}>
                    {ready ? '本地就绪' : '本地需要检查'}
                  </StatusBadge>
                  <span>
                    {ready
                      ? '数据库、Migration、外键约束与 WAL 均已确认。'
                      : '数据库已响应，但至少一项配置与预期不符；请查看下方真实值。'}
                  </span>
                </div>
                <Button variant="quiet" onClick={() => { void onRefresh(); }} disabled={refreshing}>
                  {refreshing ? '正在检查…' : '重新检查'}
                </Button>
              </div>

              <section className="metrics" aria-label="数据库诊断">
                <article className="metric metric-path">
                  <span className="metric-label">DATABASE FILE</span>
                  <code>{health.databasePath}</code>
                </article>
                <article className="metric">
                  <span className="metric-label">SQLITE</span>
                  <strong>{health.sqliteVersion}</strong>
                </article>
                <article className="metric">
                  <span className="metric-label">JOURNAL</span>
                  <strong className={health.journalMode === 'wal' ? 'positive' : 'negative'}>
                    {health.journalMode.toUpperCase()}
                  </strong>
                </article>
                <article className="metric">
                  <span className="metric-label">FOREIGN KEYS</span>
                  <strong className={health.foreignKeys ? 'positive' : 'negative'}>
                    {health.foreignKeys ? '已启用' : '未启用'}
                  </strong>
                </article>
                <article className="metric">
                  <span className="metric-label">SCHEMA</span>
                  <strong>v{health.migrationVersion}</strong>
                </article>
              </section>

              {api.backup && (
                <DatabaseBackupPanel
                  api={api.backup}
                  onRestored={() => { void onRefresh(); }}
                />
              )}

              <div className="lower-grid">
                <section className="panel migrations" aria-labelledby="migrations-title">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">SCHEMA LEDGER</p>
                      <h2 id="migrations-title">Migration 记录</h2>
                    </div>
                    <span className="mono-note">SQLX_MIGRATIONS</span>
                  </div>
                  <p className="panel-copy">schema 已通过 SQLx Migration 创建并记录版本。</p>
                  <ol className="migration-list">
                    {health.migrations.map((migration) => (
                      <li key={migration.version}>
                        <span className="migration-number">v{migration.version}</span>
                        <span className="migration-description">{migration.description}</span>
                        <span className={migration.success ? 'applied' : 'failed'}>
                          <i aria-hidden="true" />{migration.success ? '已应用' : '失败'}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <div className="checked-line">
                    最后检查{' '}
                    <time dateTime={new Date(health.checkedAt).toISOString()}>
                      {localTimestamp(health.checkedAt)}
                    </time>
                  </div>
                </section>

                <section className="panel probes" aria-labelledby="probe-title">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">PERSISTENCE PROBE</p>
                      <h2 id="probe-title">持久化探针</h2>
                    </div>
                  </div>
                  <p className="panel-copy">
                    写入一条验证文本。完全退出 DevDesk 再重新打开，记录仍应出现。
                  </p>
                  {checksError && (
                    <p className="form-message is-error" role="alert">
                      无法读取持久化验证记录：{checksError}
                    </p>
                  )}
                  <form onSubmit={(event) => { void saveProbe(event); }} noValidate>
                    <label htmlFor="probe-note">持久化验证内容</label>
                    <textarea
                      id="probe-note"
                      value={note}
                      onChange={(event) => { setNote(event.target.value); }}
                      rows={2}
                      placeholder="例如：重启后这条还在吗？"
                      aria-describedby="probe-count"
                    />
                    <div className="form-row">
                      <span id="probe-count" className="char-count">{charCount} / 280</span>
                      <Button type="submit" disabled={saving}>
                        {saving ? '正在写入…' : '写入本地数据库'}
                      </Button>
                    </div>
                  </form>
                  {formError && <p className="form-message is-error" role="alert">{formError}</p>}
                  {savedNotice && <p className="form-message is-saved" role="status">{savedNotice}</p>}
                  <div className="saved-area">
                    <div className="saved-heading">
                      <span className="eyebrow">SAVED LOCALLY</span>
                      <span className="saved-count">{checks.length} 条</span>
                    </div>
                    {checks.length === 0 ? (
                      <p className="empty-probes">{EMPTY_PROBES}</p>
                    ) : (
                      <ul className="check-list">
                        {checks.map((check) => (
                          <li key={check.id}>
                            <span>{check.note}</span>
                            <time
                              data-testid={`probe-time-${check.id}`}
                              dateTime={new Date(check.createdAt).toISOString()}
                            >
                              {localTimestamp(check.createdAt)}
                            </time>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
