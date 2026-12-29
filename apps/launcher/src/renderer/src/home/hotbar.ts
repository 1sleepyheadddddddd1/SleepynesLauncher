import type { InstallProfile, ModsState, PackModInfo } from '@sleepynes/shared';
import { LOADER_LABEL } from '../loaders';

export type HotbarSlot = { kind: 'mod'; name: string; icon: string | null } | { kind: 'more'; count: number } | { kind: 'empty' };

const SLOTS = 9;

/**
 * The mods that are on for a profile, as nine hotbar slots: the performance pack first (Fabric only),
 * then mods from the browser, then jars added by hand. `state` is null until the mod list has loaded.
 */
export function hotbar(pack: PackModInfo[], profile: Pick<InstallProfile, 'loader' | 'mods'>, state: ModsState | null): { slots: HotbarSlot[]; label: string } {
  const shownPack = profile.loader === 'fabric' ? pack.filter((m) => m.locked || (profile.mods[m.slug] ?? m.enabled)) : [];
  const packIds = new Set(shownPack.flatMap((m) => (m.id ? [m.id] : [])));
  // Vanilla never loads mods, whatever is in its folder.
  const own = profile.loader === 'vanilla' ? null : state;
  const mods: Extract<HotbarSlot, { kind: 'mod' }>[] = [
    ...shownPack.map((m) => ({ name: m.name, icon: m.icon ?? null })),
    ...(own?.installed ?? []).filter((m) => m.enabled && !packIds.has(m.projectId)).map((m) => ({ name: m.title, icon: m.icon })),
    ...(own?.manual ?? []).filter((m) => m.enabled).map((m) => ({ name: m.file, icon: null })),
  ].map((m) => ({ kind: 'mod', ...m }));

  const slots: HotbarSlot[] = mods.length > SLOTS ? [...mods.slice(0, SLOTS - 1), { kind: 'more', count: mods.length - (SLOTS - 1) }] : [...mods];
  while (slots.length < SLOTS) slots.push({ kind: 'empty' });
  const count = mods.length === 0 ? 'No mods' : mods.length === 1 ? '1 mod on' : `${mods.length} mods on`;
  return { slots, label: `${count}, ${LOADER_LABEL[profile.loader]}` };
}
