import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yazl from 'yazl';
import { DEFAULT_SETTINGS, type InstallProfile } from '@sleepynes/shared';
import { parseModsToml, readJarMeta } from '../../src/main/mods/jarmeta';
import { analyseMrpack, confirmJar, ModListFile, planFromModList, reviewJar } from '../../src/main/mods/imports';
import { applyPlan, modHistory, readManifest, undoLast } from '../../src/main/mods/manager';

let work: string;
let gameDir: string;
let profile: InstallProfile;

async function jar(name: string, entries: Record<string, string>): Promise<string> {
  const zip = new yazl.ZipFile();
  for (const [entry, text] of Object.entries(entries)) zip.addBuffer(Buffer.from(text), entry);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream) chunks.push(c as Buffer);
  const file = path.join(work, name);
  await fsp.writeFile(file, Buffer.concat(chunks));
  return file;
}
const fabricMod = (id: string, depends: Record<string, string> = {}) => ({ 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, name: `${id} name`, version: '1.0.0', depends }) });
const noIdentify = async () => null;

beforeEach(async () => {
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-import-'));
  gameDir = path.join(work, 'game');
  await fsp.mkdir(path.join(gameDir, 'mods'), { recursive: true });
  profile = { ...DEFAULT_SETTINGS.profiles[0]!, gameVersion: '1.21.1', loader: 'fabric', gameDir };
});

describe('jar metadata', () => {
  it('reads Fabric metadata and drops platform dependencies', async () => {
    const meta = await readJarMeta(await jar('a.jar', fabricMod('cool_mod', { fabricloader: '*', minecraft: '1.21.x', cloth_config: '*' })));
    expect(meta).toMatchObject({ loader: 'fabric', id: 'cool_mod', version: '1.0.0', requires: ['cloth_config'] });
  });

  it('reads NeoForge and Forge mods.toml, including required dependencies', async () => {
    const neo = await readJarMeta(
      await jar('n.jar', { 'META-INF/neoforge.mods.toml': '[[mods]]\nmodId="neo_mod"\ndisplayName="Neo Mod"\nversion="2.0"\n[[dependencies.neo_mod]]\nmodId="neoforge"\ntype="required"\n[[dependencies.neo_mod]]\nmodId="curios"\ntype="required"\n[[dependencies.neo_mod]]\nmodId="jei"\ntype="optional"\n' }),
    );
    expect(neo).toMatchObject({ loader: 'neoforge', id: 'neo_mod', name: 'Neo Mod', requires: ['curios'] });
    expect(parseModsToml('[[mods]]\nmodId="f"\n[[dependencies.f]]\nmodId="geckolib"\nmandatory=true\n[[dependencies.f]]\nmodId="forge"\nmandatory=true\n')?.requires).toEqual(['geckolib']);
  });

  it('returns null for a jar that is not a mod, and for unsafe ids', async () => {
    expect(await readJarMeta(await jar('lib.jar', { 'com/x/Lib.class': 'x' }))).toBeNull();
    expect(await readJarMeta(await jar('bad.jar', fabricMod('../../evil')))).toBeNull();
  });
});

