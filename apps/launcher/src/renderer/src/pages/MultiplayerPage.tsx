import { useState, type FormEvent } from 'react';
import type { AppContext, HostStatus } from '../App';
import { api, cleanError } from '../api';
import { PanelTabs } from '../components/FrameSlots';
import NameTags from '../components/NameTags';
import ServerCard from '../components/ServerCard';
import ServerConsole from '../components/ServerConsole';
import Tabs from '../components/Tabs';
import { LOADER_LABEL } from '../loaders';

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const STATE_LABEL: Record<HostStatus['state'], string> = { stopped: 'Stopped', preparing: 'Preparing', starting: 'Starting', running: 'Running' };

export default function MultiplayerPage({ ctx, server }: { ctx: AppContext; server: HostStatus }) {
  const [view, setView] = useState<'servers' | 'host'>('servers');
  return (
    <>
      <PanelTabs>
        <Tabs
          label="Multiplayer"
          tabs={[
            { id: 'servers', label: 'Servers' },
            { id: 'host', label: 'Host a server', live: server.state === 'running' },
          ]}
          value={view}
          onChange={setView}
        />
      </PanelTabs>
      <h1>Multiplayer</h1>
      {view === 'servers' ? <ServerList ctx={ctx} /> : <HostPanel ctx={ctx} server={server} />}
    </>
  );
}

function ServerList({ ctx }: { ctx: AppContext }) {
  const { settings, profile, updateSettings, launch, accounts, play, onError } = ctx;
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [direct, setDirect] = useState(settings.lastServer);
  const joinDisabled = launch.state !== 'idle' || !accounts.selected;

  function add(e: FormEvent) {
    e.preventDefault();
    const addr = address.trim();
    if (settings.servers.some((s) => s.address.toLowerCase() === addr.toLowerCase())) return onError('That server is already in your list');
    void updateSettings({ servers: [...settings.servers, { name: name.trim() || addr, address: addr }] });
    setName('');
    setAddress('');
  }

  function directJoin(e: FormEvent) {
    e.preventDefault();
    void updateSettings({ lastServer: direct.trim() });
    void play(direct.trim());
  }

  return (
    <div className="mp-grid">
      <div className="stack">
        {settings.servers.length === 0 && (
          <div className="empty">
            <h2>No servers yet</h2>
            <p>Add your friend's server on the right. It'll show live player counts and ping here.</p>
          </div>
        )}
        {settings.servers.map((s) => (
          <ServerCard
            key={s.address}
            server={s}
            onJoin={(a) => void play(a)}
            joinDisabled={joinDisabled}
            onRemove={() => void updateSettings({ servers: settings.servers.filter((x) => x.address !== s.address) })}
          />
        ))}
      </div>

      <div className="stack">
        <form onSubmit={add}>
          <h2>Add server</h2>
          <label className="field">
            <span>Name</span>
            <input className="field-input" placeholder="Friend's world" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            <span>Address</span>
            <input className="field-input" placeholder="192.168.1.20 or play.example.com" maxLength={255} value={address} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <button className="btn primary wide" type="submit" disabled={!address.trim()}>
            Save server
          </button>
        </form>

        <form onSubmit={directJoin}>
          <h2>Direct connect</h2>
          <div className="row">
            <input className="field-input" placeholder="Address" maxLength={255} value={direct} onChange={(e) => setDirect(e.target.value)} />
            <button className="btn primary" type="submit" disabled={!direct.trim() || joinDisabled}>
              Join
            </button>
          </div>
          <p className="muted">
            Joins with the "{profile.name}" profile (Minecraft {profile.gameVersion ?? '?'}, {LOADER_LABEL[profile.loader]}). It must match the server's version.
          </p>
        </form>
      </div>
    </div>
  );
}

