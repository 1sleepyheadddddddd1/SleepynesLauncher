import { useCallback, useEffect, useState } from 'react';
import type { ServerStatus } from '@sleepynes/shared';
import { api } from '../api';
import Icon from './Icon';
import Picture from './Picture';

type Status = { kind: 'loading' } | { kind: 'offline' } | ({ kind: 'online' } & ServerStatus);

export function useServerStatus(address: string): [Status, () => void] {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const refresh = useCallback(() => {
    if (!address) return;
    setStatus({ kind: 'loading' });
    api.pingServer(address).then(
      (s) => setStatus({ kind: 'online', ...s }),
      () => setStatus({ kind: 'offline' }),
    );
  }, [address]);
  useEffect(refresh, [refresh]);
  return [status, refresh];
}

// Four bars like the in-game server list.
function PingBars({ latency }: { latency: number }) {
  const level = latency < 80 ? 4 : latency < 150 ? 3 : latency < 300 ? 2 : 1;
  return (
    <span className="ping-bars" title={`${latency} ms`}>
      {[1, 2, 3, 4].map((n) => (
        <i key={n} className={n <= level ? 'on' : ''} style={{ height: 3 + n * 3 }} />
      ))}
    </span>
  );
}

type RowStatus = { kind: 'loading' } | { kind: 'offline' } | { kind: 'online'; online: number; max: number };

interface CompactServerProps {
  name: string;
  status: RowStatus;
  onRetry: () => void;
  onJoin?: () => void;
  joinDisabled?: boolean;
}

/** Who is on, or why we can't say. */
function StatusLine({ status }: { status: RowStatus }) {
  if (status.kind === 'loading') return <span>Checking…</span>;
  if (status.kind === 'offline') return <span className="error-text">Can't be reached</span>;
  return <span className="players">{status.online ? `${status.online.toLocaleString()} of ${status.max.toLocaleString()} playing` : 'Nobody on right now'}</span>;
}

/** A server on Home, both editions: its name, who is on, and one button. */
export function CompactServer({ name, status, onRetry, onJoin, joinDisabled }: CompactServerProps) {
  return (
    <div className="server-card compact">
      <div className="server-line">
        <strong className="cut" title={name}>
          {name}
        </strong>
        <StatusLine status={status} />
      </div>
      {onJoin && (
        <button className="btn" disabled={status.kind !== 'offline' && joinDisabled} onClick={status.kind === 'offline' ? onRetry : onJoin}>
          {status.kind === 'offline' ? 'Retry' : 'Join'}
        </button>
      )}
    </div>
  );
}

interface FullServerProps {
  server: { name: string; address: string };
  status: { kind: 'loading' } | { kind: 'offline' } | { kind: 'online'; online: number; max: number; latency: number };
  /** The server's own message, or its version. */
  message?: string;
  icon?: string | null;
  onRetry: () => void;
  onJoin: () => void;
  onRemove?: () => void;
  joinDisabled?: boolean;
}

/** A server on Multiplayer, both editions: everything the in-game list shows, with all its buttons. */
export function FullServer({ server, status, message, icon, onRetry, onJoin, onRemove, joinDisabled }: FullServerProps) {
  return (
    <div className="server-card">
      <span className="slot">
        <Picture src={icon} name={server.name} />
      </span>
      <div className="server-line">
        <strong className="cut" title={server.name}>
          {server.name}
        </strong>
        {server.address !== server.name && (
          <span className="cut" title={server.address}>
            {server.address}
          </span>
        )}
        {message && <span className="server-motd">{message}</span>}
        <span className="server-status">
          <StatusLine status={status} />
          {status.kind === 'online' && <PingBars latency={status.latency} />}
        </span>
      </div>
      <div className="server-buttons">
        <button className="btn primary" disabled={joinDisabled} onClick={onJoin}>
          Join
        </button>
        {status.kind === 'offline' && (
          <button className="btn" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>
      {onRemove && (
        <button className="icon-btn danger" onClick={onRemove} title="Remove server" aria-label="Remove server">
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}

interface ServerCardProps {
  server: { name: string; address: string };
  /** Left out while a game is starting or running: the row then has no buttons. */
  onJoin?: (address: string) => void;
  onRemove?: () => void;
  joinDisabled?: boolean;
  compact?: boolean;
}

export default function ServerCard({ server, onJoin, onRemove, joinDisabled, compact }: ServerCardProps) {
  const [status, refresh] = useServerStatus(server.address);
  if (compact) return <CompactServer name={server.name} status={status} onRetry={refresh} onJoin={onJoin && (() => onJoin(server.address))} joinDisabled={joinDisabled} />;
  return (
    <FullServer
      server={server}
      status={status}
      message={status.kind === 'online' ? status.motd || status.version : undefined}
      icon={status.kind === 'online' ? status.favicon : null}
      onRetry={refresh}
      onJoin={() => onJoin?.(server.address)}
      onRemove={onRemove}
      joinDisabled={joinDisabled}
    />
  );
}