describe('jar import review', () => {
  it('accepts a matching Fabric mod, warns that the origin is unconfirmed and lists missing dependencies', async () => {
    const review = await reviewJar(profile, await jar('cool-1.0.jar', fabricMod('cool_mod', { cloth_config: '*', 'fabric-api': '*' })), noIdentify);
    expect(review.blockers).toEqual([]);
    expect(review.meta).toMatchObject({ loader: 'fabric', id: 'cool_mod' });
    expect(review.warnings.join(' ')).toMatch(/doesn't recognise/);
    expect(review.warnings.join(' ')).toMatch(/cloth_config/);
    expect(review.warnings.join(' ')).not.toMatch(/fabric-api/); // provided by the performance pack on Fabric
  });

  it('warns about the wrong loader and about a second copy of the same mod', async () => {
    await jar('game/mods/existing.jar', fabricMod('dup_mod'));
    const forge = await reviewJar(profile, await jar('forge-mod.jar', { 'META-INF/mods.toml': '[[mods]]\nmodId="dup_mod"\n' }), noIdentify);
    expect(forge.warnings.join(' ')).toMatch(/built for Forge/);
    expect(forge.warnings.join(' ')).toMatch(/already seems to be installed as existing\.jar/);
  });

  it('blocks non-jars, non-mods and name clashes', async () => {
    const txt = path.join(work, 'notes.txt');
    await fsp.writeFile(txt, 'hello');
    expect((await reviewJar(profile, txt, noIdentify)).blockers[0]).toMatch(/Only \.jar/);
    const fake = path.join(work, 'fake.jar');
    await fsp.writeFile(fake, 'not a zip at all');
    expect((await reviewJar(profile, fake, noIdentify)).blockers[0]).toMatch(/valid jar/);
    expect((await reviewJar(profile, await jar('lib.jar', { 'a.class': 'x' }), noIdentify)).blockers[0]).toMatch(/no Fabric, Forge or NeoForge/);
    await jar('game/mods/same.jar', fabricMod('other'));
    expect((await reviewJar(profile, await jar('same.jar', fabricMod('x_mod')), noIdentify)).blockers.join(' ')).toMatch(/already in the mods folder/);
  });

  it('copies on confirm, keeps the source, and undo removes the copy', async () => {
    const source = await jar('cool-1.0.jar', fabricMod('cool_mod'));
    const review = await reviewJar(profile, source, noIdentify);
    await confirmJar(profile, review.id);
    expect(fs.existsSync(path.join(gameDir, 'mods', 'cool-1.0.jar'))).toBe(true);
    expect(fs.existsSync(source)).toBe(true);
    expect((await readManifest({ gameDir })).mods).toEqual([]); // unrecognised: listed as added by hand
    const [latest] = await modHistory(profile);
    expect(latest!.label).toBe('Imported cool_mod name');
    await undoLast(profile, latest!.id);
    expect(fs.existsSync(path.join(gameDir, 'mods', 'cool-1.0.jar'))).toBe(false);
  });

  it('refuses a file that changed after it was reviewed, and unknown review ids', async () => {
    const source = await jar('cool-1.0.jar', fabricMod('cool_mod'));
    const review = await reviewJar(profile, source, noIdentify);
    await fsp.appendFile(source, 'tampered');
    await expect(confirmJar(profile, review.id)).rejects.toThrow(/changed after it was reviewed/);
    await expect(confirmJar(profile, 'ffffffffffffffff')).rejects.toThrow(/expired/);
  });
});

const goodFile = (p: string, extra: Record<string, unknown> = {}) => ({
  path: p,
  hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) },
  downloads: ['https://cdn.modrinth.com/data/x/versions/y/file.jar'],
  fileSize: 1000,
  ...extra,
});
const pack = (files: unknown[], dependencies: Record<string, string> = { minecraft: '1.21.1', 'fabric-loader': '0.16.9' }) => ({ formatVersion: 1, game: 'minecraft', versionId: '1.0', name: 'Test Pack', files, dependencies });

describe('modpack validation', () => {
  it('reads loader, version, sizes and skips server-only files', () => {
    const { review } = analyseMrpack(pack([goodFile('mods/a.jar'), goodFile('mods/server.jar', { env: { client: 'unsupported', server: 'required' } })]));
    expect(review).toMatchObject({ name: 'Test Pack', gameVersion: '1.21.1', loader: 'fabric', loaderVersion: '0.16.9', files: 1, downloadSize: 1000, skipped: 1, blockers: [] });
  });

  it.each(['../evil.jar', 'mods/../../evil.jar', '/etc/passwd', 'C:/Windows/x.dll', 'mods\\evil.jar', 'mods//x.jar'])('rejects the unsafe path %s', (p) => {
    expect(() => analyseMrpack(pack([goodFile(p)]))).toThrow(/valid Modrinth modpack/);
  });

  it('blocks downloads from hosts the format does not allow, and Quilt packs', () => {
    expect(analyseMrpack(pack([goodFile('mods/a.jar', { downloads: ['https://evil.example/a.jar'] })])).review.blockers[0]).toMatch(/host/);
    expect(analyseMrpack(pack([], { minecraft: '1.21.1', 'quilt-loader': '0.26' })).review.blockers[0]).toMatch(/Quilt/);
  });

  it('rejects malformed indexes', () => {
    expect(() => analyseMrpack({ formatVersion: 2 })).toThrow();
    expect(() => analyseMrpack(pack([goodFile('mods/a.jar', { hashes: { sha1: 'x', sha512: 'y' } })]))).toThrow();
  });
});

