import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, IpcInvoke, type InstallProfile } from '@sleepynes/shared';
import { applyPlan, modHistory, modsState, planUpdates, readManifest, removeMod, setModEnabled, undoLast } from '../../src/main/mods/manager';
import { markdownToBlocks } from '../../src/main/mods/modrinth';

let gameDir: string;
let profile: InstallProfile;
const modsDir = () => path.join(gameDir, 'mods');
const files = () => fs.readdirSync(modsDir()).sort();

beforeEach(async () => {
  // A custom game folder keeps the manager off Electron's app paths.
  gameDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-mods-'));
  profile = { ...DEFAULT_SETTINGS.profiles[0]!, gameVersion: '1.21.1', loader: 'fabric', gameDir };
  await fsp.mkdir(modsDir(), { recursive: true });
  await fsp.writeFile(path.join(modsDir(), 'zoomify-2.15.jar'), 'zoomify bytes');
  await fsp.writeFile(path.join(modsDir(), 'handmade.jar'), 'manual bytes');
  await fsp.writeFile(
    path.join(gameDir, 'sleepynes-mods.json'),
    JSON.stringify({
      version: 1,
      mods: [
        { projectId: 'w7ThoJFB', versionId: 'aaaaaaaa', title: 'Zoomify', versionNumber: '2.15', versionType: 'release', file: 'zoomify-2.15.jar', sha512: 'a'.repeat(128), size: 13, icon: null, enabled: true, dependency: false, dependencies: ['1eAoo2KR'], incompatible: [], installedAt: 1 },
        { projectId: '1eAoo2KR', versionId: 'bbbbbbbb', title: 'YACL', versionNumber: '3.8', versionType: 'release', file: 'yacl-3.8.jar', sha512: 'b'.repeat(128), size: 4, icon: null, enabled: true, dependency: true, dependencies: [], incompatible: [], installedAt: 1 },
      ],
    }),
  );
  await fsp.writeFile(path.join(modsDir(), 'yacl-3.8.jar'), 'yacl');
});

describe('mod state', () => {
  it('separates browser mods, hand-added jars and dependency relations', async () => {
    const state = await modsState(profile);
    expect(state.unavailable).toBeNull();
    expect(state.installed.map((m) => m.title)).toEqual(['Zoomify', 'YACL']);
    expect(state.installed.find((m) => m.title === 'YACL')!.requiredBy).toEqual(['Zoomify']);
    expect(state.manual).toEqual([{ file: 'handmade.jar', enabled: true, size: 12 }]);
  });

  it('explains why vanilla profiles cannot use mods', async () => {
    expect((await modsState({ ...profile, loader: 'vanilla' })).unavailable).toMatch(/vanilla/);
  });

  it('treats a corrupted manifest as empty but never deletes files because of it', async () => {
    await fsp.writeFile(path.join(gameDir, 'sleepynes-mods.json'), '{ "version": 1, "mods": [ { "projectId": "../../x" } ] }');
    const state = await modsState(profile);
    expect(state.installed).toEqual([]);
    expect(state.manual.map((m) => m.file).sort()).toEqual(['handmade.jar', 'yacl-3.8.jar', 'zoomify-2.15.jar']);
    expect(files()).toEqual(['handmade.jar', 'yacl-3.8.jar', 'zoomify-2.15.jar']);
  });
});

describe('changes and undo', () => {
  it('disables by renaming to .disabled and undo restores it exactly', async () => {
    await setModEnabled(profile, { kind: 'modrinth', projectId: 'w7ThoJFB' }, false);
    expect(files()).toContain('zoomify-2.15.jar.disabled');
    expect((await readManifest({ gameDir })).mods[0]!.enabled).toBe(false);
    const [latest] = await modHistory(profile);
    expect(latest!.label).toBe('Disabled Zoomify');
    await undoLast(profile, latest!.id);
    expect(files()).toEqual(['handmade.jar', 'yacl-3.8.jar', 'zoomify-2.15.jar']);
    expect((await readManifest({ gameDir })).mods[0]!.enabled).toBe(true);
  });

  it('removes a hand-added jar into the trash and undo puts the same bytes back', async () => {
    await removeMod(profile, { kind: 'manual', file: 'handmade.jar' });
    expect(files()).not.toContain('handmade.jar');
    const [latest] = await modHistory(profile);
    await undoLast(profile, latest!.id);
    expect(await fsp.readFile(path.join(modsDir(), 'handmade.jar'), 'utf8')).toBe('manual bytes');
    expect(fs.existsSync(path.join(gameDir, '.sleepynes', 'trash', latest!.id))).toBe(false);
  });

  it('removes a browser mod and its manifest entry', async () => {
    await removeMod(profile, { kind: 'modrinth', projectId: 'w7ThoJFB' });
    expect(files()).not.toContain('zoomify-2.15.jar');
    expect((await readManifest({ gameDir })).mods.map((m) => m.title)).toEqual(['YACL']);
  });

  it('only undoes the most recent change', async () => {
    await setModEnabled(profile, { kind: 'manual', file: 'handmade.jar' }, false);
    await setModEnabled(profile, { kind: 'modrinth', projectId: 'w7ThoJFB' }, false);
    const [, older] = await modHistory(profile);
    await expect(undoLast(profile, older!.id)).rejects.toThrow(/most recent/);
  });

  it('refuses unknown targets and path tricks', async () => {
    await expect(removeMod(profile, { kind: 'modrinth', projectId: 'zzzzzzzz' })).rejects.toThrow(/not installed/);
    await expect(removeMod(profile, { kind: 'manual', file: 'missing.jar' })).rejects.toThrow(/not in the mods folder/);
    await expect(setModEnabled(profile, { kind: 'manual', file: '..\\..\\evil.jar' }, false)).rejects.toThrow();
  });

  it('refuses to apply a plan it never issued', async () => {
    await expect(applyPlan(profile, '0123456789abcdef', { onProgress: () => {} })).rejects.toThrow(/expired/);
  });
});

