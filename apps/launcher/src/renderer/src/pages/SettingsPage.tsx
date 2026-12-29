import { useEffect, useState } from 'react';
import { ACCENTS, STARTUP_TABS, UI_SCALES, type LaunchRecordSummary, type SecurityStatus, type UpdateState } from '@sleepynes/shared';
import type { AppContext } from '../App';
import { api, cleanError } from '../api';
import Switch, { SettingRow } from '../components/Switch';
import { LOADER_LABEL } from '../loaders';
import Avatar, { clearAvatarCache } from '../components/Avatar';
import { AddAccountModal } from '../components/AccountMenu';
import Icon from '../components/Icon';
import Notice from '../components/Notice';

const SECTIONS = ['General', 'Appearance', 'Minecraft', 'Mods', 'Performance', 'Accounts', 'Privacy', 'Security', 'Diagnostics', 'Updates'] as const;
type Section = (typeof SECTIONS)[number];

export default function SettingsPage({ ctx }: { ctx: AppContext }) {
  const [section, setSection] = useState<Section>('General');
  const [security, setSecurity] = useState<SecurityStatus | null>(null);

  useEffect(() => {
    void api.securityStatus().then(setSecurity);
  }, [ctx.accounts]);

  return (
    <>
      <h1 className="visually-hidden">Settings</h1>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button key={s} aria-current={section === s ? 'page' : undefined} onClick={() => setSection(s)}>
              {s}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <h2>{section}</h2>
          {section === 'General' && <General ctx={ctx} packaged={security?.packaged ?? true} />}
          {section === 'Appearance' && <Appearance ctx={ctx} />}
          {section === 'Minecraft' && <Minecraft ctx={ctx} />}
          {section === 'Mods' && <Mods ctx={ctx} />}
          {section === 'Performance' && <Performance ctx={ctx} />}
          {section === 'Accounts' && <Accounts ctx={ctx} />}
          {section === 'Privacy' && <Privacy ctx={ctx} />}
          {section === 'Security' && <Security status={security} />}
          {section === 'Diagnostics' && <Diagnostics ctx={ctx} />}
          {section === 'Updates' && <Updates ctx={ctx} />}
        </div>
      </div>
    </>
  );
}

const TAB_LABELS: Record<(typeof STARTUP_TABS)[number], string> = { home: 'Home', profiles: 'Profiles', multiplayer: 'Multiplayer', mods: 'Mods' };

