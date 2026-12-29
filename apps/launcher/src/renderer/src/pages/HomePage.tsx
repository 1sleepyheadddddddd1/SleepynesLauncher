import { useCallback, useEffect, useState } from 'react';
import type { ModsState, NewsItem } from '@sleepynes/shared';
import type { AppContext } from '../App';
import { api } from '../api';
import { AddAccountModal } from '../components/AccountMenu';
import { BottomBar } from '../components/FrameSlots';
import Hotbar from '../components/Hotbar';
import { isLoaderAvailable, loaderAvailability } from '../components/LoaderPicker';
import NewsModal, { formatDate } from '../components/NewsModal';
import Picture from '../components/Picture';
import PlayButton from '../components/PlayButton';
import ServerCard from '../components/ServerCard';
import XpBar from '../components/XpBar';
import { hotbar } from '../home/hotbar';
import { launchView } from '../home/launch-view';

export default function HomePage({ ctx }: { ctx: AppContext }) {
  const { info, settings, profile, versions, mods, accounts, setAccounts, launch, play, updateProfile, applySettings, goTo } = ctx;
  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [newsError, setNewsError] = useState(false);
  const [openNews, setOpenNews] = useState<string | null>(null);
  const [modsState, setModsState] = useState<ModsState | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const loadNews = useCallback(() => {
    setNewsError(false);
    api.listNews().then(setNews, () => setNewsError(true));
  }, []);
  useEffect(loadNews, [loadNews, settings.newsSnapshots]);

  useEffect(() => {
    let current = true;
    setModsState(null);
    api.modsState().then(
      (s) => current && setModsState(s),
      () => {}, // the pack alone still fills the hotbar
    );
    return () => {
      current = false;
    };
  }, [profile.id, profile.gameVersion, profile.loader]);

  const hasAccount = accounts.accounts.some((a) => a.id === accounts.selected);
  const busy = launch.state !== 'idle';
  const view = launchView({ state: launch.state, progress: launch.progress, hasAccount, hasVersion: Boolean(profile.gameVersion) });
  const bar = hotbar(mods, profile, modsState);

  // Changing the version keeps the profile's loader when that loader exists for the new version,
  // otherwise the profile falls back to vanilla (the change is visible in the mod label).
  async function pickVersion(id: string) {
    const available = profile.loader === 'vanilla' || isLoaderAvailable(await loaderAvailability(id).catch(() => null), profile.loader);
    void updateProfile({ gameVersion: id, loader: available ? profile.loader : 'vanilla' });
  }

  function onPlay() {
    if (view.action === 'play') void play();
    else if (view.action === 'sign-in') setSigningIn(true);
    else if (view.action === 'cancel') void api.cancelLaunch();
  }

  return (
    <div className="home-panel">
      <h1 className="visually-hidden">Home</h1>

      <section>
        <h2>Servers</h2>
        {settings.servers.length === 0 ? (
          <div className="home-empty">
            <p>No servers yet</p>
            <button className="btn" onClick={() => goTo('multiplayer')}>
              Add a server
            </button>
          </div>
        ) : (
          <div className="home-list">
            {settings.servers.slice(0, 3).map((s) => (
              <ServerCard key={s.address} server={s} compact onJoin={busy ? undefined : (a) => void play(a)} joinDisabled={!hasAccount} />
            ))}
          </div>
        )}
      </section>

      <section>
        <h2>News</h2>
        {newsError ? (
          <div className="home-empty">
            <p>The news couldn't be loaded. Check your connection.</p>
            <button className="btn" onClick={loadNews}>
              Retry
            </button>
          </div>
        ) : !news ? (
          <p className="muted">Loading…</p>
        ) : (
          <div className="home-list">
            {news.slice(0, 3).map((item) => (
              <button key={item.id} className="news-card" onClick={() => setOpenNews(item.id)}>
                <span className="slot">
                  <Picture src={item.image} name={item.title} />
                </span>
                <span className="news-text">
                  <strong>{item.title}</strong>
                  <span className="muted">{[item.type === 'snapshot' && 'Snapshot', formatDate(item.date)].filter(Boolean).join(', ')}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <BottomBar>
        <div className="home-bar">
          <div className="pickers">
            <select className="picker" aria-label="Installation profile" value={profile.id} disabled={busy} onChange={(e) => void applySettings(() => api.selectProfile(e.target.value))}>
              {settings.profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select className="picker" aria-label="Minecraft version" value={profile.gameVersion ?? ''} disabled={busy || !versions} onChange={(e) => void pickVersion(e.target.value)}>
              {!versions && <option value={profile.gameVersion ?? ''}>{profile.gameVersion ?? 'Loading…'}</option>}
              {versions?.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id === versions.latest ? `${v.id} (latest)` : v.id}
                </option>
              ))}
            </select>
          </div>

          <div className="home-mods">
            {/* Reads each step out; the percentage would be too much. */}
            <span className="visually-hidden" role="status">
              {view.step}
            </span>
            {view.above === 'mods' && <span className="bar-label">{bar.label}</span>}
            {view.above === 'progress' && <XpBar label={view.step!} percent={view.percent} />}
            {view.above === 'running' && (
              <div className="bar-label running" role="status">
                <span>Minecraft is running</span>
                <button className="btn small-btn" onClick={() => void api.kill()}>
                  Force close
                </button>
              </div>
            )}
            <Hotbar slots={bar.slots} onOpen={() => goTo('mods')} />
          </div>

          <PlayButton label={view.button} busy={busy} disabled={!view.action} onClick={onPlay} />
        </div>
      </BottomBar>

      {signingIn && <AddAccountModal accounts={accounts} setAccounts={setAccounts} msConfigured={info.msConfigured} onClose={() => setSigningIn(false)} />}
      {openNews && <NewsModal id={openNews} onClose={() => setOpenNews(null)} />}
    </div>
  );
}
