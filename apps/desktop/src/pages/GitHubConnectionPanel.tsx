import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';

import {
  errorMessage,
  tauriApi,
  type DesktopApi,
  type GitHubConnection,
  type GitHubDeviceFlow,
  type GitHubDeviceFlowPoll,
} from '../api';
import { ExternalLinkAnchor } from '../ExternalLinkAnchor';
import { Button, StatePanel, StatusBadge } from '../ui';
import { GitHubRepositorySelection } from './GitHubRepositorySelection';
import {
  GITHUB_ACCOUNT_NOT_ALLOWED,
  GITHUB_APP_INSTALL_URL,
  GITHUB_CHOOSE_REPOS_LABEL,
  GITHUB_LOGIN_LABEL,
} from './projectGithubGuideModel';
import { isoDateTime, localTimestamp } from './projectFormat';

interface GitHubConnectionPanelProps {
  api?: DesktopApi;
  /** The parent Settings overview should refresh after a real account/scope change. */
  onChanged?: () => void;
}

type BusyAction = 'begin' | 'cancel' | 'refresh' | 'clear' | null;

function connectionTitle(connection: GitHubConnection): string {
  if (connection.state === 'CONNECTED') return 'DevDesk 已得到你的允许';
  if (connection.state === 'REAUTH_REQUIRED') return 'DevDesk 需要重新得到你的允许';
  return 'DevDesk 还没有得到你的允许';
}

function connectionTone(connection: GitHubConnection): 'success' | 'attention' | 'neutral' {
  if (connection.state === 'CONNECTED') return 'success';
  if (connection.state === 'REAUTH_REQUIRED') return 'attention';
  return 'neutral';
}

