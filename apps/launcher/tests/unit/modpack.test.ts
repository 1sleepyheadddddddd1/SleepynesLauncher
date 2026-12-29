import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../src/main/net/http';

// Modrinth, as the pack sees it: slug -> its version list, or an Error for a failed request.
const env = vi.hoisted(() => ({ projects: {} as Record<string, unknown>, downloadError: null as Error | null }));
vi.mock('../../src/main/net/http', () => ({
  fetchJson: async (url: string) => {
    const answer = env.projects[new URL(url).pathname.split('/')[3]!];
    if (answer instanceof Error) throw answer;
    return answer ?? [];
  },
  downloadAll: async (tasks: DownloadTask[]) => {
    if (env.downloadError) throw env.downloadError;
    await Promise.all(tasks.map((t) => fsp.writeFile(t.dest, 'jar')));
  },
}));
const { syncMods } = await import('../../src/main/mods/modpack');

const build = (projectId: string, filename: string, requires: string[] = []) => [
  {
    id: 'v',
    project_id: projectId,
    version_type: 'release',
    date_published: '',
    featured: false,
    files: [{ url: `https://cdn.modrinth.com/${filename}`, filename, primary: true, size: 3, hashes: { sha512: 'a'.repeat(128) } }],
    dependencies: requires.map((project_id) => ({ project_id, dependency_type: 'required' })),
  },
];

let modsDir: string;
let logs: string[];
const jars = () => fs.readdirSync(modsDir).filter((f) => f.endsWith('.jar')).sort();
const sync = (options: Partial<Parameters<typeof syncMods>[0]> = {}) =>
  syncMods({ gameVersion: '1.21.1', modsDir, slugs: ['fabric-api', 'sodium'], onProgress: () => {}, onLog: (l) => logs.push(l), ...options });

beforeEach(async () => {
  modsDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-pack-'));
  logs = [];
  env.downloadError = null;
  env.projects = { 'fabric-api': build('P7dR8mSH', 'fabric-api-1.jar'), sodium: build('AANobbMI', 'sodium-1.jar') };
});

describe('pack sync when Modrinth lookups fail', () => {
  it('keeps the jar of a mod whose lookup failed (manifest from an older launcher)', async () => {
    await fsp.writeFile(path.join(modsDir, 'fabric-api-1.jar'), 'jar');
    await fsp.writeFile(path.join(modsDir, '.launcher-managed.json'), JSON.stringify({ slugs: ['fabric-api', 'sodium'], files: ['fabric-api-1.jar'] }));
    env.projects['fabric-api'] = new TypeError('fetch failed');
    await sync();
    expect(jars()).toEqual(['fabric-api-1.jar', 'sodium-1.jar']);
  });

  it('still manages the kept jar, so a later update replaces it', async () => {
    await sync();
    env.projects['fabric-api'] = new TypeError('fetch failed');
    await sync();
    env.projects['fabric-api'] = build('P7dR8mSH', 'fabric-api-2.jar');
    await sync();
    expect(jars()).toEqual(['fabric-api-2.jar', 'sodium-1.jar']);
  });

  it('replaces a mod that did resolve instead of leaving two copies', async () => {
    await sync();
    env.projects['fabric-api'] = new TypeError('fetch failed');
    env.projects.sodium = build('AANobbMI', 'sodium-2.jar');
    await sync();
    expect(jars()).toEqual(['fabric-api-1.jar', 'sodium-2.jar']);
  });

  it('removes the pack copy of a mod the player installed from the browser', async () => {
    await sync();
    env.projects['fabric-api'] = new TypeError('fetch failed');
    env.projects.extra = build('EXTRAMOD', 'extra-1.jar');
    await sync({ slugs: ['fabric-api', 'sodium', 'extra'], excludeProjects: new Set(['AANobbMI']) });
    expect(jars()).toEqual(['extra-1.jar', 'fabric-api-1.jar']);
  });

  it('does not keep jars built for another Minecraft version', async () => {
    await sync();
    env.projects['fabric-api'] = new TypeError('fetch failed');
    env.projects.sodium = build('AANobbMI', 'sodium-for-1.20.jar');
    await sync({ gameVersion: '1.20.1' });
    expect(jars()).toEqual(['sodium-for-1.20.jar']);
  });

  it('retries a failed mod on the next launch even with update checks off', async () => {
    env.projects['fabric-api'] = new TypeError('fetch failed');
    await sync({ checkForUpdates: false });
    env.projects['fabric-api'] = build('P7dR8mSH', 'fabric-api-1.jar');
    await sync({ checkForUpdates: false });
    expect(jars()).toEqual(['fabric-api-1.jar', 'sodium-1.jar']);
  });

  it('keeps the old jars when the downloads fail', async () => {
    await sync();
    env.projects.sodium = build('AANobbMI', 'sodium-2.jar');
    env.downloadError = new TypeError('fetch failed');
    await expect(sync()).rejects.toThrow('fetch failed');
    expect(jars()).toEqual(['fabric-api-1.jar', 'sodium-1.jar']);
  });
});

describe('pack sync when every lookup works', () => {
  it('removes a managed mod that has no build for this version, but never a hand-added one', async () => {
    await sync();
    await fsp.writeFile(path.join(modsDir, 'handmade.jar'), 'mine');
    env.projects.sodium = [];
    await sync();
    expect(jars()).toEqual(['fabric-api-1.jar', 'handmade.jar']);
  });

  it('names the mod it leaves to the mod browser', async () => {
    await sync({ excludeProjects: new Set(['AANobbMI']) });
    expect(logs).toContain('[mods] sodium is installed from the mod browser; the pack leaves it alone');
  });
});

// Zoomify's builds for Minecraft 1.18.x need these two mods, but their Modrinth metadata doesn't (fully) say so.
describe('pack mods whose Modrinth metadata misses a dependency', () => {
  beforeEach(() => {
    env.projects = {
      zoomify: build('w7ThoJFB', 'zoomify-1.jar'),
      Ha28R6CL: build('Ha28R6CL', 'fabric-language-kotlin-1.jar'),
      '9s6osm5g': build('9s6osm5g', 'cloth-config-1.jar'),
    };
  });

  it.each(['1.18', '1.18.1', '1.18.2'])('installs what Zoomify needs on %s', async (gameVersion) => {
    await sync({ gameVersion, slugs: ['zoomify'] });
    expect(jars()).toEqual(['cloth-config-1.jar', 'fabric-language-kotlin-1.jar', 'zoomify-1.jar']);
  });

  it('trusts the metadata on versions where it is complete', async () => {
    await sync({ gameVersion: '1.19.2', slugs: ['zoomify'] });
    expect(jars()).toEqual(['zoomify-1.jar']);
  });

  it('adds nothing when Zoomify is off', async () => {
    env.projects.sodium = build('AANobbMI', 'sodium-1.jar');
    await sync({ gameVersion: '1.18.1', slugs: ['sodium'] });
    expect(jars()).toEqual(['sodium-1.jar']);
  });
});
