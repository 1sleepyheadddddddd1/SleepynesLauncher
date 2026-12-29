import type { InstallProfile } from '@sleepynes/shared';

const MAX_NAME = 32;

/**
 * Whether switching a profile's Minecraft version can damage its worlds: they were played, and the new version is
 * older. `versions` is Mojang's list, newest first. A version that isn't in it (a snapshot) counts as newer.
 */
export function risksWorlds(profile: Pick<InstallProfile, 'gameVersion' | 'lastPlayed'>, to: string, versions: { id: string }[]): boolean {
  if (!profile.gameVersion || profile.lastPlayed === null || profile.gameVersion === to) return false;
  const age = (id: string) => versions.findIndex((v) => v.id === id);
  return age(to) > age(profile.gameVersion);
}

/** "Survival" -> "Survival 1.16.5", shortened to what a profile name may be. */
export function newProfileName(name: string, version: string): string {
  return `${name.slice(0, MAX_NAME - version.length - 1).trimEnd()} ${version}`;
}
