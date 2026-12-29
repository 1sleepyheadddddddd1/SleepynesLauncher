import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import yazl from 'yazl';
import { DEFAULT_SETTINGS, type InstallProfile } from '@sleepynes/shared';
import { analyzeLog, extractStackTrace, javaFromClassVersion, redact, suspectedMods, type AnalyzeContext } from '../../src/main/diagnostics/rules';
import { consecutiveFailures, diffSinceWorking, type LaunchRecord } from '../../src/main/diagnostics/records';
import { applyFix, checkProfile } from '../../src/main/diagnostics';

const ctx = (over: Partial<AnalyzeContext> = {}): AnalyzeContext => ({
  loader: 'fabric',
  gameVersion: '1.21.1',
  memoryMb: 4096,
  totalMemoryMb: 32768,
  customJava: false,
  modFiles: new Map([
    ['zoomify', 'zoomify-2.15.jar'],
    ['sodium', 'sodium-0.6.jar'],
    ['broken_mod', 'broken-mod-1.0.jar'],
  ]),
  ...over,
});
const categories = (text: string, c = ctx()) => analyzeLog(text, c).map((f) => f.category);

describe('crash rules', () => {
  it('Fabric missing dependency, with a browser search and a disable fix for the requiring jar', () => {
    const log = "Incompatible mods found!\nMore details:\n\t - Mod 'Broken Mod' (broken_mod) 1.0.0 requires any version of sleepynes_missing_dep, which is missing!";
    const [f] = analyzeLog(log, ctx());
    expect(f).toMatchObject({ category: 'missing-dependency', title: 'Missing dependency: sleepynes_missing_dep', mods: ['Broken Mod'] });
    expect(f!.fixes.map((x) => x.kind)).toEqual(['search-mod', 'disable-mod']);
    expect(f!.fixes[1]).toMatchObject({ file: 'broken-mod-1.0.jar' });
  });

  it('Fabric wrong Minecraft version and declared conflicts', () => {
    expect(categories("\t - Mod 'Sodium' (sodium) 0.5.0 requires version 1.20.4 of 'Minecraft' (minecraft), but only the wrong version is present: 1.21.1!")).toEqual(['incompatible-version']);
    expect(analyzeLog("\t - Mod 'Zoomify' (zoomify) 2.15 is incompatible with any version of mod 'okzoomer'", ctx())[0]!.title).toBe('Zoomify conflicts with okzoomer');
  });

  it('Forge/NeoForge missing and wrong-version dependencies', () => {
    const missing = analyzeLog("Mod ID: 'geckolib', Requested by: 'mowziesmobs', Expected range: '[4.4,)', Actual version: '[MISSING]'", ctx({ loader: 'neoforge' }));
    expect(missing[0]).toMatchObject({ category: 'missing-dependency', title: 'Missing dependency: geckolib' });
    const wrongMc = analyzeLog("Mod ID: 'minecraft', Requested by: 'create', Expected range: '[1.20.1,1.20.2)', Actual version: '1.21.1'", ctx({ loader: 'neoforge' }));
    expect(wrongMc[0]).toMatchObject({ category: 'incompatible-version', title: 'create needs minecraft [1.20.1,1.20.2)' });
  });

  it('broken jars, duplicates, graphics', () => {
    expect(analyzeLog('java.util.zip.ZipException: zip END header not found while reading mods/sodium-0.6.jar', ctx())[0]).toMatchObject({ category: 'invalid-mod-file', mods: ['sodium-0.6.jar'] });
    expect(categories('net.fabricmc.loader.impl.FormattedException: Duplicate mods found: sodium')).toEqual(['duplicate-mod']);
    expect(categories('[Render thread/ERROR]: GLFW error 65542: WGL: The driver does not appear to support OpenGL')).toEqual(['graphics']);
  });

  it('Java version: maps class-file versions and offers automatic Java only for a custom runtime', () => {
    const line = 'java.lang.UnsupportedClassVersionError: net/x/Mod has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0';
    const auto = analyzeLog(line, ctx());
    expect(auto[0]!.title).toBe('Needs Java 21, but Java 17 is running');
    expect(auto[0]!.fixes).toEqual([]);
    expect(analyzeLog(line, ctx({ customJava: true }))[0]!.fixes[0]!.kind).toBe('use-auto-java');
    expect(javaFromClassVersion(52)).toBe(8);
  });

  it('memory: more for out-of-memory, less when the heap cannot be reserved, within safe limits', () => {
    const oom = analyzeLog('java.lang.OutOfMemoryError: Java heap space', ctx({ memoryMb: 4096, totalMemoryMb: 16384 }));
    expect(oom[0]!.fixes[0]).toMatchObject({ kind: 'set-memory', memoryMb: 6144 });
    const capped = analyzeLog('java.lang.OutOfMemoryError: Java heap space', ctx({ memoryMb: 6144, totalMemoryMb: 8192 }));
    expect(capped[0]!.fixes).toEqual([]); // 75% of 8 GB is already exceeded: no unsafe suggestion
    const reserve = analyzeLog('Error occurred during initialization of VM\nCould not reserve enough space for 8388608KB object heap', ctx({ memoryMb: 8192 }));
    expect(reserve[0]!.fixes[0]).toMatchObject({ kind: 'set-memory', memoryMb: 6144 });
  });

  it('a specific mod failing at startup is named and can be disabled', () => {
    const log = "Could not execute entrypoint stage 'client' due to errors, provided by 'zoomify'!\njava.lang.NoSuchMethodError: 'void x.y()'\n\tat dev.isxander.zoomify.Zoomify.onInitialize(Zoomify.kt:42)";
    const [f] = analyzeLog(log, ctx());
    expect(f).toMatchObject({ category: 'mod-error', mods: ['zoomify'] });
    expect(f!.fixes[0]).toMatchObject({ kind: 'disable-mod', file: 'zoomify-2.15.jar' });
  });

  it('unknown crashes fall back to suspects and the stack trace; clean logs produce nothing', () => {
    const report = 'Description: Ticking entity\njava.lang.NullPointerException: Cannot invoke "x"\n\tat a.b.C.d(C.java:1)\n\tat a.b.C.e(C.java:2)\nSuspected Mods: Create (create), Flywheel (flywheel)';
    const [f] = analyzeLog(report, ctx());
    expect(f).toMatchObject({ category: 'unknown', mods: ['Create (create)', 'Flywheel (flywheel)'] });
    expect(extractStackTrace(report)).toEqual(['java.lang.NullPointerException: Cannot invoke "x"', 'at a.b.C.d(C.java:1)', 'at a.b.C.e(C.java:2)']);
    expect(suspectedMods('Suspected Mods: NONE')).toEqual([]);
    expect(analyzeLog('[main/INFO]: Loading 92 mods\n[Render thread/INFO]: Sound engine started', ctx())).toEqual([]);
  });
});

