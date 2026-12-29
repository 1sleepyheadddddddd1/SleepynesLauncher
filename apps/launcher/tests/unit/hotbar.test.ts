import { describe, expect, test } from 'vitest';
import type { InstalledMod, Loader, ManualMod, ModsState, PackModInfo } from '@sleepynes/shared';
import { hotbar } from '../../src/renderer/src/home/hotbar';

const pack = (n: number, over: Partial<PackModInfo> = {}): PackModInfo => ({ slug: `pack-${n}`, name: `Pack ${n}`, description: '', enabled: true, id: `P${n}`, icon: `https://cdn.modrinth.com/${n}.png`, ...over });
const packs = (count: number) => Array.from({ length: count }, (_, i) => pack(i + 1));
const installed = (projectId: string, over: Partial<InstalledMod> = {}): InstalledMod => ({
  projectId, versionId: 'v', title: `Mod ${projectId}`, versionNumber: '1.0', versionType: 'release', file: `${projectId}.jar`, size: 1, icon: null, enabled: true, dependency: false, requiredBy: [], installedAt: 0, ...over,
});
const state = (loader: Loader, mods: InstalledMod[] = [], manual: ManualMod[] = []): ModsState => ({ profileName: 'Default', loader, gameVersion: '1.21.1', unavailable: null, installed: mods, manual, pack: [] });
const profile = (loader: Loader, mods: Record<string, boolean> = {}) => ({ loader, mods });
const kinds = (slots: { kind: string }[]) => slots.map((s) => s.kind);
const names = (slots: ReturnType<typeof hotbar>['slots']) => slots.flatMap((s) => (s.kind === 'mod' ? [s.name] : []));

describe('hotbar', () => {
  test('nine pack mods fill it, also before the mod list has loaded', () => {
    const { slots, label } = hotbar(packs(9), profile('fabric'), null);
    expect(names(slots)).toEqual(packs(9).map((m) => m.name));
    expect(slots[0]).toEqual({ kind: 'mod', name: 'Pack 1', icon: 'https://cdn.modrinth.com/1.png' });
    expect(slots).toHaveLength(9);
    expect(label).toBe('9 mods on, Fabric');
  });
  test('more than nine show eight and how many more', () => {
    const { slots, label } = hotbar(packs(9), profile('fabric'), state('fabric', [installed('A')]));
    expect(slots).toHaveLength(9);
    expect(kinds(slots.slice(0, 8))).toEqual(Array(8).fill('mod'));
    expect(slots[8]).toEqual({ kind: 'more', count: 2 });
    expect(label).toBe('10 mods on, Fabric');
  });
  test('fewer than nine leave empty slots', () => {
    const { slots, label } = hotbar(packs(1), profile('fabric'), state('fabric'));
    expect(kinds(slots)).toEqual(['mod', ...Array(8).fill('empty')]);
    expect(label).toBe('1 mod on, Fabric');
  });
  test('pack mods follow the profile, but required ones stay on', () => {
    const mods = [pack(1), pack(2, { locked: true }), pack(3, { enabled: false }), pack(4, { enabled: false })];
    const { slots, label } = hotbar(mods, profile('fabric', { 'pack-1': false, 'pack-2': false, 'pack-4': true }), null);
    expect(names(slots)).toEqual(['Pack 2', 'Pack 4']);
    expect(label).toBe('2 mods on, Fabric');
  });
  test('a pack mod that was also installed counts once', () => {
    const { slots, label } = hotbar(packs(2), profile('fabric'), state('fabric', [installed('P1'), installed('A')]));
    expect(names(slots)).toEqual(['Pack 1', 'Pack 2', 'Mod A']);
    expect(label).toBe('3 mods on, Fabric');
  });
  test('an installed copy still counts when the pack mod itself is off', () => {
    const { slots } = hotbar(packs(1), profile('fabric', { 'pack-1': false }), state('fabric', [installed('P1')]));
    expect(names(slots)).toEqual(['Mod P1']);
  });
  test('switched-off mods are left out', () => {
    const { slots, label } = hotbar([], profile('fabric'), state('fabric', [installed('A', { enabled: false })], [{ file: 'b.jar', size: 1, enabled: false }]));
    expect(kinds(slots)).toEqual(Array(9).fill('empty'));
    expect(label).toBe('No mods, Fabric');
  });
  test('Forge shows its own mods, never the Fabric pack', () => {
    const { slots, label } = hotbar(packs(9), profile('forge'), state('forge', [], [{ file: 'cool-mod.jar', size: 1, enabled: true }]));
    expect(slots[0]).toEqual({ kind: 'mod', name: 'cool-mod.jar', icon: null });
    expect(kinds(slots.slice(1))).toEqual(Array(8).fill('empty'));
    expect(label).toBe('1 mod on, Forge');
  });
  test('no mods', () => {
    for (const [loader, label] of [['neoforge', 'No mods, NeoForge'], ['vanilla', 'No mods, Vanilla']] as const) {
      const result = hotbar(packs(9), profile(loader), state(loader));
      expect(kinds(result.slots)).toEqual(Array(9).fill('empty'));
      expect(result.label).toBe(label);
    }
  });
});
