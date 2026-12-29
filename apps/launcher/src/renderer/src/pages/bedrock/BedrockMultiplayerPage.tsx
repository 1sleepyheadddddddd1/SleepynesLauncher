import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { BedrockServerStatus } from '@sleepynes/shared';
import type { AppContext, BedrockHostStatus } from '../../App';
import { api, cleanError } from '../../api';
import { PanelTabs } from '../../components/FrameSlots';
import NameTags from '../../components/NameTags';
import { CompactServer, FullServer } from '../../components/ServerCard';
import ServerConsole from '../../components/ServerConsole';
import Tabs from '../../components/Tabs';

const GAMERTAG_RE = /^[A-Za-z][A-Za-z0-9]*( [A-Za-z0-9]+)*(#\d{1,4})?$/;
const STATE_LABEL: Record<BedrockHostStatus['state'], string> = { stopped: 'Stopped', preparing: 'Preparing', starting: 'Starting', running: 'Running' };
type Status = { kind: 'loading' } | { kind: 'offline' } | ({ kind: 'online' } & BedrockServerStatus);

function useBedrockPing(address: string): [Status, () => void] {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const refresh = useCallback(() => {
    setStatus({ kind: 'loading' });
    api.pingBedrock(address).then(
      (s) => setStatus({ kind: 'online', ...s }),
      () => setStatus({ kind: 'offline' }),
    );
  }, [address]);
  useEffect(refresh, [refresh]);
  return [status, refresh];
}

export function BedrockServerCard({
  server,
  onJoin,
  onRemove,
  joinDisabled,
  compact,
}: {
  server: { name: string; address: string };
  onJoin: (a: string) => void;
  onRemove?: () => void;
  joinDisabled?: boolean;
  compact?: boolean;
}) {
  const [status, refresh] = useBedrockPing(server.address);
  if (compact) return <CompactServer name={server.name} status={status} onRetry={refresh} onJoin={() => onJoin(server.address)} joinDisabled={joinDisabled} />;
  return (
    <FullServer
      server={server}
      status={status}
      message={status.kind === 'online' ? [status.motd, status.version].filter(Boolean).join(', ') : undefined}
      onRetry={refresh}
      onJoin={() => onJoin(server.address)}
      onRemove={onRemove}
      joinDisabled={joinDisabled}
    />
  );
}

export default function BedrockMultiplayerPage({ ctx, host }: { ctx: AppContext; host: BedrockHostStatus }) {
  const [view, setView] = useState<'servers' | 'host'>('servers');
  return (
    <>
      <PanelTabs>
        <Tabs
          label="Bedrock multiplayer"
          tabs={[
            { id: 'servers', label: 'Servers' },
            { id: 'host', label: 'Host a server', live: host.state === 'running' },
          ]}
          value={view}
          onChange={setView}
        />
      </PanelTabs>
      <h1>Bedrock multiplayer</h1>
      {view === 'servers' ? <ServerList ctx={ctx} /> : <HostPanel ctx={ctx} host={host} />}
    </>
  );
}

function ServerList({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, onError } = ctx;
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [direct, setDirect] = useState('');
  const join = (a: string) => api.joinBedrock(a).catch((e) => onError(cleanError(e)));

  function add(e: FormEvent) {
    e.preventDefault();
    const addr = address.trim();
    if (settings.bedrockServers.some((s) => s.address.toLowerCase() === addr.toLowerCase())) return onError('That server is already in your list');
    void updateSettings({ bedrockServers: [...settings.bedrockServers, { name: name.trim() || addr, address: addr }] });
    setName('');
    setAddress('');
  }

  return (
    <div className="mp-grid">
      <div className="stack">
        {settings.bedrockServers.length === 0 && (
          <div className="empty">
            <h2>No Bedrock servers yet</h2>
            <p>Add one on the right. Player counts and ping come from the same UDP query the game's server list uses.</p>
          </div>
        )}
        {settings.bedrockServers.map((s) => (
          <BedrockServerCard
            key={s.address}
            server={s}
            onJoin={(a) => void join(a)}
            onRemove={() => void updateSettings({ bedrockServers: settings.bedrockServers.filter((x) => x.address !== s.address) })}
          />
        ))}
      </div>
      <div className="stack">
        <form onSubmit={add}>
          <h2>Add server</h2>
          <label className="field">
            <span>Name</span>
            <input className="field-input" placeholder="Friend's server" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Address</span>
            <input className="field-input" placeholder="play.example.com or 192.168.1.20:19132" maxLength={255} value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <button className="btn primary wide" type="submit" disabled={!address.trim()}>
            Save server
          </button>
        </form>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void join(direct.trim());
          }}
        >
          <h2>Direct connect</h2>
          <div className="row">
            <input className="field-input" placeholder="Address" maxLength={255} value={direct} onChange={(e) => setDirect(e.target.value)} />
            <button className="btn primary" type="submit" disabled={!direct.trim()}>
              Join
            </button>
          </div>
          <p className="muted">The port is 19132 if you leave it out. Join opens Minecraft for Windows and asks it to connect. You sign in with your Xbox account in the game.</p>
        </form>
      </div>
    </div>
  );
}