describe('report redaction', () => {
  it('removes the home folder (both slash styles, any case), the player name, addresses and tokens', () => {
    const text = "Loading C:\\Users\\Sleepy\\AppData\\x.jar and file:/C:/Users/Sleepy/y.jar and c:\\users\\sleepy\\z\nSetting user: SleepyDev\nConnecting to play.example.com, 25565\nfrom 192.168.1.20:25565 --accessToken abc.def";
    const out = redact(text, { home: 'C:\\Users\\Sleepy', player: 'SleepyDev' });
    expect(out).not.toMatch(/Sleepy\\|Users\/Sleepy|users\\sleepy|SleepyDev|play\.example\.com|192\.168|abc\.def/i);
    expect(out).toContain('<home>\\AppData');
    expect(out).toContain('Setting user: <player>');
  });
});

const rec = (outcome: LaunchRecord['outcome'], mods: string[], at: number, profileId = 'p1'): LaunchRecord => ({ id: String(at), at, profileId, profileName: 'P', gameVersion: '1.21.1', loader: 'fabric', outcome, exitCode: null, mods, fixesApplied: [] });

describe('launch history', () => {
  it('diffs the mods folder against the last working launch of the same profile', () => {
    const records = [rec('worked', ['a.jar', 'b.jar'], 1), rec('worked', ['x.jar'], 2, 'other'), rec('crashed', ['a.jar', 'c.jar'], 3)];
    expect(diffSinceWorking(records, 'p1', ['a.jar', 'c.jar'])).toEqual({ lastWorkingAt: 1, added: ['c.jar'], removed: ['b.jar'] });
    expect(diffSinceWorking([rec('crashed', [], 1)], 'p1', [])).toBeNull();
  });
  it('counts failures in a row, ignoring launches the user closed', () => {
    expect(consecutiveFailures([rec('worked', [], 1), rec('crashed', [], 2), rec('closed-by-user', [], 3), rec('failed-to-start', [], 4)], 'p1')).toBe(2);
  });
});

