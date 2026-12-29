import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { checkUrl, compareVersions, feedIsLoopback, verifyManifest } from '../../src/main/updates/manifest';
import { APP_ID, UPDATE_DOWNLOAD_HOSTS, UPDATE_PUBLIC_KEY } from '../../src/main/config';
import { installerGuid, installModeFlag } from '../../src/main/updates/install-mode';
import { Updater, type UpdaterOptions } from '../../src/main/updates/updater';
import { downloadFile } from '../../src/main/net/http';

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const PUB = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const HOSTS = { allowedHosts: ['github.com', ...UPDATE_DOWNLOAD_HOSTS], allowLoopbackHttp: false };

const manifest = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  version: '1.2.0',
  releasedAt: '2026-11-01T00:00:00.000Z',
  notes: 'Fixes',
  installer: { url: 'https://github.com/owner/repo/releases/download/v1.2.0/SleepynesLauncher-Setup-1.2.0.exe', size: 122_000_000, sha512: 'a'.repeat(128) },
  downloadPage: 'https://github.com/owner/repo/releases/latest',
  ...over,
});
const signed = (obj: unknown, key = privateKey) => {
  const bytes = Buffer.from(JSON.stringify(obj));
  return { bytes, sig: crypto.sign(null, bytes, key).toString('base64') };
};

