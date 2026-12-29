import { useState } from 'react';
import type { AppContext } from '../App';
import { api } from '../api';
import Dialog from './Dialog';
import { isLoaderAvailable, loaderAvailability } from './LoaderPicker';
import { newProfileName, risksWorlds } from '../version-change';

/**
 * Switches the selected profile's Minecraft version. Going back to an older one asks first when the profile was
 * played, because Minecraft can't convert worlds back. Render `dialog` somewhere on the page.
 */
export function useVersionChange({ settings, profile, versions, updateProfile, applySettings }: AppContext) {
  const [asking, setAsking] = useState<string | null>(null);

  // Keeps the profile's loader when that loader exists for the new version, otherwise falls back to vanilla.
  const loaderFor = async (id: string) =>
    profile.loader === 'vanilla' || isLoaderAvailable(await loaderAvailability(id).catch(() => null), profile.loader) ? profile.loader : 'vanilla';

  async function switchTo(gameVersion: string) {
    setAsking(null);
    await updateProfile({ gameVersion, loader: await loaderFor(gameVersion) }, profile.id);
  }
  async function createFor(gameVersion: string) {
    setAsking(null);
    const loader = await loaderFor(gameVersion);
    await applySettings(() => api.createProfile({ name: newProfileName(profile.name, gameVersion), gameVersion, loader }));
  }

  return {
    changeVersion: (id: string) => (risksWorlds(profile, id, versions?.versions ?? []) ? setAsking(id) : void switchTo(id)),
    dialog: asking && (
      <Dialog
        label="Switch to an older version"
        title={`Switch to ${asking}?`}
        subtitle={<span className="cut">{profile.name}</span>}
        onClose={() => setAsking(null)}
        actions={
          <>
            <button className="btn" onClick={() => setAsking(null)}>
              Cancel
            </button>
            <button className="btn" onClick={() => void switchTo(asking)}>
              Switch anyway
            </button>
            <button className="btn primary" disabled={settings.profiles.length >= 50} onClick={() => void createFor(asking)}>
              Create new profile
            </button>
          </>
        }
      >
        <p>
          You've played this profile on {profile.gameVersion}. Opening those worlds in {asking} can break them or delete blocks and items, and Minecraft can't undo that.
        </p>
        <p>A new profile for {asking} gets its own folder, so your worlds stay as they are.</p>
      </Dialog>
    ),
  };
}