async function jar(file: string, entries: Record<string, string>) {
  const zip = new yazl.ZipFile();
  for (const [n, t] of Object.entries(entries)) zip.addBuffer(Buffer.from(t), n);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream) chunks.push(c as Buffer);
  await fsp.writeFile(file, Buffer.concat(chunks));
}

describe('profile check and the performance pack', () => {
  it("doesn't report pack mods as missing (they are synced at launch), but does once they are switched off", async () => {
    const gameDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-pack-'));
    await fsp.mkdir(path.join(gameDir, 'mods'), { recursive: true });
    await jar(path.join(gameDir, 'mods', 'iris.jar'), { 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: 'iris', name: 'Iris', version: '1', depends: { sodium: '*', ferritecore: '*' } }) });
    const profile: InstallProfile = { ...DEFAULT_SETTINGS.profiles[0]!, gameVersion: '1.21.1', loader: 'fabric', gameDir };
    expect((await checkProfile({ settings: DEFAULT_SETTINGS, profile, player: null, appVersion: 't' })).findings).toEqual([]);
    const without = await checkProfile({ settings: DEFAULT_SETTINGS, profile: { ...profile, mods: { sodium: false } }, player: null, appVersion: 't' });
    expect(without.findings.map((f) => f.title)).toEqual(['Iris needs sodium']);
  });
});

describe('profile check on real files', () => {
  it('finds broken, duplicate, wrong-loader and unsatisfied jars; fixes apply once and only to that profile', async () => {
    const gameDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-check-'));
    const mods = path.join(gameDir, 'mods');
    await fsp.mkdir(mods, { recursive: true });
    const fabric = (id: string, depends: Record<string, string> = {}) => ({ 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, name: id, version: '1', depends }) });
    await jar(path.join(mods, 'cool-1.jar'), fabric('cool'));
    await jar(path.join(mods, 'cool-2.jar'), fabric('cool'));
    await jar(path.join(mods, 'needy.jar'), fabric('needy', { cloth_config: '*' }));
    await jar(path.join(mods, 'forge-only.jar'), { 'META-INF/mods.toml': '[[mods]]\nmodId="forgey"\n' });
    await fsp.writeFile(path.join(mods, 'garbage.jar'), 'not a zip');
    const profile: InstallProfile = { ...DEFAULT_SETTINGS.profiles[0]!, id: 'checkprof', gameVersion: '1.21.1', loader: 'fabric', gameDir };

    const d = await checkProfile({ settings: DEFAULT_SETTINGS, profile, player: null, appVersion: 'test' });
    expect(d.findings.map((f) => f.category).sort()).toEqual(['duplicate-mod', 'invalid-mod-file', 'missing-dependency', 'wrong-loader']);
    const dup = d.findings.find((f) => f.category === 'duplicate-mod')!;
    expect(dup.actions[0]!.label).toBe('Disable cool-1.jar');

    await expect(applyFix(d.id, dup.actions[0]!.index, { profile: { ...profile, id: 'someoneelse' }, setProfileMemory: () => {}, useAutoJava: () => {} })).rejects.toThrow(/profile changed/);
    await applyFix(d.id, dup.actions[0]!.index, { profile, setProfileMemory: () => {}, useAutoJava: () => {} });
    expect(fs.existsSync(path.join(mods, 'cool-1.jar.disabled'))).toBe(true);
    await expect(applyFix(d.id, dup.actions[0]!.index, { profile, setProfileMemory: () => {}, useAutoJava: () => {} })).rejects.toThrow(/already applied/);
  });
});