function HostPanel({ ctx, host }: { ctx: AppContext; host: BedrockHostStatus }) {
  const { settings, updateSettings, onError } = ctx;
  const cfg = settings.bedrockHost;
  const [player, setPlayer] = useState('');
  const running = host.state !== 'stopped';

  const setCfg = (patch: Partial<typeof cfg>) => updateSettings({ bedrockHost: { ...cfg, ...patch } });

  async function setAllowlist(allowlist: string[]) {
    await setCfg({ allowlist });
    api.syncBedrockAllowlist().catch((e) => onError(cleanError(e)));
  }

  function addPlayer(e: FormEvent) {
    e.preventDefault();
    const tag = player.trim().replace(/\s+/g, ' ');
    if (!GAMERTAG_RE.test(tag) || tag.length > 20) return onError('Gamertags are letters, numbers and single spaces');
    if (!cfg.allowlist.some((t) => t.toLowerCase() === tag.toLowerCase())) void setAllowlist([...cfg.allowlist, tag]);
    setPlayer('');
  }

  async function start() {
    try {
      await api.startBedrockHost();
    } catch (e) {
      onError(cleanError(e));
    }
  }

  const startLabel = host.state === 'preparing' ? (host.progress?.stage ?? 'Preparing…') : host.state === 'starting' ? 'Starting…' : 'Start server';
  const portLabel = (ip: string) => (cfg.port === 19132 ? ip : `${ip}:${cfg.port}`);

  return (
    <div className="mp-grid">
      <div className="stack">
        <section>
          <div className="server-head">
            <h2>Your Bedrock server{host.version ? `, ${host.version}` : ''}</h2>
            <span className="tag">{STATE_LABEL[host.state]}</span>
          </div>
          <p className="muted">
            Runs Mojang's official Bedrock Dedicated Server on this PC, downloaded from minecraft.net and kept up to date. Xbox Live verifies every player, and only the gamertags you list can join.
            Players need the same Bedrock version as the server; on a PC, phone, tablet or console the game updates itself.
          </p>

          {host.state === 'running' && (
            <div className="share">
              <div>
                <strong>Same Wi-Fi:</strong> friends join{' '}
                {host.lanAddresses.length ? (
                  host.lanAddresses.map((ip) => (
                    <button key={ip} className="code small-code" title="Click to copy" onClick={() => navigator.clipboard.writeText(portLabel(ip))}>
                      {portLabel(ip)}
                    </button>
                  ))
                ) : (
                  <span className="muted">(no network found)</span>
                )}
                <span className="muted"> (it also shows in the Friends tab, under LAN games)</span>
              </div>
              <div>
                <strong>Over the internet:</strong> forward <b>UDP</b> port {cfg.port} on your router. Consoles can only join servers through the Friends tab or featured servers, not by address.
              </div>
            </div>
          )}

          <div className="row wrap">
            {host.state === 'running' || host.state === 'starting' ? (
              <button className="btn danger" onClick={() => void api.stopBedrockHost()}>
                Stop server
              </button>
            ) : (
              <button className="btn primary" disabled={running || !cfg.eulaAccepted} onClick={() => void start()}>
                {startLabel}
              </button>
            )}
            <button className="btn" onClick={() => void api.openBedrockHostFolder()}>
              Open folder
            </button>
          </div>
          {!cfg.eulaAccepted && <p className="muted">Accept the EULA and Privacy Policy on the right to enable the server.</p>}
          {host.state === 'stopped' && cfg.eulaAccepted && !host.version && <p className="muted">The first start downloads about 90 MB from minecraft.net.</p>}
        </section>

        {host.logs.length > 0 && (
          <ServerConsole
            logs={host.logs}
            running={running}
            placeholder='Command, e.g. op "Your Gamertag"'
            hint={'Commands typed here run with full server rights. Use op "Gamertag" to give someone operator rights in-game.'}
            onSend={(command) => void api.bedrockHostCommand(command)}
          />
        )}
      </div>

      <div className="stack">
        <section>
          <h2>Allowed players</h2>
          <p className="muted">Xbox gamertags, including your own.</p>
          <NameTags names={cfg.allowlist} onRemove={(tag) => void setAllowlist(cfg.allowlist.filter((t) => t !== tag))} />
          <form onSubmit={addPlayer} className="row">
            <input className="field-input" placeholder="Gamertag" value={player} maxLength={20} onChange={(e) => setPlayer(e.target.value)} />
            <button className="btn" type="submit" disabled={!player.trim()}>
              Add
            </button>
          </form>
        </section>

        <section>
          <h2>Server settings</h2>
          <label className="field">
            <span>Server name</span>
            <input
              className="field-input"
              value={cfg.serverName}
              maxLength={64}
              disabled={running}
              onChange={(e) => e.target.value.trim() && void setCfg({ serverName: e.target.value.replace(/[\r\n;]/g, '') })}
            />
          </label>
          <div className="row">
            <label className="field grow">
              <span>Port (UDP)</span>
              <input
                className="field-input"
                type="number"
                min={1024}
                max={65534}
                value={cfg.port}
                disabled={running}
                onChange={(e) => void setCfg({ port: Math.min(65534, Math.max(1024, Number(e.target.value) || 19132)) })}
              />
            </label>
            <label className="field grow">
              <span>Max players</span>
              <input
                className="field-input"
                type="number"
                min={1}
                max={30}
                value={cfg.maxPlayers}
                disabled={running}
                onChange={(e) => void setCfg({ maxPlayers: Math.min(30, Math.max(1, Number(e.target.value) || 10)) })}
              />
            </label>
          </div>
          <div className="row">
            <label className="field grow">
              <span>Game mode</span>
              <select className="field-input" value={cfg.gamemode} disabled={running} onChange={(e) => void setCfg({ gamemode: e.target.value as typeof cfg.gamemode })}>
                <option value="survival">Survival</option>
                <option value="creative">Creative</option>
                <option value="adventure">Adventure</option>
              </select>
            </label>
            <label className="field grow">
              <span>Difficulty</span>
              <select className="field-input" value={cfg.difficulty} disabled={running} onChange={(e) => void setCfg({ difficulty: e.target.value as typeof cfg.difficulty })}>
                <option value="peaceful">Peaceful</option>
                <option value="easy">Easy</option>
                <option value="normal">Normal</option>
                <option value="hard">Hard</option>
              </select>
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={cfg.allowCheats} disabled={running} onChange={(e) => void setCfg({ allowCheats: e.target.checked })} />
            <span>Allow cheats (commands for operators)</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.eulaAccepted} disabled={running} onChange={(e) => void setCfg({ eulaAccepted: e.target.checked })} />
            <span>
              I accept the{' '}
              <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
                Minecraft EULA
              </a>{' '}
              and the{' '}
              <a href="https://go.microsoft.com/fwlink/?LinkId=521839" target="_blank" rel="noreferrer">
                Privacy Policy
              </a>
            </span>
          </label>
        </section>
      </div>
    </div>
  );
}