function HostPanel({ ctx, server }: { ctx: AppContext; server: HostStatus }) {
  const { settings, profile, updateSettings, onError } = ctx;
  const cfg = settings.server;
  const [friend, setFriend] = useState('');
  const running = server.state !== 'stopped';

  const setCfg = (patch: Partial<typeof cfg>) => updateSettings({ server: { ...cfg, ...patch } });

  async function setFriends(friends: string[]) {
    await setCfg({ friends });
    api.syncWhitelist().catch((e) => onError(cleanError(e)));
  }

  // Applied immediately: ops.json is rewritten and a running server gets an op/deop command.
  async function setOperator(grantHostOp: boolean) {
    await setCfg({ grantHostOp });
    api.syncWhitelist().catch((e) => onError(cleanError(e)));
  }

  // Switching modes rewrites the whitelist right away: online mode needs real Mojang UUIDs for every name.
  async function setOnlineMode(onlineMode: boolean) {
    await setCfg({ onlineMode });
    api.syncWhitelist().catch((e) => onError(cleanError(e)));
  }

  function addFriend(e: FormEvent) {
    e.preventDefault();
    const name = friend.trim();
    if (!NAME_RE.test(name)) return onError('Minecraft names are 3-16 characters: letters, numbers, underscore');
    if (!cfg.friends.some((f) => f.toLowerCase() === name.toLowerCase())) void setFriends([...cfg.friends, name]);
    setFriend('');
  }

  async function start() {
    try {
      await api.startServer();
    } catch (e) {
      onError(cleanError(e));
    }
  }

  const startLabel = server.state === 'preparing' ? (server.progress?.stage ?? 'Preparing…') : server.state === 'starting' ? 'Starting…' : 'Start server';

  return (
    <div className="mp-grid">
      <div className="stack">
        <section>
          <div className="server-head">
            <h2>Your server, Minecraft {profile.gameVersion}</h2>
            <span className="tag">{STATE_LABEL[server.state]}</span>
          </div>
          {cfg.onlineMode ? (
            <p className="muted">
              Runs the official server on this PC in online mode: Mojang verifies every player, so only the real owners of the listed names can join. Everyone needs a Microsoft account that owns
              Minecraft: Java Edition.
            </p>
          ) : (
            <p className="muted">
              Runs the official server on this PC in offline mode, so offline accounts can join. Only the names you list are let in, but offline mode can't check that a player really owns a name:
              anyone who has your address and types a listed name gets in. Share the address only with the friends you invite.
            </p>
          )}

          {server.state === 'running' && <ShareAddresses addresses={server.lanAddresses} port={cfg.port} />}

          <div className="row wrap">
            {server.state === 'running' || server.state === 'starting' ? (
              <button className="btn danger" onClick={() => void api.stopServer()}>
                Stop server
              </button>
            ) : (
              <button className="btn primary" disabled={running || !cfg.eulaAccepted || !profile.gameVersion} onClick={() => void start()}>
                {startLabel}
              </button>
            )}
            <button className="btn" onClick={() => void api.openServerFolder()}>
              Open folder
            </button>
          </div>
          {!cfg.eulaAccepted && <p className="muted">Accept the EULA on the right to enable the server.</p>}
        </section>

        {server.logs.length > 0 && (
          <ServerConsole
            logs={server.logs}
            running={running}
            placeholder="Command, e.g. time set day"
            hint="Commands typed here run with full server rights; you don't need to be operator in-game."
            onSend={(command) => void api.serverCommand(command)}
          />
        )}
      </div>

      <div className="stack">
        <section>
          <h2>Friends allowed</h2>
          <p className="muted">Exact Minecraft names. You're added automatically.</p>
          <NameTags names={cfg.friends} onRemove={(name) => void setFriends(cfg.friends.filter((f) => f !== name))} />
          <form onSubmit={addFriend} className="row">
            <input className="field-input" placeholder="Friend's name" value={friend} maxLength={16} onChange={(e) => setFriend(e.target.value)} />
            <button className="btn" type="submit" disabled={!friend.trim()}>
              Add
            </button>
          </form>

          <label className="check">
            <input type="checkbox" checked={cfg.grantHostOp} onChange={(e) => void setOperator(e.target.checked)} />
            <span>Make me operator in-game (/gamemode, /tp, /whitelist…)</span>
          </label>
          <p className={cfg.grantHostOp && !cfg.onlineMode ? 'warn-text' : 'muted'}>
            {cfg.onlineMode
              ? 'Online mode verifies your account, so only you get these rights.'
              : "Offline mode can't verify names, so anyone who joins as you would get the same full rights. Leave this off unless you need commands in-game; the server console here works either way."}
          </p>
        </section>

        <section>
          <h2>Server settings</h2>
          <div className="row">
            <label className="field grow">
              <span>Port</span>
              <input
                className="field-input"
                type="number"
                min={1024}
                max={65535}
                value={cfg.port}
                disabled={running}
                onChange={(e) => void setCfg({ port: Math.min(65535, Math.max(1024, Number(e.target.value) || 25565)) })}
              />
            </label>
            <label className="field grow">
              <span>RAM (GB)</span>
              <input
                className="field-input"
                type="number"
                min={1}
                max={16}
                step={0.5}
                value={cfg.memoryMb / 1024}
                disabled={running}
                onChange={(e) => void setCfg({ memoryMb: Math.min(32768, Math.max(512, Math.round((Number(e.target.value) || 2) * 1024))) })}
              />
            </label>
          </div>
          <label className="field">
            <span>Server name (MOTD)</span>
            <input className="field-input" value={cfg.motd} maxLength={128} disabled={running} onChange={(e) => void setCfg({ motd: e.target.value.replace(/[\r\n]/g, '') })} />
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.onlineMode} disabled={running} onChange={(e) => void setOnlineMode(e.target.checked)} />
            <span>Online mode: verify players with Mojang</span>
          </label>
          <p className="muted">
            {cfg.onlineMode ? 'Names are verified, so impersonation is impossible. Offline accounts can no longer join.' : 'Off lets offline accounts join, but names are not verified.'}
          </p>
          <label className="check">
            <input type="checkbox" checked={cfg.eulaAccepted} disabled={running} onChange={(e) => void setCfg({ eulaAccepted: e.target.checked })} />
            <span>
              I accept the{' '}
              <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">
                Minecraft EULA
              </a>
            </span>
          </label>
        </section>
      </div>
    </div>
  );
}

function ShareAddresses({ addresses, port }: { addresses: string[]; port: number }) {
  const withPort = (ip: string) => (port === 25565 ? ip : `${ip}:${port}`);
  return (
    <div className="share">
      <div>
        <strong>Same Wi-Fi:</strong> your friend joins{' '}
        {addresses.length ? (
          addresses.map((ip) => (
            <button key={ip} className="code small-code" title="Click to copy" onClick={() => navigator.clipboard.writeText(withPort(ip))}>
              {withPort(ip)}
            </button>
          ))
        ) : (
          <span className="muted">(no network found)</span>
        )}
      </div>
      <div>
        <strong>Over the internet:</strong> forward TCP port {port} on your router, or use{' '}
        <a href="https://playit.gg" target="_blank" rel="noreferrer">
          playit.gg
        </a>{' '}
        or{' '}
        <a href="https://tailscale.com" target="_blank" rel="noreferrer">
          Tailscale
        </a>
        . Allow Java through Windows Firewall if asked.
      </div>
    </div>
  );
}
