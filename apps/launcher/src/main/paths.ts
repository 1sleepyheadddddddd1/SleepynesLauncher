import path from 'node:path';
import { app } from 'electron';
import { safeJoin } from './security/safe-path';

// Shared game data lives under %APPDATA%/SleepynesLauncher/minecraft; each version+loader combo gets its own instance dir.
const root = () => path.join(app.getPath('userData'), 'minecraft');

export const paths = {
  root,
  versions: () => path.join(root(), 'versions'),
  libraries: () => path.join(root(), 'libraries'),
  assets: () => path.join(root(), 'assets'),
  runtime: () => path.join(root(), 'runtime'),
  cache: () => path.join(app.getPath('userData'), 'cache'),
  /** A profile's game directory: its validated custom folder, or instances/<folder>. */
  profileDir: (profile: { folder: string; gameDir: string | null }) => profile.gameDir ?? safeJoin(root(), 'instances', profile.folder),
  serverDir: (gameVersion: string) => safeJoin(root(), 'servers', gameVersion),
};
