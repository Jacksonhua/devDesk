import { useEffect, useState } from 'react';

import { errorMessage, type StartupFailure, type StartupStatus } from '../api';
import { BrandLockup } from '../AppShell';
import { copyText } from '../clipboard';
import { Button, PageHeader, StatePanel, StatusBadge } from '../ui';

interface StartupRecoveryProps {
  failure: StartupFailure;
  /** Runs the real Rust initialization again and returns its new status. */
  onRetry: () => Promise<StartupStatus>;
  /** Injectable for tests; defaults to the layered Tauri / Web Clipboard adapter. */
  copy?: (text: string) => Promise<boolean>;
}

type CopyState = 'idle' | 'copied' | 'failed';

/**
 * Full-surface startup-failure screen. It intentionally replaces the app shell: no
 * navigation, health report or READY state is rendered while the database cannot start.
 * Everything shown comes from the Rust startup status; the redacted diagnostic is copied
 * verbatim and never rebuilt in the UI.
 */
export default function StartupRecovery({ failure, onRetry, copy = copyText }: StartupRecoveryProps) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [copying, setCopying] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  useEffect(() => {
    setCopyState('idle');
    setRetryError(null);
  }, [failure]);

  async function handleCopy() {
    if (copying) return;
    setCopying(true);
    setCopyState('idle');
    try {
      const copied = await copy(failure.diagnostic);
      setCopyState(copied ? 'copied' : 'failed');
    } catch {
      setCopyState('failed');
    } finally {
      setCopying(false);
    }
  }

  async function handleRetry() {
    if (retrying) return;
    setRetrying(true);
    setRetryError(null);
    try {
      await onRetry();
    } catch (error) {
      setRetryError(errorMessage(error));
    } finally {
      setRetrying(false);
    }
  }

  return (
    <main className="recovery-screen">
      <header className="recovery-topbar">
        <BrandLockup />
        <span className="local-mark"><i aria-hidden="true" />LOCAL-ONLY DIAGNOSTICS</span>
      </header>

      <div className="recovery-page">
        <PageHeader
          eyebrow="STARTUP RECOVERY"
          title="DevDesk 无法打开本地数据库。"
          description="应用没有进入就绪状态，也没有改动或删除你的数据文件。先阅读恢复步骤；需要协助时，复制下方已脱敏的诊断详情。"
        />

        <div className="recovery-grid">
          <div className="recovery-main">
            <StatePanel kind="error" title={failure.title} description={failure.summary} />

            <section className="panel recovery-panel" aria-labelledby="recovery-advice-title">
              <p className="eyebrow">RECOVERY STEPS</p>
              <h2 id="recovery-advice-title">可以尝试的恢复步骤</h2>
              <ol className="recovery-advice">
                {failure.advice.map((tip, index) => (
                  <li key={`${index}-${tip}`}>{tip}</li>
                ))}
              </ol>
              <p className="recovery-safety">
                DevDesk 不会自动删除数据库、重建历史或清空数据目录。在重命名或删除任何文件之前，请先复制备份整个
                data 目录（包括 -wal 与 -shm 文件）。本版本不提供自动清理或保留期功能。
              </p>
            </section>

            <section className="panel recovery-diagnostic-panel" aria-labelledby="recovery-diagnostic-title">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">REDACTED DIAGNOSTICS</p>
                  <h2 id="recovery-diagnostic-title">脱敏诊断详情</h2>
                </div>
                <StatusBadge tone="attention">{failure.code}</StatusBadge>
              </div>
              <p className="panel-copy">
                下方文本由本地启动层生成，完整本机路径已替换为占位符，凭据形态与 Agent 对话、工具输出或转录内容不会进入日志。
                可将焦点移到详情区后用 Ctrl+A、Ctrl+C 手动复制。
              </p>
              <pre
                className="recovery-diagnostic"
                data-testid="startup-diagnostic"
                tabIndex={0}
                aria-label="脱敏诊断详情"
              >
                {failure.diagnostic}
              </pre>
              <div className="recovery-diagnostic-meta">
                <span>日志位置：<code>{failure.logLocation}</code></span>
                <span>发生时间：<code>{new Date(failure.occurredAt).toISOString()}</code></span>
                <span>应用版本：<code>{failure.appVersion}</code></span>
              </div>
            </section>
          </div>

          <aside className="recovery-side" aria-label="恢复操作">
            <section className="panel recovery-actions-panel" aria-labelledby="recovery-actions-title">
              <p className="eyebrow">NEXT ACTION</p>
              <h2 id="recovery-actions-title">修复后重试</h2>
              <p className="panel-copy">
                按上方步骤处理后点击“重试初始化”。DevDesk 会真正重新打开数据库并执行 Migration；
                只有成功后才进入应用，失败会继续留在此页并显示新的真实原因。
              </p>
              <div className="recovery-actions">
                <Button onClick={() => { void handleRetry(); }} disabled={retrying}>
                  {retrying ? '正在重试…' : '重试初始化'}
                </Button>
                <Button variant="quiet" onClick={() => { void handleCopy(); }} disabled={copying}>
                  {copying ? '正在复制…' : '复制脱敏诊断'}
                </Button>
              </div>
              <div className="recovery-feedback" aria-live="polite">
                {copyState === 'copied' && (
                  <p className="form-message is-saved" role="status">已复制脱敏诊断详情。</p>
                )}
                {copyState === 'failed' && (
                  <p className="form-message is-error" role="alert">
                    无法写入剪贴板。请选中左侧“脱敏诊断详情”并手动复制（Ctrl+C）。
                  </p>
                )}
                {retryError && (
                  <p className="form-message is-error" role="alert">重试没有完成：{retryError}</p>
                )}
              </div>
              <dl className="recovery-facts">
                <div><dt>原因代码</dt><dd>{failure.code}</dd></div>
                <div><dt>失败阶段</dt><dd>{failure.stage}</dd></div>
                <div><dt>本地日志</dt><dd>{failure.logLocation}</dd></div>
              </dl>
              <p className="recovery-note">
                日志与诊断只保存在本机，不发送到云端、分析服务或自动更新服务。诊断仅用于定位本地启动问题。
              </p>
            </section>
          </aside>
        </div>
      </div>
    </main>
  );
}
