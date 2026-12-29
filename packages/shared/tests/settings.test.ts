import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, IpcInvoke, parseStoredSettings, ProfilePatch, Settings, SettingsPatch } from '../src';

describe('stored settings parsing', () => {
  it('returns defaults for missing or non-object input', () => {
    expect(parseStoredSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseStoredSettings('garbage')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid keys and drops only the invalid ones', () => {
    const parsed = parseStoredSettings({ memoryMb: 6144, width: 'wide', accent: 'neon', servers: [{ name: 'Home', address: '192.168.1.5' }] });
    expect(parsed.memoryMb).toBe(6144);
    expect(parsed.width).toBe(DEFAULT_SETTINGS.width);
    expect(parsed.accent).toBe(DEFAULT_SETTINGS.accent);
    expect(parsed.servers).toEqual([{ name: 'Home', address: '192.168.1.5' }]);
  });

  it('migrates a v1 file: version, loader and mods become the Default profile', () => {
    const v1 = { schemaVersion: 1, gameVersion: '1.21.1', loader: 'vanilla', mods: { iris: true }, memoryMb: 6144, hideOnLaunch: false };
    const parsed = parseStoredSettings(v1);
    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.profiles).toHaveLength(1);
    expect(parsed.profiles[0]).toMatchObject({ name: 'Default', gameVersion: '1.21.1', loader: 'vanilla', mods: { iris: true }, memoryMb: null, folder: 'vanilla-1.21.1', gameDir: null, jvmPreset: 'default' });
    expect(parsed.selectedProfile).toBe(parsed.profiles[0]!.id);
    expect(parsed.memoryMb).toBe(6144);
    expect(parsed.hideOnLaunch).toBe(false);
  });

  it('migrates v2 profiles onto the folder they already used', () => {
    const v2profile = { id: 'abcdef12', name: 'PvP', gameVersion: '1.21.1', loader: 'fabric', mods: {}, memoryMb: null, createdAt: 1, lastPlayed: null };
    const parsed = parseStoredSettings({ schemaVersion: 2, profiles: [v2profile], selectedProfile: 'abcdef12' });
    expect(parsed.profiles[0]).toMatchObject({ id: 'abcdef12', folder: 'fabric-1.21.1', gameDir: null, jvmPreset: 'default' });
  });

  it('keeps an older server block and fills in new fields from defaults', () => {
    const old = { port: 25570, memoryMb: 3072, motd: 'Ours', friends: ['Alex_1'], eulaAccepted: true };
    expect(parseStoredSettings({ server: old }).server).toEqual({ ...old, grantHostOp: false, onlineMode: false });
  });

  it('drops only the damaged profile and repairs a dangling selection', () => {
    const good = { ...DEFAULT_SETTINGS.profiles[0]!, id: 'abcdef12', name: 'PvP' };
    const parsed = parseStoredSettings({ profiles: [good, { id: '../evil', name: 'x' }, good], selectedProfile: 'missing0' });
    expect(parsed.profiles.map((p) => p.id)).toEqual(['abcdef12']);
    expect(parsed.selectedProfile).toBe('abcdef12');
  });

  it('ignores unknown keys from hand-edited files', () => {
    expect(Settings.safeParse(parseStoredSettings({ evil: true })).success).toBe(true);
    expect(parseStoredSettings({ evil: true })).not.toHaveProperty('evil');
  });
});

describe('renderer settings patch', () => {
  it('accepts partial updates', () => {
    expect(SettingsPatch.parse({ hideOnLaunch: false, accent: 'teal', uiScale: 1.25 })).toEqual({ hideOnLaunch: false, accent: 'teal', uiScale: 1.25 });
  });
  it.each([
    { javaPath: 'C:\\x.exe' },
    { schemaVersion: 2 },
    { profiles: [] },
    { selectedProfile: 'abcdef12' },
    { unknown: 1 },
    { uiScale: 3 },
    { downloadConcurrency: 1000 },
    { consoleLines: 10 },
    { server: { port: 80, memoryMb: 1024, motd: '', friends: [], eulaAccepted: true, grantHostOp: false } },
    { server: { ...DEFAULT_SETTINGS.server, motd: 'a\nmotd=injected' } },
  ])('rejects %j', (patch) => {
    expect(SettingsPatch.safeParse(patch).success).toBe(false);
  });
});

describe('profile contracts', () => {
  it('accepts renames, version and memory changes', () => {
    expect(ProfilePatch.parse({ name: 'PvP', gameVersion: '1.8.9', memoryMb: null })).toEqual({ name: 'PvP', gameVersion: '1.8.9', memoryMb: null });
  });
  it.each([{ id: 'abcdef12' }, { folder: '../x' }, { folder: 'other' }, { gameDir: 'C:\\Windows' }, { jvmPreset: '-javaagent:x' }, { createdAt: 1 }, { lastPlayed: 1 }, { name: '' }, { name: 'x'.repeat(33) }, { gameVersion: '../x' }, { memoryMb: 128 }])('rejects %j', (patch) => {
    expect(ProfilePatch.safeParse(patch).success).toBe(false);
  });
  it('validates profile ids on every profile channel', () => {
    for (const channel of ['profiles:select', 'profiles:delete', 'profiles:duplicate'] as const) {
      expect(IpcInvoke[channel].safeParse(['../../x']).success).toBe(false);
      expect(IpcInvoke[channel].safeParse(['abcdef12']).success).toBe(true);
    }
    expect(IpcInvoke['profiles:create'].safeParse([{ name: 'A', gameVersion: '1.21.1', loader: 'quilt' }]).success).toBe(false);
    expect(IpcInvoke['profiles:create'].safeParse([{ name: 'A', gameVersion: '1.21.1', loader: 'neoforge' }]).success).toBe(true);
  });
});