describe('mod descriptions to text', () => {
  it('drops HTML, images and badges and keeps link text only', () => {
    const md = '<div align="center">\n\n![logo](https://x/logo.png)\n\n# Zoomify\n\n[![badge](https://img.shields.io/x)](https://x)\n\nA **zoom** mod. See [the wiki](https://wiki).\n\n- Smooth zoom\n- Scroll to zoom\n<script>alert(1)</script>';
    const blocks = markdownToBlocks(md);
    expect(blocks).toEqual([
      { kind: 'h', text: 'Zoomify' },
      { kind: 'p', text: 'A zoom mod. See the wiki.' },
      { kind: 'li', text: 'Smooth zoom' },
      { kind: 'li', text: 'Scroll to zoom' },
      { kind: 'p', text: 'alert(1)' },
    ]);
    expect(JSON.stringify(blocks)).not.toMatch(/https?:|<|>/);
  });
});

describe('mod IPC contracts', () => {
  it('accepts well-formed requests', () => {
    expect(IpcInvoke['modrinth:search'].safeParse([{ query: 'zoom', categories: ['utility'], sort: 'downloads', offset: 20 }]).success).toBe(true);
    expect(IpcInvoke['mods:remove'].safeParse([{ kind: 'manual', file: 'my mod 1.2.jar' }]).success).toBe(true);
    expect(IpcInvoke['mods:plan'].safeParse([{ projectId: 'w7ThoJFB', versionId: 'aaaaaaaa' }]).success).toBe(true);
  });
  it.each([
    ['search category injection', 'modrinth:search', [{ query: '', categories: ['"],["x'], sort: 'relevance', offset: 0 }]],
    ['huge offset', 'modrinth:search', [{ query: '', categories: [], sort: 'relevance', offset: 1e9 }]],
    ['bad project id', 'modrinth:project', ['../../etc']],
    ['manual file with a path', 'mods:remove', [{ kind: 'manual', file: '..\\evil.jar' }]],
    ['manual file with a slash', 'mods:setEnabled', [{ kind: 'manual', file: 'a/b.jar' }, true]],
    ['plan id not hex', 'mods:apply', ['not-a-plan']],
    ['favorites with a foreign icon host', 'settings:set', [{ favoriteMods: [{ id: 'w7ThoJFB', title: 'x', icon: 'https://evil.example/x.png' }] }]],
  ] as const)('rejects %s', (_l, channel, args) => {
    expect(IpcInvoke[channel].safeParse([...args]).success).toBe(false);
  });
});

describe('updating a mod that is turned off', () => {
  const ZOOMIFY = 'w7ThoJFB';
  const update = {
    id: 'cccccccc',
    project_id: ZOOMIFY,
    version_number: '2.16',
    version_type: 'release',
    date_published: '2026-01-01T00:00:00Z',
    loaders: ['fabric'],
    game_versions: ['1.21.1'],
    dependencies: [],
    files: [{ url: 'https://cdn.modrinth.com/zoomify-2.16.jar', filename: 'zoomify-2.16.jar', primary: true, size: 3, hashes: { sha512: 'c'.repeat(128) } }],
  };
  const download = async (tasks: { dest: string }[]) => {
    await Promise.all(tasks.map((t) => fsp.writeFile(t.dest, 'new')));
  };

  beforeEach(async () => {
    vi.stubGlobal('fetch', async (url: string) => (new URL(url).pathname.endsWith(`/project/${ZOOMIFY}/version`) ? Response.json([update]) : new Response('', { status: 404 })));
    await setModEnabled(profile, { kind: 'modrinth', projectId: ZOOMIFY }, false);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps it turned off, and undo brings back the old version, still off', async () => {
    const plan = await planUpdates(DEFAULT_SETTINGS, profile, [ZOOMIFY]);
    expect(plan.blockers).toEqual([]);
    await applyPlan(profile, plan.id, { onProgress: () => {}, download });
    expect(files()).toEqual(['handmade.jar', 'yacl-3.8.jar', 'zoomify-2.16.jar.disabled']);
    expect((await readManifest({ gameDir })).mods.find((m) => m.projectId === ZOOMIFY)).toMatchObject({ versionNumber: '2.16', enabled: false });

    await undoLast(profile, (await modHistory(profile))[0]!.id);
    expect(files()).toEqual(['handmade.jar', 'yacl-3.8.jar', 'zoomify-2.15.jar.disabled']);
  });

  it('never overwrites a jar the player turned off by hand', async () => {
    await fsp.writeFile(path.join(modsDir(), 'zoomify-2.16.jar.disabled'), 'mine');
    const plan = await planUpdates(DEFAULT_SETTINGS, profile, [ZOOMIFY]);
    expect(plan.blockers).toEqual(['A file named zoomify-2.16.jar.disabled is already in the mods folder']);
  });
});
