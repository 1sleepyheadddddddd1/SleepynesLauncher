import { useEffect, useState } from 'react';
import type { Loader, LoaderAvailability } from '@sleepynes/shared';
import { api } from '../api';
import { LOADER_LABEL } from '../loaders';


const LOADERS: Loader[] = ['vanilla', 'fabric', 'forge', 'neoforge'];

const cache = new Map<string, Promise<LoaderAvailability>>();
/** Which loaders exist for a Minecraft version (cached per session; failures aren't cached). */
export function loaderAvailability(gameVersion: string): Promise<LoaderAvailability> {
  let pending = cache.get(gameVersion);
  if (!pending) {
    pending = api.loaderAvailability(gameVersion);
    pending.catch(() => cache.delete(gameVersion));
    cache.set(gameVersion, pending);
  }
  return pending;
}

export function isLoaderAvailable(a: LoaderAvailability | null, loader: Loader): boolean {
  if (loader === 'vanilla') return true;
  if (!a) return false;
  return loader === 'fabric' ? a.fabric : Boolean(a[loader]);
}

export function useLoaderAvailability(gameVersion: string | null) {
  const [availability, setAvailability] = useState<LoaderAvailability | null>(null);
  useEffect(() => {
    setAvailability(null);
    if (!gameVersion) return;
    let alive = true;
    loaderAvailability(gameVersion).then(
      (a) => alive && setAvailability(a),
      () => alive && setAvailability({ fabric: false, forge: null, neoforge: null }),
    );
    return () => {
      alive = false;
    };
  }, [gameVersion]);
  return availability;
}

/** Segmented loader choice; loaders without a build for the selected version are disabled with the reason. */
export default function LoaderPicker({ gameVersion, value, onChange }: { gameVersion: string | null; value: Loader; onChange: (loader: Loader) => void }) {
  const availability = useLoaderAvailability(gameVersion);
  return (
    <div className="loader-picker">
      <div className="segmented" role="radiogroup" aria-label="Mod loader">
        {LOADERS.map((l) => {
          const ok = isLoaderAvailable(availability, l);
          const build = l === 'forge' || l === 'neoforge' ? availability?.[l] : null;
          return (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={value === l}
              className={value === l ? 'on' : ''}
              disabled={!ok}
              title={!availability && l !== 'vanilla' ? 'Checking…' : ok ? (build ? `${LOADER_LABEL[l]} ${build}` : LOADER_LABEL[l]) : `${LOADER_LABEL[l]} isn't available for Minecraft ${gameVersion}`}
              onClick={() => onChange(l)}
            >
              {LOADER_LABEL[l]}
            </button>
          );
        })}
      </div>
      {availability && value !== 'vanilla' && !isLoaderAvailable(availability, value) && (
        <p className="muted">{LOADER_LABEL[value]} isn't available for Minecraft {gameVersion}; this profile will need another loader or version.</p>
      )}
    </div>
  );
}
