import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { InstallProfile, ModHistoryEntry, ModKey, ModPlan, ModPlanItem, ModsState, ModUpdate, Settings } from '@sleepynes/shared';
import { MOD_PACK } from '../config';
import { paths } from '../paths';
import { downloadAll, type DownloadTask } from '../net/http';
import { safeFileName, safeJoin } from '../security/safe-path';
import type { ProgressFn } from '../game/types';
import { chooseModVersion, projectInfo, validateFile, type ModrinthVersion } from './modpack';
import { getProject, getVersion, latestForHashes, projectVersionsFor } from './modrinth';

// ── Per-profile state on disk ─────────────────────────────────────────────────
//   <gameDir>/sleepynes-mods.json          mods installed from the browser
//   <gameDir>/.sleepynes/history.json      undo stack (latest last)
//   <gameDir>/.sleepynes/trash/<id>/...    jars removed or replaced by that change

const ID = z.string().regex(/^[A-Za-z0-9]{8}$/);
const FileName = z.string().min(1).max(255).regex(/^[^\\/:*?"<>|\u0000-\u001f]+\.jar$/i);
const Entry = z.object({
  projectId: ID,
  versionId: ID,
  title: z.string().max(128),
  versionNumber: z.string().max(64),
  versionType: z.enum(['release', 'beta', 'alpha']),
  file: FileName,
  sha512: z.string().regex(/^[0-9a-f]{128}$/),
  size: z.number().int().nonnegative(),
  icon: z.string().nullable(),
  enabled: z.boolean(),
  dependency: z.boolean(),
  dependencies: z.array(ID).max(100),
  incompatible: z.array(ID).max(100),
  installedAt: z.number().int().nonnegative(),
});
export type ManifestEntry = z.infer<typeof Entry>;
type Entry = ManifestEntry;
const Manifest = z.object({ version: z.literal(1), mods: z.array(Entry).max(1000) });
type Manifest = z.infer<typeof Manifest>;

const HistoryItem = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  at: z.number(),
  label: z.string().max(200),
  added: z.array(FileName.or(z.string().regex(/^[^\\/:*?"<>|\u0000-\u001f]+\.jar\.disabled$/i))),
  removed: z.array(z.object({ file: z.string().max(300), trash: z.string().max(300) })),
  renamed: z.array(z.object({ from: z.string().max(300), to: z.string().max(300) })),
  manifestBefore: Manifest,
});
type HistoryItem = z.infer<typeof HistoryItem>;
const MAX_HISTORY = 20;

const LOADER_KEY: Record<InstallProfile['loader'], string | null> = { vanilla: null, fabric: 'fabric', forge: 'forge', neoforge: 'neoforge' };
const LOADER_NAME: Record<InstallProfile['loader'], string> = { vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };

export interface ModContext {
  gameDir: string;
  modsDir: string;
  loader: string;
  loaderName: string;
  gameVersion: string;
  profile: InstallProfile;
}

export function unavailableReason(profile: InstallProfile): string | null {
  if (!LOADER_KEY[profile.loader]) return 'This profile runs vanilla Minecraft. Switch it to Fabric, Forge or NeoForge in Profiles to install mods.';
  if (!profile.gameVersion) return 'Pick a Minecraft version for this profile first.';
  return null;
}

export function contextFor(profile: InstallProfile): ModContext {
  const reason = unavailableReason(profile);
  if (reason) throw new Error(reason);
  const gameDir = paths.profileDir(profile);
  return { gameDir, modsDir: path.join(gameDir, 'mods'), loader: LOADER_KEY[profile.loader]!, loaderName: LOADER_NAME[profile.loader], gameVersion: profile.gameVersion!, profile };
}

const manifestPath = (ctx: Pick<ModContext, 'gameDir'>) => path.join(ctx.gameDir, 'sleepynes-mods.json');
const historyPath = (ctx: Pick<ModContext, 'gameDir'>) => path.join(ctx.gameDir, '.sleepynes', 'history.json');
const trashDir = (ctx: Pick<ModContext, 'gameDir'>, id: string) => safeJoin(ctx.gameDir, '.sleepynes', 'trash', id);
const diskName = (e: Pick<Entry, 'file' | 'enabled'>) => (e.enabled ? e.file : `${e.file}.disabled`);

export async function readManifest(ctx: Pick<ModContext, 'gameDir'>): Promise<Manifest> {
  const raw: unknown = await fsp.readFile(manifestPath(ctx), 'utf8').then(JSON.parse).catch(() => null);
  const parsed = Manifest.safeParse(raw);
  // A damaged manifest is treated as empty; files on disk are never deleted because of it.
  return parsed.success ? parsed.data : { version: 1, mods: [] };
}
export async function writeManifest(ctx: Pick<ModContext, 'gameDir'>, m: Manifest) {
  await fsp.mkdir(ctx.gameDir, { recursive: true });
  const tmp = `${manifestPath(ctx)}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(m, null, 2));
  await fsp.rename(tmp, manifestPath(ctx));
}
async function readHistory(ctx: Pick<ModContext, 'gameDir'>): Promise<HistoryItem[]> {
  const raw: unknown = await fsp.readFile(historyPath(ctx), 'utf8').then(JSON.parse).catch(() => []);
  return (Array.isArray(raw) ? raw : []).map((h) => HistoryItem.safeParse(h)).filter((r) => r.success).map((r) => r.data);
}
export async function pushHistory(ctx: Pick<ModContext, 'gameDir'>, item: HistoryItem) {
  const history = [...(await readHistory(ctx)), item];
  for (const old of history.splice(0, Math.max(0, history.length - MAX_HISTORY))) {
    await fsp.rm(trashDir(ctx, old.id), { recursive: true, force: true });
  }
  await fsp.mkdir(path.dirname(historyPath(ctx)), { recursive: true });
  await fsp.writeFile(historyPath(ctx), JSON.stringify(history, null, 2));
}

export const newId = () => crypto.randomBytes(8).toString('hex');

/** Moves a jar into this change's trash folder (so undo can restore it). Returns the record for history. */
async function trashFile(ctx: ModContext, changeId: string, name: string) {
  const from = safeJoin(ctx.modsDir, safeFileName(name));
  const dir = trashDir(ctx, changeId);
  await fsp.mkdir(dir, { recursive: true });
  const to = safeJoin(dir, safeFileName(name));
  await fsp.rename(from, to);
  return { file: name, trash: path.relative(ctx.gameDir, to) };
}

// ── State ─────────────────────────────────────────────────────────────────────

async function packFiles(modsDir: string): Promise<string[]> {
  const raw: unknown = await fsp.readFile(path.join(modsDir, '.launcher-managed.json'), 'utf8').then(JSON.parse).catch(() => null);
  const files = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { files?: unknown }).files : [];
  return (Array.isArray(files) ? files : []).filter((f): f is string => typeof f === 'string');
}

export async function modsState(profile: InstallProfile): Promise<ModsState> {
  const base = { profileName: profile.name, loader: profile.loader, gameVersion: profile.gameVersion };
  const reason = unavailableReason(profile);
  if (reason) return { ...base, unavailable: reason, installed: [], manual: [], pack: [] };
  const ctx = contextFor(profile);
  const manifest = await readManifest(ctx);
  const pack = profile.loader === 'fabric' ? await packFiles(ctx.modsDir) : [];
  const known = new Set([...manifest.mods.flatMap((m) => [m.file, `${m.file}.disabled`]), ...pack]);
  const entries = await fsp.readdir(ctx.modsDir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
  const manual = await Promise.all(
    entries
      .filter((e) => e.isFile() && /\.jar(\.disabled)?$/i.test(e.name) && !known.has(e.name))
      .map(async (e) => ({ file: e.name.replace(/\.disabled$/i, ''), enabled: !/\.disabled$/i.test(e.name), size: (await fsp.stat(path.join(ctx.modsDir, e.name))).size })),
  );
  const titleById = new Map(manifest.mods.map((m) => [m.projectId, m.title]));
  return {
    ...base,
    unavailable: null,
    installed: manifest.mods.map((m) => ({
      projectId: m.projectId,
      versionId: m.versionId,
      title: m.title,
      versionNumber: m.versionNumber,
      versionType: m.versionType,
      file: m.file,
      size: m.size,
      icon: m.icon,
      enabled: m.enabled,
      dependency: m.dependency,
      requiredBy: manifest.mods.filter((o) => o.dependencies.includes(m.projectId)).map((o) => titleById.get(o.projectId) ?? o.title),
      installedAt: m.installedAt,
    })),
    manual,
    pack,
  };
}

/** Project ids that the browser manages, so the performance pack never installs a second copy. */
export async function browserProjectIds(profile: InstallProfile): Promise<Set<string>> {
  if (unavailableReason(profile)) return new Set();
  return new Set((await readManifest(contextFor(profile))).mods.map((m) => m.projectId));
}

// ── Plans ─────────────────────────────────────────────────────────────────────

interface StoredPlan {
  plan: ModPlan;
  profileId: string;
  gameDir: string;
  createdAt: number;
  /** Extra change to make only after the plan applied successfully (e.g. pack toggles from an imported list). */
  afterApply?: () => void;
  /** Project ids to install turned off (as .jar.disabled). */
  disabled?: ReadonlySet<string>;
  steps: { item: ModPlanItem; version: ModrinthVersion; file: ModrinthVersion['files'][number]; replaces: Entry | null; dependencies: string[]; incompatible: string[]; icon: string | null }[];
}
const plans = new Map<string, StoredPlan>();
const PLAN_TTL_MS = 10 * 60_000;

async function packProjectIds(ctx: ModContext): Promise<Set<string>> {
  if (ctx.profile.loader !== 'fabric') return new Set();
  const enabled = MOD_PACK.filter((m) => m.locked || (ctx.profile.mods[m.slug] ?? m.enabled)).map((m) => m.slug);
  const info = await projectInfo(MOD_PACK.map((m) => m.slug)).catch(() => ({}) as Record<string, { id?: string }>);
  return new Set(enabled.map((slug) => info[slug]?.id).filter((id): id is string => !!id));
}

interface Want {
  projectId: string;
  versionId?: string;
  reason: ModPlanItem['reason'];
  requiredBy: string | null;
  replaces: Entry | null;
}

/**
 * Resolves what installing/updating would do: exact versions for this profile's loader and Minecraft
 * version, required dependencies (recursively), declared incompatibilities and file conflicts.
 * Nothing is written. The plan is kept in the main process and applied by id, so the renderer can
 * only confirm it, not alter it.
 */
export async function createPlan(settings: Settings, profile: InstallProfile, wants: Want[]): Promise<ModPlan> {
  const ctx = contextFor(profile);
  const manifest = await readManifest(ctx);
  const installed = new Map(manifest.mods.map((m) => [m.projectId, m]));
  const pack = await packProjectIds(ctx);
  const warnings: string[] = [];
  const blockers: string[] = [];
  const steps: StoredPlan['steps'] = [];
  const planned = new Set<string>();
  const queue = [...wants];

  while (queue.length) {
    const want = queue.shift()!;
    if (planned.has(want.projectId)) continue;
    const isUpdate = want.reason === 'update';
    if (!isUpdate && installed.has(want.projectId)) {
      if (want.reason === 'requested') blockers.push(`${installed.get(want.projectId)!.title} is already installed`);
      continue; // dependency already satisfied
    }
    if (pack.has(want.projectId)) {
      if (want.reason === 'requested') blockers.push('That mod is already part of the performance pack for this profile (see the Pack tab)');
      continue;
    }
    planned.add(want.projectId);

    const project = await getProject(want.projectId).catch(() => null);
    const title = project?.title ?? want.projectId;
    let version: ModrinthVersion | undefined;
    if (want.versionId) {
      const v = await getVersion(want.versionId).catch(() => undefined);
      if (v && v.project_id === want.projectId && v.loaders?.includes(ctx.loader) && v.game_versions?.includes(ctx.gameVersion)) version = v;
      else blockers.push(`That version of ${title} doesn't list support for ${ctx.loaderName} ${ctx.gameVersion}`);
    } else {
      version = chooseModVersion(await projectVersionsFor(want.projectId, ctx.loader, ctx.gameVersion), settings.allowPrereleaseMods);
      if (!version) {
        blockers.push(
          want.reason === 'dependency'
            ? `${title}, required by ${want.requiredBy}, has no ${ctx.loaderName} build for Minecraft ${ctx.gameVersion}`
            : `${title} has no ${settings.allowPrereleaseMods ? '' : 'stable or beta '}${ctx.loaderName} build for Minecraft ${ctx.gameVersion}`,
        );
      }
    }
    if (!version) continue;
    if (isUpdate && want.replaces && version.id === want.replaces.versionId) {
      planned.delete(want.projectId);
      continue; // already the newest allowed version
    }

    const file = version.files.find((f) => f.primary) ?? version.files[0];
    let fileName: string;
    try {
      if (!file) throw new Error('has no downloadable file');
      fileName = validateFile(file);
      if (!file.hashes.sha512) throw new Error('has no SHA-512 checksum');
    } catch (err) {
      blockers.push(`${title} ${(err as Error).message}`);
      continue;
    }
    const onDisk = diskName({ file: fileName, enabled: want.replaces?.enabled ?? true });
    if (fileName !== want.replaces?.file && fs.existsSync(path.join(ctx.modsDir, onDisk))) blockers.push(`A file named ${onDisk} is already in the mods folder`);
    if (version.version_type !== 'release') warnings.push(`${title} ${version.version_number} is a ${version.version_type} build`);

    const deps = (version.dependencies ?? []).filter((d) => d.dependency_type === 'required' && d.project_id && /^[A-Za-z0-9]{8}$/.test(d.project_id));
    const incompatible = (version.dependencies ?? []).filter((d) => d.dependency_type === 'incompatible' && d.project_id).map((d) => d.project_id!);
    for (const other of incompatible) {
      const clash = installed.get(other)?.title ?? (pack.has(other) ? 'a performance pack mod' : planned.has(other) ? (steps.find((s) => s.version.project_id === other)?.item.title ?? other) : null);
      if (clash) warnings.push(`${title} declares that it is incompatible with ${clash}`);
    }
    for (const m of manifest.mods) if (m.incompatible.includes(want.projectId)) warnings.push(`${m.title} declares that it is incompatible with ${title}`);

    const item: ModPlanItem = {
      projectId: want.projectId,
      title,
      versionNumber: String(version.version_number ?? '').slice(0, 64),
      versionType: version.version_type,
      file: fileName,
      size: file!.size,
      reason: want.reason,
      requiredBy: want.requiredBy,
      replaces: want.replaces ? `${want.replaces.versionNumber}` : null,
    };
    steps.push({ item, version, file: file!, replaces: want.replaces, dependencies: deps.map((d) => d.project_id!), incompatible, icon: project?.icon ?? null });
    for (const d of deps) queue.push({ projectId: d.project_id!, versionId: d.version_id && /^[A-Za-z0-9]{8}$/.test(d.version_id) ? d.version_id : undefined, reason: 'dependency', requiredBy: title, replaces: null });
  }

  for (const [id, p] of plans) if (Date.now() - p.createdAt > PLAN_TTL_MS) plans.delete(id);
  const plan: ModPlan = { id: newId(), items: steps.map((s) => s.item), totalSize: steps.reduce((n, s) => n + s.item.size, 0), warnings: [...new Set(warnings)], blockers: [...new Set(blockers)] };
  plans.set(plan.id, { plan, profileId: profile.id, gameDir: ctx.gameDir, createdAt: Date.now(), steps });
  return plan;
}

/** Attaches a follow-up action to a plan; it runs only if the plan applies successfully. */
export function setPlanFollowUp(planId: string, action: () => void) {
  const stored = plans.get(planId);
  if (stored) stored.afterApply = action;
}

/** Marks mods of a plan to be installed turned off, as they were in an imported list. */
export function setPlanDisabled(planId: string, projectIds: ReadonlySet<string>) {
  const stored = plans.get(planId);
  if (!stored) return;
  stored.disabled = projectIds;
  const modsDir = path.join(stored.gameDir, 'mods');
  for (const { item } of stored.steps) {
    const file = diskName({ file: item.file, enabled: false });
    if (projectIds.has(item.projectId) && fs.existsSync(path.join(modsDir, file))) stored.plan.blockers.push(`A file named ${file} is already in the mods folder`);
  }
}

export async function planUpdates(settings: Settings, profile: InstallProfile, projectIds: string[]): Promise<ModPlan> {
  const manifest = await readManifest(contextFor(profile));
  const wants: Want[] = manifest.mods
    .filter((m) => projectIds.includes(m.projectId))
    .map((m) => ({ projectId: m.projectId, reason: 'update', requiredBy: null, replaces: m }));
  return createPlan(settings, profile, wants);
}

// ── Applying changes ──────────────────────────────────────────────────────────

export type Downloader = (tasks: DownloadTask[], opts: { signal?: AbortSignal; onProgress: (done: number, total: number) => void }) => Promise<void>;
const defaultDownloader: Downloader = (tasks, opts) => downloadAll(tasks, { concurrency: 4, ...opts });

export async function applyPlan(profile: InstallProfile, planId: string, { onProgress, signal, download = defaultDownloader }: { onProgress: ProgressFn; signal?: AbortSignal; download?: Downloader }): Promise<void> {
  const stored = plans.get(planId);
  if (!stored || Date.now() - stored.createdAt > PLAN_TTL_MS) throw new Error('That install plan expired; please review it again');
  const ctx = contextFor(profile);
  if (stored.profileId !== profile.id || stored.gameDir !== ctx.gameDir) throw new Error('The selected profile changed; please review the install again');
  if (stored.plan.blockers.length) throw new Error(stored.plan.blockers[0]);
  plans.delete(planId);
  // An update keeps a turned-off mod turned off.
  const isEnabled = (s: StoredPlan['steps'][number]) => s.replaces?.enabled ?? !stored.disabled?.has(s.item.projectId);
  const target = (s: StoredPlan['steps'][number]) => safeJoin(ctx.modsDir, diskName({ file: s.item.file, enabled: isEnabled(s) }));

  const manifestBefore = await readManifest(ctx);
  const changeId = newId();
  const removed: HistoryItem['removed'] = [];
  const added: string[] = [];
  await fsp.mkdir(ctx.modsDir, { recursive: true });
  try {
    // Replaced jars go to this change's trash first (undo restores them; a failure rolls them back).
    for (const s of stored.steps) if (s.replaces) removed.push(await trashFile(ctx, changeId, diskName(s.replaces)));
    const tasks = stored.steps.map((s) => ({ url: s.file.url, dest: target(s), sha512: s.file.hashes.sha512, size: s.file.size }));
    await download(tasks, { signal, onProgress: (done, total) => onProgress({ stage: 'Downloading mods', done, total, phase: 'mods' }) });
    added.push(...stored.steps.map((s) => s.item.file));
  } catch (err) {
    for (const s of stored.steps) await fsp.rm(target(s), { force: true }).catch(() => {});
    for (const r of removed) await fsp.rename(safeJoin(ctx.gameDir, ...r.trash.split(/[\\/]/)), safeJoin(ctx.modsDir, safeFileName(r.file))).catch(() => {});
    await fsp.rm(trashDir(ctx, changeId), { recursive: true, force: true });
    throw signal?.aborted ? new Error('Cancelled; no changes were made') : err;
  }

  const replacedIds = new Set(stored.steps.filter((s) => s.replaces).map((s) => s.item.projectId));
  const mods = manifestBefore.mods.filter((m) => !replacedIds.has(m.projectId));
  for (const s of stored.steps) {
    const previous = s.replaces;
    mods.push({
      projectId: s.item.projectId,
      versionId: s.version.id,
      title: s.item.title,
      versionNumber: s.item.versionNumber,
      versionType: s.item.versionType,
      file: s.item.file,
      sha512: s.file.hashes.sha512!,
      size: s.file.size,
      icon: s.icon,
      enabled: isEnabled(s),
      dependency: previous ? previous.dependency : s.item.reason === 'dependency',
      dependencies: s.dependencies,
      incompatible: s.incompatible,
      installedAt: Date.now(),
    });
  }
  await writeManifest(ctx, { version: 1, mods });
  const requested = stored.steps.filter((s) => s.item.reason !== 'dependency');
  const label =
    requested[0]?.item.reason === 'update'
      ? `Updated ${requested.length === 1 ? requested[0].item.title : `${requested.length} mods`}`
      : `Installed ${requested[0]?.item.title ?? 'mods'}${stored.steps.length > requested.length ? ` + ${stored.steps.length - requested.length} dependenc${stored.steps.length - requested.length === 1 ? 'y' : 'ies'}` : ''}`;
  await pushHistory(ctx, { id: changeId, at: Date.now(), label, added, removed, renamed: [], manifestBefore });
  stored.afterApply?.();
}

export async function removeMod(profile: InstallProfile, key: ModKey): Promise<void> {
  const ctx = contextFor(profile);
  const manifestBefore = await readManifest(ctx);
  const changeId = newId();
  let label: string;
  let mods = manifestBefore.mods;
  const removed: HistoryItem['removed'] = [];
  if (key.kind === 'modrinth') {
    const entry = mods.find((m) => m.projectId === key.projectId);
    if (!entry) throw new Error('That mod is not installed in this profile');
    removed.push(await trashFile(ctx, changeId, diskName(entry)));
    mods = mods.filter((m) => m.projectId !== key.projectId);
    label = `Removed ${entry.title}`;
  } else {
    const file = safeFileName(key.file);
    const onDisk = [file, `${file}.disabled`].find((n) => fs.existsSync(path.join(ctx.modsDir, n)));
    if (!onDisk || !/\.jar$/i.test(file)) throw new Error('That file is not in the mods folder');
    removed.push(await trashFile(ctx, changeId, onDisk));
    label = `Removed ${file}`;
  }
  await writeManifest(ctx, { version: 1, mods });
  await pushHistory(ctx, { id: changeId, at: Date.now(), label, added: [], removed, renamed: [], manifestBefore });
}

export async function setModEnabled(profile: InstallProfile, key: ModKey, enabled: boolean): Promise<void> {
  const ctx = contextFor(profile);
  const manifestBefore = await readManifest(ctx);
  const changeId = newId();
  let from: string;
  let to: string;
  let title: string;
  let mods = manifestBefore.mods;
  if (key.kind === 'modrinth') {
    const entry = mods.find((m) => m.projectId === key.projectId);
    if (!entry) throw new Error('That mod is not installed in this profile');
    if (entry.enabled === enabled) return;
    from = diskName(entry);
    to = diskName({ ...entry, enabled });
    title = entry.title;
    mods = mods.map((m) => (m.projectId === key.projectId ? { ...m, enabled } : m));
  } else {
    const file = safeFileName(key.file);
    if (!/\.jar$/i.test(file)) throw new Error('Only .jar files can be toggled');
    from = enabled ? `${file}.disabled` : file;
    to = enabled ? file : `${file}.disabled`;
    title = file;
    if (!fs.existsSync(path.join(ctx.modsDir, from))) throw new Error('That file is not in the mods folder');
  }
  await fsp.rename(safeJoin(ctx.modsDir, safeFileName(from)), safeJoin(ctx.modsDir, safeFileName(to)));
  await writeManifest(ctx, { version: 1, mods });
  await pushHistory(ctx, { id: changeId, at: Date.now(), label: `${enabled ? 'Enabled' : 'Disabled'} ${title}`, added: [], removed: [], renamed: [{ from, to }], manifestBefore });
}

export async function modHistory(profile: InstallProfile): Promise<ModHistoryEntry[]> {
  if (unavailableReason(profile)) return [];
  return (await readHistory(contextFor(profile))).map(({ id, at, label }) => ({ id, at, label })).reverse();
}

/** Reverts the most recent change exactly: removes what it added, restores what it removed or renamed. */
export async function undoLast(profile: InstallProfile, id: string): Promise<void> {
  const ctx = contextFor(profile);
  const history = await readHistory(ctx);
  const last = history.at(-1);
  if (!last || last.id !== id) throw new Error('Only the most recent change can be undone');
  for (const name of last.added) await fsp.rm(safeJoin(ctx.modsDir, safeFileName(name)), { force: true });
  for (const name of last.added) await fsp.rm(safeJoin(ctx.modsDir, `${safeFileName(name)}.disabled`), { force: true });
  for (const r of [...last.renamed].reverse()) {
    await fsp.rename(safeJoin(ctx.modsDir, safeFileName(r.to)), safeJoin(ctx.modsDir, safeFileName(r.from))).catch(() => {
      throw new Error(`Couldn't restore ${r.from}; it may have been changed outside the launcher`);
    });
  }
  for (const r of last.removed) {
    await fsp.mkdir(ctx.modsDir, { recursive: true });
    await fsp.rename(safeJoin(ctx.gameDir, ...r.trash.split(/[\\/]/)), safeJoin(ctx.modsDir, safeFileName(r.file)));
  }
  await writeManifest(ctx, last.manifestBefore);
  await fsp.rm(trashDir(ctx, last.id), { recursive: true, force: true });
  await fsp.writeFile(historyPath(ctx), JSON.stringify(history.slice(0, -1), null, 2));
}

// ── Updates ───────────────────────────────────────────────────────────────────

export async function checkUpdates(settings: Settings, profile: InstallProfile): Promise<ModUpdate[]> {
  if (unavailableReason(profile)) return [];
  const ctx = contextFor(profile);
  const manifest = await readManifest(ctx);
  const latest = await latestForHashes(
    manifest.mods.map((m) => m.sha512),
    ctx.loader,
    ctx.gameVersion,
  );
  const updates: ModUpdate[] = [];
  for (const m of manifest.mods) {
    const v = latest[m.sha512];
    if (!v || v.id === m.versionId || v.project_id !== m.projectId) continue;
    // Respect the stability setting: don't offer a beta/alpha over a stable install unless allowed.
    if (v.version_type !== 'release' && !settings.allowPrereleaseMods && m.versionType === 'release') continue;
    updates.push({ projectId: m.projectId, title: m.title, current: m.versionNumber, latest: String(v.version_number ?? '').slice(0, 64), latestType: v.version_type });
  }
  return updates;
}
