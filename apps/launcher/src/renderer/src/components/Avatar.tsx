import { useEffect, useState } from 'react';
import type { Avatar as AvatarArt, PublicAccount } from '@sleepynes/shared';
import { api } from '../api';

const cache = new Map<string, AvatarArt | null>();

// Player head built in the main process from the account's own Mojang skin (no third-party avatar service).
// Offline accounts, skins that can't be fetched, or "Load player skins" turned off get a lettered tile.
export default function Avatar({ account, size = 28 }: { account: PublicAccount | undefined | null; size?: number }) {
  const [art, setArt] = useState<AvatarArt | null>(() => (account && cache.get(account.id)) ?? null);

  useEffect(() => {
    if (!account || account.type !== 'msa') {
      setArt(null);
      return;
    }
    if (cache.has(account.id)) {
      setArt(cache.get(account.id) ?? null);
      return;
    }
    let alive = true;
    api
      .getAvatar(account.id)
      .then((result) => {
        cache.set(account.id, result);
        if (alive) setArt(result);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [account]);

  const style = { width: size, height: size };
  if (!art) {
    return (
      <span className="avatar avatar-fallback" style={{ ...style, fontSize: Math.max(20, size * 0.6) }}>
        {account?.name?.[0]?.toUpperCase() ?? '?'}
      </span>
    );
  }
  return (
    <span className="avatar" style={style}>
      <img src={art.face} alt="" />
      <img src={art.hat} alt="" />
    </span>
  );
}

/** Forget cached heads, e.g. after the skin cache was cleared or skins were turned off. */
export const clearAvatarCache = () => cache.clear();
