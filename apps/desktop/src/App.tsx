import { useEffect, useState, type FormEvent } from 'react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type HealthReport,
  type PersistenceCheck,
} from './api';
import './styles.css';

interface AppProps {
  api?: DesktopApi;
}

const EMPTY_PROBES = '还没有验证记录。写入一条，然后完全退出并重新打开 DevDesk。';

function localTimestamp(milliseconds: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(milliseconds));
}

export default function App({ api = tauriApi }: AppProps) {
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [checks, setChecks] = useState<PersistenceCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function refresh() {
    setLoading(true);
    setLoadError(null);
    try {
      const [report, savedChecks] = await Promise.all([
        api.getHealth(),
        api.listPersistenceChecks(),
      ]);
      setHealth(report);
      setChecks(savedChecks);
    } catch (error) {
      setHealth(null);
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // The API object is the boundary for this mount; explicit refresh is available after load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveProbe(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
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
      setChecks((current) => [saved, ...current]);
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
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand" aria-label="DevDesk">
            <span className="brand-mark">D</span>
            <span className="brand-name">DevDesk</span>
            <span className="brand-path">/ Foundation</span>
          </div>
          <div className="top-meta">
            <span className="local-mark"><i aria-hidden="true" />LOCAL-FIRST</span>
            <span className="build-tag">0001 · WALKING SKELETON</span>
          </div>
        </div>
      </header>

      <main className="shell">
        {loading ? (
          <section className="loading-state" role="status" aria-live="polite">
            <span className="loading-dot" aria-hidden="true" />
            <span>正在读取本地状态…</span>
          </section>
        ) : loadError ? (
          <section className="error-state" role="alert">
            <p className="eyebrow">DEV DESK / LOCAL DATABASE</p>
            <h1>无法读取本地状态</h1>
            <p className="error-message">{loadError}</p>
            <p className="error-help">数据库初始化或读取失败。检查应用数据目录权限后重新尝试。</p>
            <button className="primary-button" type="button" onClick={() => { void refresh(); }}>
              重新检查
            </button>
          </section>
        ) : health ? (
          <>
            <section className="hero" aria-labelledby="page-title">
              <div>
                <p className="eyebrow"><b>DEV DESK</b> / TRUST THE FOUNDATION</p>
                <h1 id="page-title">本地优先，<br /><span>从可信的底层开始。</span></h1>
                <p className="lede">
                  这是 DevDesk 的最小桌面壳。下面每个数字都来自当前机器的 SQLite，
                  没有示例数据，也没有隐藏的业务仪表盘。
                </p>
              </div>
              <div className={`status-card ${ready ? 'is-ready' : 'is-attention'}`} aria-live="polite">
                <div className="status-card-head">
                  <span className="eyebrow">FOUNDATION CHECK</span>
                  <span className={`state-badge ${ready ? 'ready' : 'attention'}`}>
                    <i aria-hidden="true" />{ready ? 'READY' : 'ATTENTION'}
                  </span>
                </div>
                <h2>{ready ? '基础链路就绪' : '需要检查'}</h2>
                <p>
                  {ready
                    ? '数据库、Migration、外键约束与 WAL 均已确认。'
                    : '数据库已响应，但至少一项配置与预期不符。请检查下方真实值。'}
                </p>
                <button className="quiet-button" type="button" onClick={() => { void refresh(); }}>
                  重新检查
                </button>
              </div>
            </section>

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
                  最后检查 <time dateTime={new Date(health.checkedAt).toISOString()}>{localTimestamp(health.checkedAt)}</time>
                </div>
              </section>

              <section className="panel probes" aria-labelledby="probe-title">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">PERSISTENCE PROBE</p>
                    <h2 id="probe-title">持久化探针</h2>
                  </div>
                </div>
                <p className="panel-copy">写入一条验证文本。完全退出 DevDesk 再重新打开，记录仍应出现。</p>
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
                    <button className="primary-button" type="submit" disabled={saving}>
                      {saving ? '正在写入…' : '写入本地数据库'}
                    </button>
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
                          <time data-testid={`probe-time-${check.id}`} dateTime={new Date(check.createdAt).toISOString()}>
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
        ) : null}

        <footer className="footer">
          <span>DevDesk desktop foundation</span>
          <span>React · Tauri IPC · Rust · SQLite</span>
        </footer>
      </main>
    </div>
  );
}
