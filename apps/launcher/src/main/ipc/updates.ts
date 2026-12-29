import path from 'node:path';
import fs from 'node:fs';
import { app, type BrowserWindow } from 'electron';
import type { z } from 'zod';
import type { IpcEventChannel, IpcInvoke, IpcInvokeChannel } from '@sleepynes/shared';
import { APP_ID, UPDATE_DOWNLOAD_HOSTS, UPDATE_FEED_URL, UPDATE_PUBLIC_KEY } from '../config';
import { installModeFlag } from '../updates/install-mode';
import * as settings from '../settings/store';
import { Updater } from '../updates/updater';
import { openExternalSafe } from '../window/security';

type Args<C extends IpcInvokeChannel> = z.infer<(typeof IpcInvoke)[C]>;
type Handle = <C extends IpcInvokeChannel>(channel: C, fn: (...args: Args<C>) => unknown) => void;

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export function registerUpdateIpc({ handle, send, busyReason }: { handle: Handle; send: (channel: IpcEventChannel, payload: unknown) => void; getWindow: () => BrowserWindow | null; busyReason: () => string | null }) {
  // electron-builder's portable .exe sets PORTABLE_EXECUTABLE_FILE; it can't be replaced in place.
  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  // Development builds only check when a test feed is set explicitly, so tests never reach the network.
  const feedUrl = app.isPackaged || process.env.SLEEPYNES_UPDATE_FEED ? UPDATE_FEED_URL : '';
  const downloadDir = path.join(app.getPath('userData'), 'updates');
  fs.mkdirSync(downloadDir, { recursive: true });

  const updater = new Updater({
    currentVersion: app.getVersion(),
    feedUrl,
    publicKey: UPDATE_PUBLIC_KEY,
    downloadHosts: UPDATE_DOWNLOAD_HOSTS,
    downloadDir,
    canInstall: app.isPackaged && !portable && process.platform === 'win32',
    portable,
    installModeFlag: () => installModeFlag(APP_ID, process.execPath),
    onStatus: (status) => send('updates:status', status),
  });

  const autoCheck = () => {
    if (settings.get().autoUpdate) void updater.check(true);
  };
  if (feedUrl) {
    void updater.cleanup().then(() => setTimeout(autoCheck, FIRST_CHECK_MS).unref());
    setInterval(autoCheck, CHECK_EVERY_MS).unref();
  }

  handle('updates:status', () => updater.get());
  // A manual check also downloads when automatic downloads are on; otherwise the player presses Download.
  handle('updates:check', async () => {
    await updater.check(settings.get().autoUpdate);
    return updater.get();
  });
  handle('updates:download', async () => {
    await updater.download();
    return updater.get();
  });
  handle('updates:install', async () => {
    const busy = busyReason();
    if (busy) throw new Error(busy);
    await updater.install();
    // Quit so the installer can replace the files; it reopens the launcher when it's done.
    setTimeout(() => app.quit(), 300);
  });
  handle('updates:openPage', () => {
    const page = updater.downloadPage();
    if (!page || !openExternalSafe(page)) throw new Error('No download page is available for this update');
  });

  return updater;
}