describe('update feed verification', () => {
  it('accepts a correctly signed feed', () => {
    const { bytes, sig } = signed(manifest());
    expect(verifyManifest(bytes, sig, PUB, HOSTS).version).toBe('1.2.0');
  });

  it('rejects a feed signed by another key, a tampered feed, or a malformed signature', () => {
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    const forged = signed(manifest(), other);
    expect(() => verifyManifest(forged.bytes, forged.sig, PUB, HOSTS)).toThrow(/signature doesn't match/);

    const { bytes, sig } = signed(manifest());
    const tampered = Buffer.from(bytes.toString().replace('releases/download', 'releases/downloax'));
    expect(() => verifyManifest(tampered, sig, PUB, HOSTS)).toThrow(/signature doesn't match/);
    expect(() => verifyManifest(bytes, 'bm90IGEgc2lnbmF0dXJl', PUB, HOSTS)).toThrow(/malformed/);
  });

  it('rejects signed feeds pointing at http, foreign hosts, or with a bad shape', () => {
    for (const bad of [
      manifest({ installer: { ...manifest().installer, url: 'http://github.com/x/SleepynesLauncher-Setup-1.2.0.exe' } }),
      manifest({ installer: { ...manifest().installer, url: 'https://evil.example/SleepynesLauncher-Setup-1.2.0.exe' } }),
      manifest({ installer: { ...manifest().installer, url: 'https://github.com.evil.example/x.exe' } }),
      manifest({ installer: { ...manifest().installer, url: 'http://127.0.0.1:8080/x.exe' } }),
      manifest({ downloadPage: 'javascript:alert(1)' }),
    ]) {
      const { bytes, sig } = signed(bad);
      expect(() => verifyManifest(bytes, sig, PUB, HOSTS)).toThrow(/HTTPS|Refusing|invalid/);
    }
    for (const bad of [manifest({ version: '1.2' }), manifest({ installer: { ...manifest().installer, sha512: 'xyz' } }), manifest({ extra: true }), manifest({ installer: { ...manifest().installer, size: 10 } })]) {
      const { bytes, sig } = signed(bad);
      expect(() => verifyManifest(bytes, sig, PUB, HOSTS)).toThrow(/unexpected format/);
    }
  });

  it('allows plain http only on this PC and only for a local test feed', () => {
    const local = manifest({ installer: { ...manifest().installer, url: 'http://127.0.0.1:8080/SleepynesLauncher-Setup-1.2.0.exe' } });
    const { bytes, sig } = signed(local);
    expect(verifyManifest(bytes, sig, PUB, { ...HOSTS, allowLoopbackHttp: true }).installer.url).toContain('127.0.0.1');
    expect(() => checkUrl('http://192.168.1.5/x.exe', { ...HOSTS, allowLoopbackHttp: true })).toThrow(/HTTPS/);
    expect(feedIsLoopback('http://127.0.0.1:9000/update.json')).toBe(true);
    expect(feedIsLoopback('https://github.com/o/r/releases/latest/download/update.json')).toBe(false);
  });

  it('orders versions so old feeds can never downgrade', () => {
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1);
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.0', '1.2.0-beta.2')).toBe(1);
    expect(compareVersions('1.2.0-beta.10', '1.2.0-beta.2')).toBe(1);
    expect(compareVersions('1.2.0-alpha', '1.2.0-beta')).toBe(-1);
    expect(compareVersions('1.2.0-beta', '1.2.0-beta.1')).toBe(-1);
    expect(() => compareVersions('1.2', '1.2.0')).toThrow();
  });

  it('ships a valid Ed25519 public key', () => {
    const key = crypto.createPublicKey({ key: Buffer.from(UPDATE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' });
    expect(key.asymmetricKeyType).toBe('ed25519');
  });
});

describe('install mode', () => {
  it('derives the same registry GUID as electron-builder, from the same app id as the build', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    expect(APP_ID).toBe(pkg.build.appId);
    // The key the real installer wrote for dev.sleepynes.launcher.
    expect(installerGuid(APP_ID)).toBe('1791f199-0a31-5d3a-b258-5d1a1d6820dc');
  });

  it('uses a flag that a silent installer really reads', async () => {
    // Silent installs only look at the options parsed in initMultiUser; anything else is ignored without an error.
    const nsis = fs.readFileSync(path.resolve(__dirname, '../../../../node_modules/app-builder-lib/templates/nsis/assistedInstaller.nsh'), 'utf8');
    const read = [...nsis.matchAll(/\$\{GetOptions\} \$R0 "([^"]+)"/g)].map((m) => m[1]);
    expect(read).toContain('/allusers');
    expect(read).toContain(await installModeFlag('dev.sleepynes.not-installed', process.execPath));
  });
});

describe('updater against a local feed', () => {
  const cleanups: (() => unknown)[] = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) await fn();
  });

  const INSTALLER = crypto.randomBytes(1024 * 1024 + 7);
  const OLD = '1.1.3';

  async function setup(over: Partial<UpdaterOptions> = {}, { version = '1.2.0', serve = INSTALLER }: { version?: string; serve?: Buffer } = {}) {
    const downloadDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-updater-'));
    const hits = { installer: 0 };
    const server = http.createServer((req, res) => {
      const port = (server.address() as { port: number }).port;
      const feed = signed(
        manifest({ version, installer: { url: `http://127.0.0.1:${port}/setup.exe`, size: INSTALLER.length, sha512: crypto.createHash('sha512').update(INSTALLER).digest('hex') } }),
      );
      if (req.url === '/update.json') res.end(feed.bytes);
      else if (req.url === '/update.json.sig') res.end(feed.sig);
      else {
        hits.installer++;
        res.end(serve);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const stop = () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
    cleanups.push(stop);
    const options: UpdaterOptions = {
      currentVersion: OLD,
      feedUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/update.json`,
      publicKey: PUB,
      downloadHosts: UPDATE_DOWNLOAD_HOSTS,
      downloadDir,
      canInstall: true,
      portable: false,
      installModeFlag: async () => '/currentuser',
      onStatus: () => {},
      ...over,
    };
    return { updater: new Updater(options), options, downloadDir, hits, stop };
  }

  it('downloads and verifies a newer version', async () => {
    const { updater, downloadDir } = await setup();
    await updater.check(true);
    expect(updater.get()).toMatchObject({ state: 'ready', latest: { version: '1.2.0' }, error: null });
    expect(await fsp.readdir(downloadDir)).toEqual(['SleepynesLauncher-Setup-1.2.0.exe']);
  });

  it('refuses an installer with a wrong checksum in words a player understands, and keeps nothing', async () => {
    const wrong = Buffer.from(INSTALLER);
    wrong[500]! ^= 1;
    const { updater, downloadDir } = await setup({}, { serve: wrong });
    await updater.check(true);
    expect(updater.get().state).toBe('error');
    expect(updater.get().error).toMatch(/download.*damaged/i);
    expect(await fsp.readdir(downloadDir)).toEqual([]);
    await expect(updater.install()).rejects.toThrow(/No update is ready/);
  }, 20_000);

  it('says the update server is unreachable instead of "fetch failed"', async () => {
    const { updater, stop } = await setup();
    await stop();
    await updater.check(true);
    expect(updater.get().state).toBe('error');
    expect(updater.get().error).toMatch(/can't be reached/i);
  });

  it('a portable build reports the update without downloading it', async () => {
    const { updater, hits } = await setup({ canInstall: false, portable: true });
    await updater.check(true);
    await updater.download();
    expect(updater.get()).toMatchObject({ state: 'available', portable: true, hasDownloadPage: true });
    expect(hits.installer).toBe(0);
    await expect(updater.install()).rejects.toThrow(/portable version/);
  });

  it('keeps a downloaded update across restarts instead of downloading it again', async () => {
    const { updater, options, hits } = await setup();
    await updater.check(true);
    const restarted = new Updater(options);
    await restarted.cleanup();
    await restarted.check(true);
    expect(restarted.get().state).toBe('ready');
    expect(hits.installer).toBe(1);
  });

  it('downloads again when the kept installer was altered', async () => {
    const { updater, options, downloadDir, hits } = await setup();
    await updater.check(true);
    const file = path.join(downloadDir, 'SleepynesLauncher-Setup-1.2.0.exe');
    fs.writeFileSync(file, crypto.randomBytes(INSTALLER.length)); // same size, different content
    const restarted = new Updater(options);
    await restarted.cleanup();
    await restarted.check(true);
    expect(restarted.get().state).toBe('ready');
    expect(hits.installer).toBe(2);
    expect(fs.readFileSync(file).equals(INSTALLER)).toBe(true);
  });

  it('removes installers that are no longer newer, and partial downloads', async () => {
    const { options, downloadDir } = await setup();
    for (const f of ['SleepynesLauncher-Setup-1.1.2.exe', `SleepynesLauncher-Setup-${OLD}.exe`, 'SleepynesLauncher-Setup-1.2.0.exe.abcd1234.part', 'other.txt']) fs.writeFileSync(path.join(downloadDir, f), 'x');
    await new Updater(options).cleanup();
    expect(await fsp.readdir(downloadDir)).toEqual([]);
  });

  it('reports an installer that Windows will not start instead of crashing', async () => {
    const { updater, downloadDir } = await setup({
      // The last step before starting it: the file disappears, as when antivirus quarantines it.
      installModeFlag: async () => {
        await fsp.rm(path.join(downloadDir, 'SleepynesLauncher-Setup-1.2.0.exe'));
        return '/currentuser';
      },
    });
    await updater.check(true);
    await expect(updater.install()).rejects.toThrow(/couldn't be started/);
  });

  it('offers the download again when the installer vanished before installing', async () => {
    const { updater, downloadDir } = await setup();
    await updater.check(true);
    await fsp.rm(path.join(downloadDir, 'SleepynesLauncher-Setup-1.2.0.exe'));
    await expect(updater.install()).rejects.toThrow(/changed on disk/);
    expect(updater.get().state).toBe('available');
  });

  it('gives each download its own time limit', async () => {
    const server = http.createServer((_req, res) => void res.writeHead(200).write('x')); // starts, then stalls
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-timeout-'));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/x`;
    await expect(downloadFile({ url, dest: path.join(dir, 'x'), allowLoopbackHttp: true, timeoutMs: 200 }, undefined, 1)).rejects.toThrow(/timeout/i);
  }, 3000);
});

describe('release script', () => {
  it('produces a feed the launcher accepts', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-release-'));
    const keyFile = path.join(dir, 'key.pem');
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const { version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, `SleepynesLauncher-Setup-${version}.exe`), crypto.randomBytes(2 * 1024 * 1024));
    const script = path.resolve(__dirname, '../../scripts/release.mjs');
    const printed = execFileSync(process.execPath, [script, 'sign', '--repo', 'owner/repo', '--notes', 'Test notes'], { encoding: 'utf8', env: { ...process.env, SLEEPYNES_RELEASE_DIR: dir, SLEEPYNES_UPDATE_KEY: keyFile, SLEEPYNES_UPDATE_PUBLIC_KEY: PUB } });
    // The signed address contains the tag, so a release under any other tag can't be downloaded.
    expect(printed).toContain(`tag v${version}`);
    const feed = verifyManifest(fs.readFileSync(path.join(dir, 'update.json')), fs.readFileSync(path.join(dir, 'update.json.sig'), 'utf8'), PUB, HOSTS);
    expect(feed).toMatchObject({ version, notes: 'Test notes', downloadPage: 'https://github.com/owner/repo/releases/latest' });
    expect(feed.installer.url).toBe(`https://github.com/owner/repo/releases/download/v${version}/SleepynesLauncher-Setup-${version}.exe`);
    expect(feed.installer.sha512).toBe(crypto.createHash('sha512').update(fs.readFileSync(path.join(dir, `SleepynesLauncher-Setup-${version}.exe`))).digest('hex'));
  });

  it("refuses to sign with a key the launcher doesn't trust", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-release-'));
    const keyFile = path.join(dir, 'key.pem');
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const { version } = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, `SleepynesLauncher-Setup-${version}.exe`), crypto.randomBytes(2 * 1024 * 1024));
    const script = path.resolve(__dirname, '../../scripts/release.mjs');
    const env = { ...process.env, SLEEPYNES_RELEASE_DIR: dir, SLEEPYNES_UPDATE_KEY: keyFile };
    // No override: the key is compared with UPDATE_PUBLIC_KEY in src/main/config.ts.
    expect(() => execFileSync(process.execPath, [script, 'sign', '--repo', 'owner/repo'], { env, stdio: 'pipe' })).toThrow(/doesn't match UPDATE_PUBLIC_KEY/);
    expect(fs.existsSync(path.join(dir, 'update.json'))).toBe(false);
  });
});