describe('mod lists', () => {
  it('validates the export format', () => {
    expect(ModListFile.safeParse({ format: 'sleepynes-mod-list', version: 1, name: 'A', gameVersion: '1.21.1', loader: 'fabric', mods: [{ projectId: 'w7ThoJFB', versionId: 'aaaaaaaa', title: 'Zoomify', enabled: true }] }).success).toBe(true);
    expect(ModListFile.safeParse({ format: 'sleepynes-mod-list', version: 1, name: 'A', gameVersion: '1.21.1', loader: 'fabric', mods: [{ projectId: '../x', versionId: 'a', title: '', enabled: true }] }).success).toBe(false);
  });
  it('refuses files that are not mod lists before touching the network', async () => {
    await expect(planFromModList(DEFAULT_SETTINGS, profile, 'not json', () => {})).rejects.toThrow(/isn't a SleepynesLauncher mod list/);
    await expect(planFromModList(DEFAULT_SETTINGS, profile, '{"format":"other"}', () => {})).rejects.toThrow(/valid/);
  });
});

describe('mods that are turned off in an imported list', () => {
  // Modrinth's API, reduced to two projects with one version each.
  const project = (id: string, name: string) => ({
    [`/v2/project/${id}`]: { id, slug: name, title: name, description: '', body: '', categories: [], icon_url: null, gallery: [], loaders: ['fabric'], game_versions: ['1.21.1'] },
    [`/v2/version/${id}`]: {
      id,
      project_id: id,
      version_number: '1.0',
      version_type: 'release',
      loaders: ['fabric'],
      game_versions: ['1.21.1'],
      dependencies: [],
      files: [{ url: `https://cdn.modrinth.com/${name}.jar`, filename: `${name}.jar`, primary: true, size: 3, hashes: { sha512: 'a'.repeat(128) } }],
    },
  });
  const answers: Record<string, unknown> = { ...project('AAAAAAAA', 'lamps'), ...project('BBBBBBBB', 'doors') };
  const list = JSON.stringify({
    format: 'sleepynes-mod-list',
    version: 1,
    name: 'A',
    gameVersion: '1.21.1',
    loader: 'fabric',
    mods: [
      { projectId: 'AAAAAAAA', versionId: 'AAAAAAAA', title: 'lamps', enabled: true },
      { projectId: 'BBBBBBBB', versionId: 'BBBBBBBB', title: 'doors', enabled: false },
    ],
  });
  const download = async (tasks: { dest: string }[]) => {
    await Promise.all(tasks.map((t) => fsp.writeFile(t.dest, 'jar')));
  };
  const jars = () => fs.readdirSync(path.join(gameDir, 'mods')).sort();

  beforeEach(() => {
    vi.stubGlobal('fetch', async (url: string) => {
      const answer = answers[new URL(url).pathname];
      return answer ? Response.json(answer) : new Response('', { status: 404 });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stay turned off after the list is installed', async () => {
    const plan = await planFromModList(DEFAULT_SETTINGS, profile, list, () => {});
    expect(plan.blockers).toEqual([]);
    await applyPlan(profile, plan.id, { onProgress: () => {}, download });
    expect(jars()).toEqual(['doors.jar.disabled', 'lamps.jar']);
    expect((await readManifest({ gameDir })).mods.map((m) => [m.title, m.enabled])).toEqual([
      ['lamps', true],
      ['doors', false],
    ]);
    // One change, so one undo takes back the whole list.
    const history = await modHistory(profile);
    expect(history).toHaveLength(1);
    await undoLast(profile, history[0]!.id);
    expect(jars()).toEqual([]);
  });

  it('never overwrite a jar the player turned off by hand', async () => {
    await fsp.writeFile(path.join(gameDir, 'mods', 'doors.jar.disabled'), 'mine');
    const plan = await planFromModList(DEFAULT_SETTINGS, profile, list, () => {});
    expect(plan.blockers).toEqual(['A file named doors.jar.disabled is already in the mods folder']);
  });
});
