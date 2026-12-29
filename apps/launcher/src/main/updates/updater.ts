import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import type { UpdateStatus } from '@sleepynes/shared';
import { downloadFile, hashFile, USER_AGENT } from '../net/http';
import { networkProblem } from '../net/errors';
import { checkUrl, compareVersions, feedIsLoopback, MAX_FEED_BYTES, verifyManifest, type UpdateManifest } from './manifest';

export interface UpdaterOptions {
  currentVersion: string;
  feedUrl: string;
  publicKey: string;
  downloadHosts: string[];
  /** Where verified installers are kept until they're installed (userData/updates). */
  downloadDir: string;
  /** Installed builds can install updates; the portable .exe and development builds only report them. */
  canInstall: boolean;
  portable: boolean;
  /** /currentuser or /allusers, matching how this copy was installed. */
  installModeFlag: () => Promise<string>;
  onStatus: (status: UpdateStatus) => void;
}

// The installer is ~120 MB; an hour lets it finish on a connection of about 0.3 Mbit/s.
const INSTALLER_TIMEOUT_MS = 60 * 60_000;
const INSTALLER_NAME = /^SleepynesLauncher-Setup-(.+)\.exe$/;

/** Why a check or download failed, in words for the player. */
function reason(err: unknown): string {
  const { message } = err as Error;
  const network = networkProblem(err);
  if (network === 'timeout') return 'The update server took too long to answer. Check your internet connection and try again.';
  if (network === 'unreachable') return "The update server can't be reached. Check your internet connection and try again.";
  if (/^(Checksum|Size) mismatch|^Download exceeded/.test(message)) return 'The download was damaged, so it was deleted. Try again later.';
  return message;
}

/**
 * Checks the signed feed, downloads and verifies newer installers, and hands them to the NSIS installer.
 * Nothing is installed without the player pressing "Restart to update".
 */
export class Updater {
  private status: UpdateStatus;
  private manifest: UpdateManifest | null = null;
  private readyFile: string | null = null;
  private busy: Promise<void> | null = null;

  constructor(private readonly opts: UpdaterOptions) {
    this.status = {
      state: opts.feedUrl ? 'idle' : 'disabled',
      current: opts.currentVersion,
      latest: null,
      portable: opts.portable,
      hasDownloadPage: false,
      lastChecked: null,
      error: null,
    };
  }

  get(): UpdateStatus {
    return this.status;
  }

