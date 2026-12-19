import { useCallback, useEffect, useState, type ReactNode } from 'react';

import type { DesktopApi, StartupFailure, StartupStatus } from './api';
import StartupRecovery from './pages/StartupRecovery';
import { StatePanel } from './ui';

type GateState =
  | { kind: 'loading' }
  | { kind: 'open' }
  | { kind: 'failed'; failure: StartupFailure };

interface StartupGateProps {
  api: DesktopApi;
  children: ReactNode;
}

/**
 * Holds the application routes behind the real Rust startup status.
 *
 * - `failed` always shows the recovery page (never the app shell or READY).
 * - `ready` only comes from the backend after a real database open + migration.
 * - If the status query itself rejects (for example Vite opened in a plain browser without
 *   Tauri IPC), routes render so DiagnosticsPage can show its own honest loading error; no
 *   health result is invented.
 */
export function StartupGate({ api, children }: StartupGateProps) {
  const [gate, setGate] = useState<GateState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api.getStartupStatus()
      .then((status) => {
        if (cancelled) return;
        if (status.state === 'ready') {
          setGate({ kind: 'open' });
        } else {
          setGate({ kind: 'failed', failure: status.failure });
        }
      })
      .catch(() => {
        if (!cancelled) setGate({ kind: 'open' });
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const retry = useCallback(async (): Promise<StartupStatus> => {
    const status = await api.retryStartup();
    if (status.state === 'ready') {
      setGate({ kind: 'open' });
    } else {
      setGate({ kind: 'failed', failure: status.failure });
    }
    return status;
  }, [api]);

  if (gate.kind === 'loading') {
    return (
      <div className="startup-gate">
        <StatePanel
          kind="loading"
          title="正在读取本地状态…"
          description="通过 Tauri IPC 检查本地数据库与 Migration。"
        />
      </div>
    );
  }

  if (gate.kind === 'failed') {
    return <StartupRecovery failure={gate.failure} onRetry={retry} />;
  }

  return <>{children}</>;
}