function General({ ctx, packaged }: { ctx: AppContext; packaged: boolean }) {
  const { settings, updateSettings } = ctx;
  return (
    <>
      <SettingRow title="Open on" hint="The tab shown when the launcher starts">
        <select className="field-input" aria-label="Startup tab" value={settings.startupTab} onChange={(e) => void updateSettings({ startupTab: e.target.value as (typeof STARTUP_TABS)[number] })}>
          {STARTUP_TABS.map((t) => (
            <option key={t} value={t}>
              {TAB_LABELS[t]}
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow title="Start with Windows" hint={packaged ? 'Opens the launcher when you sign in to Windows' : 'Saved now; takes effect in the installed app (not in development builds)'}>
        <Switch label="Start with Windows" checked={settings.startOnLogin} onChange={(v) => void updateSettings({ startOnLogin: v })} />
      </SettingRow>
      <SettingRow title="Hide launcher while playing" hint="It comes back when the game closes">
        <Switch label="Hide launcher while playing" checked={settings.hideOnLaunch} onChange={(v) => void updateSettings({ hideOnLaunch: v })} />
      </SettingRow>
      <SettingRow title="Show snapshot news" hint="Include weekly snapshot patch notes, not just full releases">
        <Switch label="Show snapshot news" checked={settings.newsSnapshots} onChange={(v) => void updateSettings({ newsSnapshots: v })} />
      </SettingRow>
      <p className="muted disclaimer">Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.</p>
    </>
  );
}

function Appearance({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings } = ctx;
  return (
    <>
      <SettingRow title="Accent color" hint="Used for Play and whatever is selected">
        <div className="swatches" role="radiogroup" aria-label="Accent color">
          {ACCENTS.map((a) => (
            <button
              key={a}
              role="radio"
              aria-checked={settings.accent === a}
              aria-label={a}
              title={a.charAt(0).toUpperCase() + a.slice(1)}
              className={`swatch swatch-${a}`}
              onClick={() => void updateSettings({ accent: a })}
            >
              {settings.accent === a && (
                <span className="swatch-tick">
                  <Icon name="check" size={20} />
                </span>
              )}
            </button>
          ))}
        </div>
      </SettingRow>
      {/* Older versions also had an animated background: it counts as Blocks. The saved values stay the same, so going back to one still works. */}
      <SettingRow title="Background" hint="What you see behind the panels">
        <div className="segmented">
          <button className={settings.background !== 'off' ? 'on' : ''} aria-pressed={settings.background !== 'off'} onClick={() => void updateSettings({ background: 'static' })}>
            Blocks
          </button>
          <button className={settings.background === 'off' ? 'on' : ''} aria-pressed={settings.background === 'off'} onClick={() => void updateSettings({ background: 'off' })}>
            Plain
          </button>
        </div>
      </SettingRow>
      <SettingRow title="Reduce motion" hint="Turns off animations and transitions. Always on when Windows is set to show fewer animations">
        <Switch label="Reduce motion" checked={settings.reduceMotion} onChange={(v) => void updateSettings({ reduceMotion: v })} />
      </SettingRow>
      <SettingRow title="Interface size">
        <div className="segmented">
          {UI_SCALES.map((s) => (
            <button key={s} className={settings.uiScale === s ? 'on' : ''} aria-pressed={settings.uiScale === s} onClick={() => void updateSettings({ uiScale: s })}>
              {Math.round(s * 100)}%
            </button>
          ))}
        </div>
      </SettingRow>
    </>
  );
}

function Minecraft({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, applySettings } = ctx;
  const toInt = (value: string, fallback: number, min: number, max: number) => {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return (
    <>
      <SettingRow title="Fullscreen" hint="Start the game in fullscreen instead of a window">
        <Switch label="Fullscreen" checked={settings.fullscreen} onChange={(v) => void updateSettings({ fullscreen: v })} />
      </SettingRow>
      <SettingRow title="Window size" hint={settings.fullscreen ? 'Not used while fullscreen is on' : 'Width × height in pixels'}>
        <div className="row">
          <input
            aria-label="Window width"
            className="field-input num"
            type="number"
            min={320}
            max={7680}
            disabled={settings.fullscreen}
            value={settings.width}
            onChange={(e) => void updateSettings({ width: toInt(e.target.value, 1280, 320, 7680) })}
          />
          <span className="muted">×</span>
          <input
            aria-label="Window height"
            className="field-input num"
            type="number"
            min={240}
            max={4320}
            disabled={settings.fullscreen}
            value={settings.height}
            onChange={(e) => void updateSettings({ height: toInt(e.target.value, 720, 240, 4320) })}
          />
        </div>
      </SettingRow>
      <div className="setting-block">
        <div className="setting-text">
          <span>Java executable</span>
          <small className="muted">Automatic downloads the right Java for each Minecraft version. A chosen file must be a working java/javaw executable.</small>
        </div>
        <div className="path-box" title={settings.javaPath || undefined}>
          {settings.javaPath || 'Automatic'}
        </div>
        <div className="row">
          {/* The Java path is only ever set by the main process (native file dialog + validation). */}
          <button className="btn" onClick={() => void applySettings(api.pickJava)}>
            Choose java.exe…
          </button>
          {settings.javaPath && (
            <button className="btn" onClick={() => void applySettings(api.clearJava)}>
              Use automatic
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function Mods({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, goTo } = ctx;
  return (
    <>
      <SettingRow title="Allow pre-release mod versions" hint="Off: newest stable release, a beta only when no stable build exists for your version, never alphas. On: always the newest build.">
        <Switch label="Allow pre-release mod versions" checked={settings.allowPrereleaseMods} onChange={(v) => void updateSettings({ allowPrereleaseMods: v })} />
      </SettingRow>
      <SettingRow title="Check for mod updates on every launch" hint="Off keeps your installed versions until you change which mods are enabled">
        <Switch label="Check for mod updates on every launch" checked={settings.updateModsOnLaunch} onChange={(v) => void updateSettings({ updateModsOnLaunch: v })} />
      </SettingRow>
      <SettingRow title="Choose mods" hint="Mods are chosen per profile">
        <button className="btn" onClick={() => goTo('mods')}>
          Open Mods
        </button>
      </SettingRow>
    </>
  );
}

function Performance({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, info } = ctx;
  const maxMemory = Math.max(2048, Math.floor((info.totalMemoryMb * 0.75) / 512) * 512);
  return (
    <>
      <div className="setting-block">
        <div className="setting-text">
          <span>Game memory</span>
          <small className="muted">Your PC has {(info.totalMemoryMb / 1024).toFixed(1)} GB. 3–4 GB suits the performance pack; more is rarely faster. Profiles can override this.</small>
        </div>
        <div className="setting-slider">
          <input
            aria-label="Game memory"
            type="range"
            min={1024}
            max={maxMemory}
            step={512}
            value={Math.min(settings.memoryMb, maxMemory)}
            onChange={(e) => void updateSettings({ memoryMb: Number(e.target.value) })}
          />
          <strong>{(settings.memoryMb / 1024).toFixed(1)} GB</strong>
        </div>
      </div>
      <div className="setting-block">
        <div className="setting-text">
          <span>Parallel downloads</span>
          <small className="muted">How many files download at once when installing. Lower it on slow or shared connections.</small>
        </div>
        <div className="setting-slider">
          <input
            aria-label="Parallel downloads"
            type="range"
            min={2}
            max={32}
            step={2}
            value={settings.downloadConcurrency}
            onChange={(e) => void updateSettings({ downloadConcurrency: Number(e.target.value) })}
          />
          <strong>{settings.downloadConcurrency}</strong>
        </div>
      </div>
    </>
  );
}

function Accounts({ ctx }: { ctx: AppContext }) {
  const { accounts, setAccounts, info, onError } = ctx;
  const [adding, setAdding] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const msCount = accounts.accounts.filter((a) => a.type === 'msa').length;
  const run = async (action: () => Promise<typeof accounts>) => {
    try {
      setAccounts(await action());
    } catch (e) {
      onError(cleanError(e));
    }
  };
  return (
    <>
      <div className="account-list">
        {accounts.accounts.length === 0 && <p className="empty">No accounts yet. Add one to play.</p>}
        {accounts.accounts.map((a) => (
          <div key={a.id} className={`item-row account-row ${a.id === accounts.selected ? 'selected' : ''}`}>
            <button className="account-pick" aria-current={a.id === accounts.selected ? 'true' : undefined} title={`Use ${a.name}`} onClick={() => void run(() => api.selectAccount(a.id))}>
              <Avatar account={a} size={40} />
              <span>
                <b className="cut">{a.name}</b>
                <span className="muted">
                  {a.type === 'msa' ? 'Microsoft' : 'Offline'}
                  {a.id === accounts.selected && ', in use'}
                </span>
              </span>
            </button>
            <button className="btn small-btn" onClick={() => void run(() => api.removeAccount(a.id))}>
              Remove
            </button>
          </div>
        ))}
      </div>
      <div className="row wrap">
        <button className="btn primary" onClick={() => setAdding(true)}>
          Add account
        </button>
        {msCount > 0 &&
          (confirmSignOut ? (
            <button className="btn danger" onClick={() => void run(api.signOutMicrosoft).then(() => setConfirmSignOut(false))}>
              Sign out {msCount} Microsoft account{msCount > 1 ? 's' : ''}?
            </button>
          ) : (
            <button className="btn" onClick={() => setConfirmSignOut(true)}>
              Sign out of Microsoft
            </button>
          ))}
      </div>
      <p className="muted">
        Removing a Microsoft account deletes its saved sign-in from this PC immediately. Your password is never seen or stored by the launcher.
        {info.msConfigured && ' Offline accounts need a signed-in Microsoft account, so they stop working once the last one is gone.'}
      </p>
      {adding && <AddAccountModal accounts={accounts} setAccounts={setAccounts} msConfigured={info.msConfigured} onClose={() => setAdding(false)} />}
    </>
  );
}

function Privacy({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, onError } = ctx;
  const [cleared, setCleared] = useState(false);
  return (
    <>
      <SettingRow title="Load player skins" hint="Fetches your skin from Mojang to draw your head in the launcher. Off shows a letter instead.">
        <Switch
          label="Load player skins"
          checked={settings.loadSkins}
          onChange={(v) => {
            clearAvatarCache();
            void updateSettings({ loadSkins: v });
          }}
        />
      </SettingRow>
      <SettingRow title="Skin cache" hint={cleared ? 'Cleared.' : 'Downloaded skins are kept for a day'}>
        <button
          className="btn"
          onClick={() =>
            api.clearSkinCache().then(
              () => {
                clearAvatarCache();
                setCleared(true);
              },
              (e) => onError(cleanError(e)),
            )
          }
        >
          Clear
        </button>
      </SettingRow>
      <SettingRow title="Launcher data" hint="Settings, encrypted accounts, game files and logs">
        <button className="btn" onClick={() => void api.openDataFolder()}>
          Open folder
        </button>
      </SettingRow>
      <div className="privacy-notes">
        <h3>What leaves your PC</h3>
        <ul>
          <li>
            <b>Microsoft / Xbox / Mojang:</b> sign-in, ownership check, game files, Java, skins and patch notes.
          </li>
          <li>
            <b>Modrinth:</b> which mods you install, to download them.
          </li>
          <li>
            <b>Fabric:</b> the loader for your Minecraft version.
          </li>
          <li>
            <b>Servers you add or join:</b> a status ping (no account data) and, when joining, what Minecraft itself sends.
          </li>
        </ul>
        <p className="muted">There is no telemetry or analytics. Nothing is sent to SleepynesLauncher servers.</p>
      </div>
    </>
  );
}

function Security({ status }: { status: SecurityStatus | null }) {
  if (!status) return <p className="muted">Loading…</p>;
  const rows: [string, boolean, string][] = [
    [
      'Encrypted sign-in storage',
      status.encryptionAvailable,
      status.encryptionAvailable ? 'Windows DPAPI protects saved Microsoft sign-ins' : 'Unavailable: Microsoft accounts are refused rather than stored unencrypted',
    ],
    ['Sandboxed interface', status.sandbox && status.contextIsolation, 'The interface has no access to your files or Node.js'],
    ['Content Security Policy', status.csp === 'strict', status.csp === 'strict' ? 'Only bundled scripts can run' : 'Relaxed for the development server'],
    ['Installed build', status.packaged, status.packaged ? 'Integrity-checked app archive with hardened Electron fuses' : 'Development build (fuses apply to installed builds)'],
  ];
  return (
    <>
      <ul className="security-list">
        {rows.map(([title, ok, detail]) => (
          <li key={title}>
            <span className={ok ? 'ok-text' : 'warn-text'} role="img" aria-label={ok ? 'active' : 'attention'}>
              <Icon name={ok ? 'check' : 'warning'} />
            </span>
            <span>
              <b>{title}</b>
              <small className="muted">{detail}</small>
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">
        Electron {status.electron}, Chromium {status.chrome}, {status.microsoftAccounts} saved Microsoft sign-in{status.microsoftAccounts === 1 ? '' : 's'}. Mods are Java programs that run with your
        permissions; only install mods you trust.
      </p>
    </>
  );
}

function Diagnostics({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, onError } = ctx;
  const [summary, setSummary] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [history, setHistory] = useState<LaunchRecordSummary[] | null>(null);
  useEffect(() => {
    api.launchHistory().then(setHistory, () => setHistory([]));
  }, []);
  const OUTCOME: Record<LaunchRecordSummary['outcome'], string> = { worked: 'Worked', crashed: 'Crashed', 'failed-to-start': "Didn't start", 'closed-by-user': 'Closed by you' };
  return (
    <>
      <SettingRow title="Check this profile" hint="Looks for broken or duplicate mod files, mods for another loader, missing dependencies, memory and Java problems. Changes nothing.">
        <button className="btn primary" onClick={() => ctx.diagnose('check')}>
          Run check
        </button>
      </SettingRow>
      <SettingRow title="Last launch" hint="Explains what went wrong in the most recent launch and suggests fixes you can review">
        <button className="btn" onClick={() => ctx.diagnose('crash')}>
          Diagnose
        </button>
      </SettingRow>
      {history && history.length > 0 && (
        <div className="setting-block">
          <div className="setting-text">
            <span>Recent launches</span>
            <small className="muted">Kept on this PC only, to compare a crash with the last launch that worked.</small>
          </div>
          <ul className="launch-history">
            {history.slice(0, 8).map((h) => (
              <li key={h.at}>
                <span className={h.outcome === 'worked' ? 'ok-text' : h.outcome === 'closed-by-user' ? 'muted' : 'error-text'}>{OUTCOME[h.outcome]}</span>
                <span>
                  {h.profileName}, {LOADER_LABEL[h.loader]} {h.gameVersion}
                  {h.exitCode != null && h.outcome === 'crashed' ? `, exit code ${h.exitCode}` : ''}
                </span>
                <small className="muted">
                  {new Date(h.at).toLocaleString()}
                  {h.fixesApplied.length ? `, fixed: ${h.fixesApplied.join(', ')}` : ''}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SettingRow title="Console history" hint="Lines of game output kept in the Console tab">
        <select className="field-input" aria-label="Console history" value={settings.consoleLines} onChange={(e) => void updateSettings({ consoleLines: Number(e.target.value) })}>
          {[1000, 3000, 10000, 20000].map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString()} lines
            </option>
          ))}
        </select>
      </SettingRow>
      <SettingRow title="Game logs" hint="latest.log and crash reports for the selected profile">
        <button className="btn" onClick={() => api.openLogs().catch((e) => onError(cleanError(e)))}>
          Open logs folder
        </button>
      </SettingRow>
      <div className="setting-block">
        <div className="setting-text">
          <span>Support summary</span>
          <small className="muted">Versions and settings to paste when asking for help. Contains no names, account IDs, tokens or file paths; review it before sharing.</small>
        </div>
        {summary && <pre className="console summary">{summary}</pre>}
        <div className="row">
          <button className="btn" onClick={() => api.diagnosticsSummary().then(setSummary, (e) => onError(cleanError(e)))}>
            {summary ? 'Refresh' : 'Show summary'}
          </button>
          {summary && (
            <button
              className="btn primary"
              onClick={() =>
                void navigator.clipboard.writeText(summary).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                })
              }
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

const UPDATE_STATE_TEXT: Record<UpdateState, string> = {
  disabled: 'Automatic updates are not set up in this build.',
  idle: 'Not checked yet.',
  checking: 'Checking for updates…',
  'up-to-date': "You're on the latest version.",
  available: 'A new version is available.',
  downloading: 'Downloading the update…',
  ready: 'The update is downloaded and verified. Restart to install it.',
  error: 'The last update attempt failed.',
};

function Updates({ ctx }: { ctx: AppContext }) {
  const { settings, updateSettings, update, onError } = ctx;
  const [working, setWorking] = useState(false);
  const act = (fn: () => Promise<unknown>) => async () => {
    setWorking(true);
    try {
      await fn();
    } catch (e) {
      onError(cleanError(e));
    } finally {
      setWorking(false);
    }
  };
  const state = update?.state ?? 'idle';
  const busy = working || state === 'checking' || state === 'downloading';

  return (
    <>
      <SettingRow title="Installed version" hint="SleepynesLauncher">
        <strong>v{ctx.info.version}</strong>
      </SettingRow>
      <SettingRow title="Status" hint={update?.lastChecked ? `Last checked ${new Date(update.lastChecked).toLocaleString()}` : undefined}>
        <span className={state === 'error' ? 'error-text' : state === 'ready' || state === 'available' ? 'ok-text' : 'muted'}>{UPDATE_STATE_TEXT[state]}</span>
      </SettingRow>
      {state === 'error' && update?.error && <Notice kind="error">{update.error}</Notice>}

      {update?.latest && (
        <div className="update-card">
          <div className="row between">
            <strong>Version {update.latest.version}</strong>
            <span className="muted">
              {(update.latest.size / 1024 / 1024).toFixed(0)} MB, {new Date(update.latest.releasedAt).toLocaleDateString()}
            </span>
          </div>
          {update.latest.notes && <p className="update-notes">{update.latest.notes}</p>}
        </div>
      )}

      {state !== 'disabled' && (
        <div className="row wrap update-actions">
          {state === 'ready' ? (
            <button className="btn primary" disabled={working} onClick={act(() => api.installUpdate())}>
              Restart to update
            </button>
          ) : state === 'available' && update?.portable ? (
            <button className="btn primary" disabled={!update.hasDownloadPage} onClick={act(() => api.openUpdatePage())}>
              Open download page
            </button>
          ) : state === 'available' ? (
            <button className="btn primary" disabled={busy} onClick={act(() => api.downloadUpdate())}>
              Download update
            </button>
          ) : null}
          <button className="btn" disabled={busy || state === 'ready'} onClick={act(() => api.checkForUpdates())}>
            {state === 'checking' ? 'Checking…' : 'Check now'}
          </button>
        </div>
      )}

      <SettingRow title="Download updates automatically" hint="Checks every few hours and downloads in the background. Installing always waits until you press Restart to update.">
        <Switch label="Download updates automatically" checked={settings.autoUpdate} onChange={(v) => void updateSettings({ autoUpdate: v })} />
      </SettingRow>
      <p className="muted">
        Every update is signed by SleepynesLauncher and checked against its exact size and SHA-512 before it runs; anything else is ignored. Updates never change your profiles, mods, accounts or
        worlds.
      </p>
    </>
  );
}