  private set(patch: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...patch };
    this.opts.onStatus(this.status);
  }

  private get local(): boolean {
    return feedIsLoopback(this.opts.feedUrl);
  }

  private get allowedHosts(): string[] {
    const feedHost = new URL(this.opts.feedUrl).hostname.toLowerCase();
    return [...new Set([feedHost, ...this.opts.downloadHosts])];
  }

  /** Fetches a small text file from the feed's location, bounded in size. */
  private async fetchSmall(url: string): Promise<Buffer> {
    checkUrl(url, { allowedHosts: this.allowedHosts, allowLoopbackHttp: this.local });
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) throw new Error('No update has been published yet');
    if (!res.ok) throw new Error(`The update server answered HTTP ${res.status}`);
    const declared = Number(res.headers.get('content-length'));
    if (declared > MAX_FEED_BYTES) throw new Error('The update information is too large');
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_FEED_BYTES) throw new Error('The update information is too large');
    return bytes;
  }

  /** Looks for a newer signed release; downloads it right away when `download` is true and this build can install. */
  check(download: boolean): Promise<void> {
    if (this.status.state === 'disabled') return Promise.resolve();
    this.busy ??= this.run(download).finally(() => (this.busy = null));
    return this.busy;
  }

  private async run(download: boolean) {
    if (this.status.state === 'ready') return;
    this.set({ state: 'checking', error: null });
    try {
      const [bytes, sig] = await Promise.all([this.fetchSmall(this.opts.feedUrl), this.fetchSmall(`${this.opts.feedUrl}.sig`)]);
      const manifest = verifyManifest(bytes, sig.toString('utf8'), this.opts.publicKey, { allowedHosts: this.allowedHosts, allowLoopbackHttp: this.local });
      const lastChecked = Date.now();
      // Only strictly newer versions: an old (validly signed) feed can't be replayed to downgrade players.
      if (compareVersions(manifest.version, this.opts.currentVersion) <= 0) {
        this.manifest = null;
        this.set({ state: 'up-to-date', latest: null, hasDownloadPage: false, lastChecked });
        return;
      }
      this.manifest = manifest;
      const { version, notes, releasedAt, installer } = manifest;
      this.set({ state: 'available', latest: { version, notes, releasedAt, size: installer.size }, hasDownloadPage: !!manifest.downloadPage, lastChecked });
      if (download && this.opts.canInstall) await this.fetchInstaller();
    } catch (err) {
      this.set({ state: 'error', error: reason(err), lastChecked: Date.now() });
    }
  }

  download(): Promise<void> {
    if (this.status.state !== 'available' || !this.opts.canInstall) return Promise.resolve();
    this.busy ??= this.fetchInstaller()
      .catch((err) => this.set({ state: 'error', error: reason(err) }))
      .finally(() => (this.busy = null));
    return this.busy;
  }

  private installerPath(manifest: UpdateManifest): string {
    return path.join(this.opts.downloadDir, `SleepynesLauncher-Setup-${manifest.version}.exe`);
  }

  private async fetchInstaller() {
    const manifest = this.manifest;
    if (!manifest) return;
    this.set({ state: 'downloading', error: null });
    const dest = this.installerPath(manifest);
    // Kept from an earlier start: use it only if it's still exactly the signed installer.
    if ((await hashFile(dest, 'sha512').catch(() => null)) !== manifest.installer.sha512) await fsp.rm(dest, { force: true });
    // downloadFile verifies the exact size and SHA-512 from the signed feed before the file gets its final name.
    await downloadFile({ url: manifest.installer.url, dest, size: manifest.installer.size, sha512: manifest.installer.sha512, allowLoopbackHttp: this.local, timeoutMs: INSTALLER_TIMEOUT_MS });
    this.readyFile = dest;
    this.set({ state: 'ready' });
  }

  /** Removes installed updates and partial downloads; an update still waiting to be installed isn't downloaded twice. */
  async cleanup() {
    const entries = await fsp.readdir(this.opts.downloadDir).catch(() => []);
    const waiting = (f: string) => {
      try {
        return compareVersions(f.match(INSTALLER_NAME)?.[1] ?? '', this.opts.currentVersion) > 0;
      } catch {
        return false; // not one of our installers
      }
    };
    await Promise.all(entries.filter((f) => !waiting(f)).map((f) => fsp.rm(path.join(this.opts.downloadDir, f), { force: true }).catch(() => {})));
  }

  /**
   * Re-checks the downloaded installer, starts it silently as an update and returns; the caller quits the app so
   * the installer can replace it. The installer reopens the launcher when it's done (--force-run).
   */
  async install(): Promise<void> {
    if (!this.opts.canInstall) throw new Error(this.opts.portable ? 'The portable version updates by downloading the new .exe' : 'Updates install only in the installed app');
    if (this.status.state !== 'ready' || !this.readyFile || !this.manifest) throw new Error('No update is ready to install yet');
    // The file sat on disk since it was verified; check it again right before running it.
    if ((await hashFile(this.readyFile, 'sha512').catch(() => null)) !== this.manifest.installer.sha512) {
      await fsp.rm(this.readyFile, { force: true });
      this.readyFile = null;
      this.set({ state: 'available', error: 'The downloaded update changed on disk, so it was deleted. Download it again.' });
      throw new Error('The downloaded update changed on disk, so it was deleted');
    }
    // Same install mode as now, so the update replaces this copy (all-users installs show a Windows admin prompt).
    const args = ['--updated', '/S', '--force-run', await this.opts.installModeFlag()];
    try {
      const child = spawn(this.readyFile, args, { detached: true, stdio: 'ignore' });
      // Only quit once Windows has really started it (antivirus or a policy can refuse).
      await once(child, 'spawn');
      child.unref();
    } catch (err) {
      console.error('[updates] installer did not start', err);
      throw new Error("The update couldn't be started. Your antivirus or Windows may have blocked it; try again, or download the new version by hand.");
    }
  }

  downloadPage(): string | null {
    return this.manifest?.downloadPage ?? null;
  }
}
