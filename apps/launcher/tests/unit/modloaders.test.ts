import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }));

let installForgeLike: typeof import('../../src/main/game/modloaders').installForgeLike;
let loaderVersions: typeof import('../../src/main/game/modloaders').loaderVersions;
let logs: string[];

/** A loader folder as the official installer and the launcher leave it. */
async function installed(id: string, marker: string | null, inheritsFrom: string) {
  const dir = path.join(env.userData, 'minecraft', 'versions', id);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ id, inheritsFrom, mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher', libraries: [] }));
  if (marker) await fsp.writeFile(path.join(dir, '.installed-by-sleepynes'), `${marker}\n`);
}
const install = (loader: 'forge' | 'neoforge', gameVersion: string) =>
  installForgeLike({ loader, gameVersion, java: 'java.exe', onProgress: () => {}, onLog: (l) => logs.push(l) });

beforeEach(async () => {
  env.userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-forge-'));
  logs = [];
  vi.resetModules(); // the version lists are cached between calls
  ({ installForgeLike, loaderVersions } = await import('../../src/main/game/modloaders'));
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('fetch failed');
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('Forge and NeoForge while offline', () => {
  it('start the newest installed build for that Minecraft version', async () => {
    await installed('1.20.1-forge-47.3.9', 'forge 47.3.9', '1.20.1');
    await installed('1.20.1-forge-47.3.10', 'forge 47.3.10', '1.20.1');
    await installed('1.20.1-forge-47.4.0', null, '1.20.1'); // an installation that never finished
    await installed('1.21.1-forge-52.0.1', 'forge 52.0.1', '1.21.1');
    await installed('neoforge-20.1.99', 'neoforge 20.1.99', '1.20.1');
    expect((await install('forge', '1.20.1')).id).toBe('1.20.1-forge-47.3.10');
    expect(logs.join('\n')).toMatch(/installed .*47\.3\.10/);
  });

  it('skip a damaged installed build', async () => {
    await installed('neoforge-21.1.80', 'neoforge 21.1.80', '1.21.1');
    await installed('neoforge-21.1.90', 'neoforge 21.1.90', '1.21.1');
    await fsp.writeFile(path.join(env.userData, 'minecraft', 'versions', 'neoforge-21.1.90', 'neoforge-21.1.90.json'), '{ broken');
    expect((await install('neoforge', '1.21.1')).id).toBe('neoforge-21.1.80');
  });

  it('say that the list could not be downloaded when nothing is installed, not that the loader is unavailable', async () => {
    const err = (await install('forge', '1.20.1').catch((e: unknown) => e)) as Error;
    expect(err.message).toMatch(/isn't installed yet.*could not be downloaded/);
    expect((err.cause as Error).message).toBe('fetch failed');
  });

  it('stay selectable in the loader picker when a build is installed', async () => {
    await installed('1.20.1-forge-47.3.10', 'forge 47.3.10', '1.20.1');
    expect(await loaderVersions('1.20.1')).toEqual({ forge: '47.3.10', neoforge: null });
  });
});

describe('Forge while online', () => {
  it('is still reported as unavailable for a version it does not support', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ promos: { '1.20.1-latest': '47.3.10' } }));
    await expect(install('forge', '1.21.4')).rejects.toThrow("Forge isn't available for Minecraft 1.21.4");
  });
});