export function GitHubConnectionPanel({ api = tauriApi, onChanged }: GitHubConnectionPanelProps) {
  const [connection, setConnection] = useState<GitHubConnection | null>(null);
  const [flow, setFlow] = useState<GitHubDeviceFlow | null>(null);
  const [flowPhase, setFlowPhase] = useState<'waiting' | 'slow'>('waiting');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const activeFlowId = useRef<string | null>(null);

  async function loadConnection() {
    setLoading(true);
    setLoadError(null);
    try {
      setConnection(await api.getGitHubConnection());
    } catch (error) {
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadConnection();
    // The API object is the IPC boundary for this mount; explicit retries use loadConnection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  function handlePollResult(current: GitHubDeviceFlow, result: GitHubDeviceFlowPoll) {
    if (activeFlowId.current !== current.flowId) return;
    switch (result.status) {
      case 'PENDING': {
        setFlowPhase('waiting');
        setFlow({
          ...current,
          intervalSeconds: result.intervalSeconds ?? current.intervalSeconds,
        });
        return;
      }
      case 'SLOW_DOWN': {
        setFlowPhase('slow');
        setFlow({
          ...current,
          intervalSeconds: result.intervalSeconds ?? current.intervalSeconds,
        });
        return;
      }
      case 'CONNECTED': {
        activeFlowId.current = null;
        setFlow(null);
        setFlowPhase('waiting');
        setActionError(null);
        if (result.connection) {
          setConnection(result.connection);
        }
        setNotice('已允许 DevDesk 读取 GitHub。');
        onChanged?.();
        return;
      }
      default: {
        activeFlowId.current = null;
        setFlow(null);
        setFlowPhase('waiting');
        setActionError(result.reason?.message ?? '登录 GitHub 并允许 DevDesk 的流程未完成，请重试。');
      }
    }
  }

  useEffect(() => {
    if (!flow) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await api.pollGitHubDeviceFlow(flow.flowId);
          if (cancelled) return;
          handlePollResult(flow, result);
        } catch (error) {
          if (cancelled) return;
          if (activeFlowId.current !== flow.flowId) return;
          activeFlowId.current = null;
          setFlow(null);
          setFlowPhase('waiting');
          setActionError(errorMessage(error));
          void api.cancelGitHubDeviceFlow(flow.flowId).catch(() => undefined);
        }
      })();
    }, Math.max(0, flow.intervalSeconds * 1000));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // handlePollResult is intentionally local to this render; the flow object and API drive scheduling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flow, api]);

  async function beginAuthorization() {
    setBusy('begin');
    setActionError(null);
    setNotice(null);
    try {
      const next = await api.beginGitHubDeviceFlow();
      activeFlowId.current = next.flowId;
      setFlow(next);
      setFlowPhase('waiting');
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function cancelAuthorization() {
    if (!flow) return;
    const flowId = flow.flowId;
    activeFlowId.current = null;
    setBusy('cancel');
    try {
      await api.cancelGitHubDeviceFlow(flowId);
      setFlow(null);
      setFlowPhase('waiting');
      setNotice('已取消登录 GitHub。');
      setActionError(null);
    } catch (error) {
      activeFlowId.current = flowId;
      setFlow((current) => (current ? { ...current } : current));
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function refreshCredentials() {
    setBusy('refresh');
    setActionError(null);
    setNotice(null);
    try {
      const updated = await api.refreshGitHubCredentials();
      setConnection(updated);
      setNotice('已刷新 GitHub 访问令牌。');
      onChanged?.();
    } catch (error) {
      setActionError(errorMessage(error));
      try {
        // A rejected refresh persists REAUTH_REQUIRED; reload so the card reflects it.
        setConnection(await api.getGitHubConnection());
        onChanged?.();
      } catch {
        // Keep the last known non-secret connection view if the reload also fails.
      }
    } finally {
      setBusy(null);
    }
  }

  async function clearCredentials() {
    setBusy('clear');
    setActionError(null);
    setNotice(null);
    try {
      const updated = await api.clearGitHubCredentials();
      activeFlowId.current = null;
      setConnection(updated);
      setFlow(null);
      setNotice('已清除本机 GitHub 凭据。');
      onChanged?.();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  const initialLoading = loading && connection === null;
  const flowWaiting = flow !== null;
  const busyAny = busy !== null;

  return (
    <section className="github-connection-section" aria-labelledby="github-connection-title">
      <div className="sources-heading">
        <div>
          <p className="eyebrow">GITHUB PERMISSION</p>
          <h2 id="github-connection-title">允许 DevDesk 读取 GitHub</h2>
          <p className="panel-copy">
            DevDesk 通过 GitHub App `DevDesk-Jacksonhua` 只读访问你允许的 GitHub 仓库；
            访问令牌只存入操作系统凭据库，本页不显示也不接收令牌或 PAT。
          </p>
        </div>
      </div>

      {connection?.state === 'CONNECTED' && (
        <div className="github-app-install-entry">
          <strong>选择 DevDesk 可以读取的仓库</strong>
          <ExternalLinkAnchor
            className="github-app-install-link"
            href={GITHUB_APP_INSTALL_URL}
            rel="noreferrer"
          >
            {GITHUB_CHOOSE_REPOS_LABEL}
            <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
          </ExternalLinkAnchor>
          <span>
            在 GitHub 上让 GitHub App `DevDesk-Jacksonhua` 只读你选择的仓库。DevDesk
            不会修改 GitHub 上的仓库访问范围。
          </span>
        </div>
      )}

      {loadError && (
        <StatePanel
          kind="error"
          title="无法读取 DevDesk 的 GitHub 允许状态"
          description={loadError}
          action={<Button onClick={() => { void loadConnection(); }}>重试</Button>}
        />
      )}

      {initialLoading && (
        <StatePanel
          kind="loading"
          title="正在读取 DevDesk 的 GitHub 允许状态…"
          description="通过 Tauri IPC 读取非秘密授权元数据；不会返回访问令牌。"
        />
      )}

      {connection && !initialLoading && (
        <article
          className="github-connection-card"
          data-state={connection.state}
          aria-labelledby="github-connection-card-title"
        >
          <header className="github-connection-card-head">
            <div>
              <p className="eyebrow">GITHUB.COM · SINGLE ACCOUNT</p>
              <h3 id="github-connection-card-title">{connectionTitle(connection)}</h3>
            </div>
            <div className="github-connection-state">
              <StatusBadge tone={connectionTone(connection)}>{connection.state}</StatusBadge>
              <span>
                {connection.state === 'CONNECTED'
                  ? '已允许'
                  : connection.state === 'REAUTH_REQUIRED'
                    ? '需要重新允许'
                    : '未允许'}
              </span>
            </div>
          </header>

          {connection.state === 'DISCONNECTED' && (
            <>
              <p className="github-connection-copy">
                {GITHUB_ACCOUNT_NOT_ALLOWED}
              </p>
              <div className="github-connection-actions">
                <Button
                  onClick={() => { void beginAuthorization(); }}
                  disabled={busyAny || flowWaiting}
                >
                  {busy === 'begin'
                    ? '正在请求配对码…'
                    : flowWaiting
                      ? '等待你在 GitHub 允许…'
                      : GITHUB_LOGIN_LABEL}
                </Button>
              </div>
            </>
          )}

          {connection.state === 'REAUTH_REQUIRED' && (
            <>
              <p className="github-connection-copy">
                {GITHUB_ACCOUNT_NOT_ALLOWED} 需要重新登录 GitHub 并允许 DevDesk；已有历史快照不会删除。
              </p>
              {connection.lastError && (
                <p className="source-reason github-connection-error" role="alert">
                  {connection.lastError.message}
                  <span className="source-reason-code">{connection.lastError.code}</span>
                </p>
              )}
              <div className="github-connection-actions">
                <Button
                  onClick={() => { void beginAuthorization(); }}
                  disabled={busyAny || flowWaiting}
                >
                  {busy === 'begin' ? '正在请求配对码…' : GITHUB_LOGIN_LABEL}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => { void clearCredentials(); }}
                  disabled={busyAny}
                >
                  {busy === 'clear' ? '正在清除…' : '清除本机凭据'}
                </Button>
              </div>
            </>
          )}

          {connection.state === 'CONNECTED' && (
            <>
              <p className="github-connection-copy">
                DevDesk 已得到你的允许，可以读取你在 GitHub 上允许 GitHub App `DevDesk-Jacksonhua`
                读取的仓库。GitHub App 的只读权限与仓库访问范围由 GitHub 侧控制。
              </p>
              <dl className="github-connection-facts">
                <div>
                  <dt>访问令牌有效期至</dt>
                  <dd>
                    {connection.accessExpiresAt !== null ? (
                      <time dateTime={isoDateTime(connection.accessExpiresAt)}>
                        {localTimestamp(connection.accessExpiresAt)}
                      </time>
                    ) : '未知'}
                  </dd>
                </div>
                <div>
                  <dt>刷新令牌有效期至</dt>
                  <dd>
                    {connection.refreshExpiresAt !== null ? (
                      <time dateTime={isoDateTime(connection.refreshExpiresAt)}>
                        {localTimestamp(connection.refreshExpiresAt)}
                      </time>
                    ) : '未知'}
                  </dd>
                </div>
                <div>
                  <dt>最近刷新</dt>
                  <dd>
                    {connection.lastRefreshedAt !== null ? (
                      <time dateTime={isoDateTime(connection.lastRefreshedAt)}>
                        {localTimestamp(connection.lastRefreshedAt)}
                      </time>
                    ) : '尚未刷新'}
                  </dd>
                </div>
              </dl>
              {connection.needsRefresh && (
                <p className="source-reason github-connection-error" role="status">
                  访问令牌已过期，需要刷新后才能继续读取 GitHub。
                </p>
              )}
              {connection.lastError && (
                <p className="source-reason github-connection-error" role="alert">
                  {connection.lastError.message}
                  <span className="source-reason-code">{connection.lastError.code}</span>
                </p>
              )}
              <div className="github-connection-actions">
                <Button
                  onClick={() => { void refreshCredentials(); }}
                  disabled={busyAny}
                >
                  {busy === 'refresh' ? '正在刷新…' : '刷新访问令牌'}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => { void clearCredentials(); }}
                  disabled={busyAny}
                >
                  {busy === 'clear' ? '正在清除…' : '清除本机凭据并断开'}
                </Button>
              </div>
              <p className="github-connection-note">
                这里只清除本机凭据并停止使用它，不会到 GitHub 撤销授权。若要在 GitHub 侧撤销，请到
                Settings → Applications → Authorized GitHub Apps。历史快照保留，重新登录 GitHub
                并允许 DevDesk 后可恢复。
              </p>
            </>
          )}
        </article>
      )}

      {connection && (
        <GitHubRepositorySelection
          api={api}
          connection={connection}
          onConnectionRefresh={() => { void loadConnection(); }}
          onChanged={onChanged}
        />
      )}

      {flow && (
        <section className="github-device-flow" aria-labelledby="github-device-flow-title">
          <p className="eyebrow">DEVICE FLOW · ONE-TIME CODE</p>
          <h3 id="github-device-flow-title">在 GitHub 输入一次性配对码</h3>
          <p className="github-device-flow-copy">
            打开{' '}
            <ExternalLinkAnchor href={flow.verificationUri} rel="noreferrer">
              {flow.verificationUri}
            </ExternalLinkAnchor>{' '}
            并输入下面的配对码。配对码只能使用一次，有效期内未批准将会过期。
          </p>
          <p className="github-user-code"><code>{flow.userCode}</code></p>
          <p className="source-time">
            有效期至{' '}
            <time dateTime={isoDateTime(flow.expiresAt)}>{localTimestamp(flow.expiresAt)}</time>
          </p>
          <p className="github-device-flow-status" role="status">
            {flowPhase === 'slow'
              ? 'GitHub 要求降低轮询频率，继续等待…'
              : '等待你在 GitHub 批准…'}
          </p>
          <Button
            variant="quiet"
            onClick={() => { void cancelAuthorization(); }}
            disabled={busyAny}
          >
            {busy === 'cancel' ? '正在取消…' : '取消等待'}
          </Button>
        </section>
      )}

      {actionError && (
        <p className="form-message is-error" role="alert">
          {actionError}
        </p>
      )}
      {notice && (
        <p className="form-message is-saved" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
