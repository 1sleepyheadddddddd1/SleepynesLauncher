import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LaunchRecordSummary, AccountList, AppInfo, BedrockHostInfo, Edition, GameState, HostInfo, HostState, InstallProfile, PackModInfo, Progress, ProfilePatch, Settings, SettingsPatch, UpdateStatus, VersionList } from '@sleepynes/shared';
import { api, cleanError } from './api';
import AccountMenu from './components/AccountMenu';
import { FrameSlots } from './components/FrameSlots';
import Icon from './components/Icon';
import Notice from './components/Notice';
import SideMenu from './components/SideMenu';
import { launchFailure } from './home/launch-view';
import HomePage from './pages/HomePage';
import ProfilesPage from './pages/ProfilesPage';
import MultiplayerPage from './pages/MultiplayerPage';
import ModsPage from './pages/ModsPage';
import SettingsPage from './pages/SettingsPage';
import ConsolePage from './pages/ConsolePage';
import DiagnosisModal from './components/DiagnosisModal';
import BedrockHomePage from './pages/bedrock/BedrockHomePage';
import BedrockWorldsPage from './pages/bedrock/BedrockWorldsPage';
import BedrockMultiplayerPage from './pages/bedrock/BedrockMultiplayerPage';

export type Tab = 'home' | 'profiles' | 'multiplayer' | 'mods' | 'worlds' | 'settings' | 'console';

const TABS: { id: Tab; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'profiles', label: 'Profiles' },
  { id: 'multiplayer', label: 'Multiplayer' },
  { id: 'mods', label: 'Mods' },
  { id: 'console', label: 'Console' },
  { id: 'settings', label: 'Settings' },
];

// Bedrock has no versions, loaders or Java mods: its tabs cover playing, content and multiplayer.
const BEDROCK_TABS: { id: Tab; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'worlds', label: 'Worlds & packs' },
  { id: 'multiplayer', label: 'Multiplayer' },
  { id: 'settings', label: 'Settings' },
];

export interface LaunchStatus {
  state: GameState;
  progress: Progress | null;
  error: string | null;
  lastExit: { code: number | null; at: number; outcome: LaunchRecordSummary['outcome'] | null } | null;
}

export interface HostStatus extends HostInfo {
  logs: string[];
  progress: Progress | null;
}

export interface BedrockHostStatus extends BedrockHostInfo {
  logs: string[];
  progress: Progress | null;
}

/** Everything a page needs to read or change shared state. */
export interface AppContext {
  info: AppInfo;
  settings: Settings;
  profile: InstallProfile;
  accounts: AccountList;
  setAccounts: (a: AccountList) => void;
  versions: VersionList | null;
  mods: PackModInfo[];
  updateSettings: (patch: SettingsPatch) => Promise<void>;
  updateProfile: (patch: ProfilePatch, id?: string) => Promise<void>;
  applySettings: (action: () => Promise<Settings>) => Promise<void>;
  launch: LaunchStatus;
  play: (join?: string) => Promise<void>;
  /** Clears what the last launch reported, so its message goes away. */
  dismissFailure: () => void;
  onError: (message: string) => void;
  goTo: (tab: Tab) => void;
  /** Opens the diagnosis dialog for the last launch ('crash') or a pre-launch check of the selected profile. */
  diagnose: (kind: 'crash' | 'check') => void;
  /** A mod search requested from elsewhere (e.g. a diagnosis fix); ModsPage consumes it once. */
  pendingModSearch: string | null;
  consumeModSearch: () => void;
  /** Signed automatic updates; null until the main process reports. */
  update: UpdateStatus | null;
}

