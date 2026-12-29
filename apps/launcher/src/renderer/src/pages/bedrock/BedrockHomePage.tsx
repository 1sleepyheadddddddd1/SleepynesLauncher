import { useCallback, useEffect, useState } from 'react';
import type { BedrockStatus } from '@sleepynes/shared';
import type { AppContext } from '../../App';
import { api, cleanError } from '../../api';
import { BottomBar } from '../../components/FrameSlots';
import PlayButton from '../../components/PlayButton';
import { BedrockServerCard } from './BedrockMultiplayerPage';

export function useBedrockStatus(): [BedrockStatus | null, () => void] {
  const [status, setStatus] = useState<BedrockStatus | null>(null);
  const refresh = useCallback(() => {
    api.bedrockStatus().then(setStatus, () => setStatus({ installed: null, dataFound: false, running: false }));
  }, []);
  useEffect(() => {
    refresh();
    // The game is started and closed outside the launcher, so poll gently while this page is open.
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  return [status, refresh];
}

export default function BedrockHomePage({ ctx }: { ctx: AppContext }) {
  const { settings, goTo, onError } = ctx;
  const [status, refresh] = useBedrockStatus();
  const [opening, setOpening] = useState(false);

  async function play() {
    setOpening(true);
    try {
      await api.playBedrock();
      // Give Windows a moment to start the game before the next status check.
      setTimeout(refresh, 3000);
    } catch (e) {
      onError(cleanError(e));
    } finally {
      setTimeout(() => setOpening(false), 3000);
    }
  }

  const installed = status?.installed;
  let label = 'Play';
  if (!status) label = 'Checking';
  else if (!installed) label = 'Get Minecraft';
  else if (status.running) label = 'Playing';
  else if (opening) label = 'Opening';

  return (
    <div className="home-panel">
      <h1 className="visually-hidden">Minecraft for Windows</h1>

      <section>
        <h2>Servers</h2>
        {settings.bedrockServers.length === 0 ? (
          <div className="home-empty">
            <p>No servers yet</p>
            <button className="btn" onClick={() => goTo('multiplayer')}>
              Add a server
            </button>
          </div>
        ) : (
          <div className="home-list">
            {settings.bedrockServers.slice(0, 3).map((s) => (
              <BedrockServerCard key={s.address} server={s} compact onJoin={(a) => api.joinBedrock(a).catch((e) => onError(cleanError(e)))} joinDisabled={!installed} />
            ))}
          </div>
        )}
      </section>

      <section className="home-about">
        <h2>How Bedrock works here</h2>
        <p>
          Bedrock is a Microsoft Store app, so Microsoft installs and updates it, and you sign in with your Xbox account inside the game. The launcher opens it, manages its worlds and packs, and can
          host the official Bedrock server for your friends.
        </p>
        <p>Java mods, versions and the performance pack don't apply to Bedrock. Bedrock add-ons (.mcpack, .mcaddon) are its equivalent; import them in Worlds & packs.</p>
        {status && !status.dataFound && <p>Bedrock's data folder wasn't found yet. Start the game once and it will be created.</p>}
      </section>

      <BottomBar>
        <div className="home-bar bedrock">
          <div className="installed-version">
            {installed && (
              <>
                <span>{installed.preview ? 'Minecraft Preview' : 'Minecraft for Windows'}</span>
                <span className="cut">{installed.version}</span>
              </>
            )}
          </div>

          <div className="home-mods">
            {status?.running && (
              <span className="bar-label" role="status">
                Minecraft is running
              </span>
            )}
            {status && !installed && (
              <p className="not-installed" role="status">
                Minecraft for Windows isn't installed on this PC. It's sold on the Microsoft Store (also included with Game Pass).
              </p>
            )}
            <div className="row wrap">
              <button className="btn small-btn" onClick={() => api.openBedrockFolder('root').catch((e) => onError(cleanError(e)))}>
                Open Bedrock folder
              </button>
              {installed && (
                <button className="btn small-btn" onClick={() => void api.openBedrockStore()}>
                  Store page
                </button>
              )}
            </div>
          </div>

          <PlayButton label={label} busy={!status || opening || status.running} disabled={!status || opening || status.running} onClick={() => (installed ? void play() : void api.openBedrockStore())} />
        </div>
      </BottomBar>
    </div>
  );
}