/** Whether Windows is set to show fewer animations; follows the setting while the launcher is open. */
function useSystemReducedMotion() {
  const [query] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'));
  const [reduced, setReduced] = useState(query.matches);
  useEffect(() => {
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return reduced;
}

export default function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [versions, setVersions] = useState<VersionList | null>(null);
  const [mods, setMods] = useState<PackModInfo[]>([]);
  const [accounts, setAccounts] = useState<AccountList>({ selected: null, accounts: [] });
  const [tab, setTab] = useState<Tab>('home');
  const [launch, setLaunch] = useState<LaunchStatus>({ state: 'idle', progress: null, error: null, lastExit: null });
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const systemReducedMotion = useSystemReducedMotion();
  const [server, setServer] = useState<HostStatus>({ state: 'stopped', logs: [], progress: null, lanAddresses: [] });
  const [bedrockHost, setBedrockHost] = useState<BedrockHostStatus>({ state: 'stopped', logs: [], progress: null, lanAddresses: [], version: null });
  const [diagnosis, setDiagnosis] = useState<'crash' | 'check' | null>(null);
  const [pendingModSearch, setPendingModSearch] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const maxLines = useRef(3000);
  // Parts of the frame that the current page fills (see FrameSlots).
  const [tabSlot, setTabSlot] = useState<HTMLElement | null>(null);
  const [bottomSlot, setBottomSlot] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ tabs: tabSlot, bottom: bottomSlot }), [tabSlot, bottomSlot]);

  const loadVersions = useCallback(() => {
    setVersionsError(null);
    api.listVersions().then(setVersions, (e) => setVersionsError(cleanError(e)));
  }, []);

  useEffect(() => {
    void api.info().then(setInfo);
    void api.getSettings().then((s) => {
      setSettings(s);
      setTab(s.startupTab);
    });
    void api.listAccounts().then(setAccounts);
    void api.listMods().then(setMods);
    loadVersions();
    void api.serverInfo().then((s) => setServer((prev) => ({ ...prev, ...s })));
    void api.bedrockHostInfo().then((s) => setBedrockHost((prev) => ({ ...prev, ...s })));
    void api.updateStatus().then(setUpdate);
    const trim = (prev: string[], line: string) => [...prev.slice(-(maxLines.current - 1)), line];
    const unsubscribers = [
      api.onSettingsChanged(setSettings),
      api.onMaximized(setMaximized),
      api.onState((state) => setLaunch((prev) => ({ ...prev, state, progress: state === 'preparing' || state === 'starting' ? prev.progress : null }))),
      api.onProgress((progress) => setLaunch((prev) => ({ ...prev, progress }))),
      api.onExited(({ code, outcome }) => setLaunch((prev) => ({ ...prev, lastExit: { code, at: Date.now(), outcome: outcome ?? null } }))),
      api.onLog((line) => setLogs((prev) => trim(prev, line))),
      api.onServerState((state: HostState) =>
        // Refresh addresses on each change in case the network changed.
        api.serverInfo().then((s) => setServer((prev) => ({ ...prev, ...s, state, progress: state === 'preparing' ? prev.progress : null }))),
      ),
      api.onServerProgress((p) => setServer((prev) => ({ ...prev, progress: p }))),
      api.onServerLog((line) => setServer((prev) => ({ ...prev, logs: trim(prev.logs, line) }))),
      api.onBedrockHostState((state: HostState) =>
        api.bedrockHostInfo().then((s) => setBedrockHost((prev) => ({ ...prev, ...s, state, progress: state === 'preparing' ? prev.progress : null }))),
      ),
      api.onBedrockHostProgress((p) => setBedrockHost((prev) => ({ ...prev, progress: p }))),
      api.onBedrockHostLog((line) => setBedrockHost((prev) => ({ ...prev, logs: trim(prev.logs, line) }))),
      api.onUpdateStatus(setUpdate),
    ];
    return () => unsubscribers.forEach((off) => off());
  }, [loadVersions]);

  useEffect(() => {
    if (settings) maxLines.current = settings.consoleLines;
  }, [settings]);

  const applySettings = useCallback(async (action: () => Promise<Settings>) => {
    try {
      setSettings(await action());
    } catch (e) {
      setError(cleanError(e));
    }
  }, []);
  const updateSettings = useCallback((patch: SettingsPatch) => applySettings(() => api.setSettings(patch)), [applySettings]);

  const profile = settings ? (settings.profiles.find((p) => p.id === settings.selectedProfile) ?? settings.profiles[0]!) : null;

  // First run: give a profile without a version the latest release.
  useEffect(() => {
    if (profile && versions && !profile.gameVersion) void applySettings(() => api.updateProfile(profile.id, { gameVersion: versions.latest }));
  }, [profile, versions, applySettings]);

  async function play(join?: string) {
    // Main would refuse, and that refusal would show up as a failed start once the game closes.
    if (launch.state !== 'idle') return;
    setError(null);
    // Progress and Cancel are on Java's Home. Settings can start Java from Bedrock too.
    if (settings?.edition === 'bedrock') await updateSettings({ edition: 'java' });
    setTab('home');
    setLaunch((prev) => ({ ...prev, error: null, lastExit: null, progress: null }));
    try {
      await api.launch(join ? { join } : {});
    } catch (e) {
      const message = cleanError(e);
      // A launch the user cancelled isn't a failure: there is nothing to report.
      setLaunch((prev) => ({ ...prev, error: message === 'Launch cancelled' ? null : message }));
    }
  }

  const dismissFailure = () => setLaunch((prev) => ({ ...prev, error: null, lastExit: null }));

  if (!settings || !info || !profile) return <div className="splash">Loading…</div>;

  const bedrock = settings.edition === 'bedrock';
  const tabs = bedrock ? BEDROCK_TABS : TABS;
  // A tab that doesn't exist in this edition (e.g. Mods after switching to Bedrock) falls back to Home.
  const shown: Tab = tabs.some((t) => t.id === tab) ? tab : 'home';
  const switchEdition = (edition: Edition) => {
    if (edition === settings.edition) return;
    void updateSettings({ edition });
    setTab('home');
  };

  // Java's launches are nothing to a player who is on the Bedrock side.
  const failure = bedrock ? null : launchFailure(launch);

  const ctx: AppContext = {
    info,
    settings,
    profile,
    accounts,
    setAccounts,
    versions,
    mods,
    updateSettings,
    updateProfile: (patch, id = profile.id) => applySettings(() => api.updateProfile(id, patch)),
    applySettings,
    launch,
    play,
    dismissFailure,
    onError: setError,
    goTo: setTab,
    diagnose: (kind) => setDiagnosis(kind),
    pendingModSearch,
    consumeModSearch: () => setPendingModSearch(null),
    update,
  };

  const items = tabs.map((t) => {
    if (t.id === 'multiplayer' && (bedrock ? bedrockHost : server).state === 'running') return { ...t, live: 'Your server is running' };
    if (t.id === 'home' && !bedrock && launch.state !== 'idle') return { ...t, live: 'Minecraft is starting or running' };
    return t;
  });

  return (
    <FrameSlots.Provider value={slots}>
      <div className="app" data-accent={settings.accent} data-bg={settings.background} data-reduce-motion={settings.reduceMotion || systemReducedMotion ? '' : undefined}>
        <header className="titlebar">
          <div className="brand">
            <img className="brand-icon" src="./icon.png" alt="" />
            <span>SleepynesLauncher</span>
          </div>
          <div className="segmented edition-switch" role="radiogroup" aria-label="Edition">
            {(['java', 'bedrock'] as const).map((e) => (
              <button key={e} role="radio" aria-checked={settings.edition === e} className={settings.edition === e ? 'on' : ''} onClick={() => switchEdition(e)}>
                {e === 'java' ? 'Java' : 'Bedrock'}
              </button>
            ))}
          </div>
          <div className="titlebar-right">
            {update?.state === 'ready' && (
              <button className="btn primary small-btn update-pill" title={`Version ${update.latest?.version} is downloaded and verified`} onClick={() => api.installUpdate().catch((e) => setError(cleanError(e)))}>
                Restart to update
              </button>
            )}
            {/* The portable .exe can't replace itself, so it leads to the download page instead. */}
            {update?.state === 'available' && update.portable && update.hasDownloadPage && (
              <button className="btn primary small-btn update-pill" title={`Version ${update.latest?.version} is out. Opens the download page`} onClick={() => api.openUpdatePage().catch((e) => setError(cleanError(e)))}>
                Update available
              </button>
            )}
            <AccountMenu accounts={accounts} setAccounts={setAccounts} msConfigured={info.msConfigured} />
            {/* Wrapped on purpose: the bridge clones every argument, and a click event can't be cloned. */}
            <div className="window-controls">
              <button onClick={() => api.minimize()} aria-label="Minimize">
                <Icon name="minimize" />
              </button>
              <button onClick={() => api.toggleMaximize()} aria-label={maximized ? 'Restore' : 'Maximize'}>
                <Icon name={maximized ? 'restore' : 'maximize'} />
              </button>
              <button className="close" onClick={() => api.close()} aria-label="Close">
                <Icon name="close" />
              </button>
            </div>
          </div>
        </header>

        <div className="frame">
          <SideMenu items={items} current={shown} onSelect={setTab} />
          <div className="tab-slot" ref={setTabSlot} />
          <main className="panel-face content">
            {error && (
              <Notice kind="error" className="floating" role="alert" onClose={() => setError(null)}>
                {error}
              </Notice>
            )}
            {/* Bedrock has no version list, so its side doesn't need one. */}
            {versionsError && !bedrock && (
              <Notice kind="error" role="alert" onClose={() => setVersionsError(null)}>
                Could not load the version list: {versionsError}
                <div className="row wrap failure-actions">
                  <button className="btn small-btn" onClick={loadVersions}>
                    Retry
                  </button>
                </div>
              </Notice>
            )}
            {failure && (
              <Notice kind="error" role="alert" onClose={dismissFailure}>
                <strong className="failure-title">{failure.title}</strong>
                {failure.detail && <p className="failure-text">{failure.detail}</p>}
                <div className="row wrap failure-actions">
                  <button className="btn small-btn" onClick={() => void play()}>
                    Retry
                  </button>
                  <button className="btn small-btn" onClick={() => setDiagnosis('crash')}>
                    Diagnose
                  </button>
                  {shown !== 'console' && (
                    <button className="btn small-btn" onClick={() => setTab('console')}>
                      Console
                    </button>
                  )}
                </div>
              </Notice>
            )}
            {bedrock ? (
              <>
                {shown === 'home' && <BedrockHomePage ctx={ctx} />}
                {shown === 'worlds' && <BedrockWorldsPage ctx={ctx} />}
                {shown === 'multiplayer' && <BedrockMultiplayerPage ctx={ctx} host={bedrockHost} />}
                {shown === 'settings' && <SettingsPage ctx={ctx} />}
              </>
            ) : (
              <>
                {shown === 'home' && <HomePage ctx={ctx} />}
                {shown === 'profiles' && <ProfilesPage ctx={ctx} />}
                {shown === 'multiplayer' && <MultiplayerPage ctx={ctx} server={server} />}
                {shown === 'mods' && <ModsPage ctx={ctx} />}
                {shown === 'settings' && <SettingsPage ctx={ctx} />}
                {shown === 'console' && <ConsolePage logs={logs} onClear={() => setLogs([])} />}
              </>
            )}
          </main>
          <div className="bottom-bar" ref={setBottomSlot} />
        </div>

        {diagnosis && (
          <DiagnosisModal
            load={diagnosis === 'crash' ? api.analyzeLastCrash : api.checkProfile}
            onClose={() => setDiagnosis(null)}
            onRetry={
              launch.state === 'idle'
                ? () => {
                    setDiagnosis(null);
                    void play();
                  }
                : undefined
            }
            onSearchMod={(query) => {
              setDiagnosis(null);
              setPendingModSearch(query);
              setTab('mods');
            }}
          />
        )}
      </div>
    </FrameSlots.Provider>
  );
}
