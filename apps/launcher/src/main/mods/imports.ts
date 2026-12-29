import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { InstallProfile, JarImportReview, ModPlan, ModpackReview, Settings } from '@sleepynes/shared';
import { MOD_PACK, packModIds } from '../config';
import { fetchJson, downloadAll, hashFile } from '../net/http';
import { safeExtract, readZipEntry } from '../security/safe-extract';
import { safeFileName, safeJoin } from '../security/safe-path';
import type { ProgressFn } from '../game/types';
import { MODRINTH_API, cdnUrl, getProject } from './modrinth';
import { readJarMeta, providedIds, type JarMeta } from './jarmeta';
import type { ModrinthVersion } from './modpack';
import { contextFor, createPlan, newId, pushHistory, readManifest, setPlanDisabled, setPlanFollowUp, writeManifest, type ManifestEntry } from './manager';

const MAX_JAR_BYTES = 256 * 1024 * 1024;
const REVIEW_TTL_MS = 10 * 60_000;
const LOADER_NAME: Record<string, string> = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge', vanilla: 'Vanilla' };

/** Modrinth's record for an exact file, by SHA-512 (null if Modrinth doesn't host it). */
async function identifyFile(sha512: string): Promise<ModrinthVersion | null> {
  return fetchJson<ModrinthVersion>(`${MODRINTH_API}/version_file/${sha512}?algorithm=sha512`).catch(() => null);
}

function entryFrom(version: ModrinthVersion, title: string, icon: string | null, file: string, sha512: string, size: number): ManifestEntry {
  return {
    projectId: version.project_id,
    versionId: version.id,
    title: title.slice(0, 128),
    versionNumber: String(version.version_number ?? '').slice(0, 64),
    versionType: version.version_type,
    file,
    sha512,
    size,
    icon,
    enabled: true,
    dependency: false,
    dependencies: (version.dependencies ?? []).filter((d) => d.dependency_type === 'required' && d.project_id).map((d) => d.project_id!),
    incompatible: (version.dependencies ?? []).filter((d) => d.dependency_type === 'incompatible' && d.project_id).map((d) => d.project_id!),
    installedAt: Date.now(),
  };
}

// ── Importing a jar from disk ─────────────────────────────────────────────────

interface JarReviewState {
  review: JarImportReview;
  source: string;
  profileId: string;
  gameDir: string;
  sha512: string;
  version: ModrinthVersion | null;
  title: string | null;
  icon: string | null;
  createdAt: number;
}
const jarReviews = new Map<string, JarReviewState>();

/**
 * Inspects a jar the user chose: file type and size, its own mod metadata, loader fit for this profile,
 * duplicates, declared dependencies that nothing in the folder provides, and whether Modrinth knows the
 * exact file. Nothing is copied yet. The jar is read as a ZIP, never executed.
 */
export async function reviewJar(profile: InstallProfile, source: string, identify = identifyFile): Promise<JarImportReview> {
  const ctx = contextFor(profile);
  const warnings: string[] = [];
  const blockers: string[] = [];
  const file = path.basename(source);
  const st = await fsp.stat(source);
  let meta: JarMeta | null = null;
  let sha512 = '';
  let version: ModrinthVersion | null = null;
  let title: string | null = null;
  let icon: string | null = null;

  const head = Buffer.alloc(4);
  const fd = await fsp.open(source, 'r');
  await fd.read(head, 0, 4, 0).finally(() => fd.close());
  if (!/\.jar$/i.test(file)) blockers.push('Only .jar files can be imported as mods');
  else if (!st.isFile() || st.size === 0) blockers.push('That file is empty or not a regular file');
  else if (st.size > MAX_JAR_BYTES) blockers.push('That file is larger than 256 MB, which is far beyond any normal mod');
  else if (head.readUInt32LE(0) !== 0x04034b50) blockers.push("That file isn't a valid jar (ZIP) archive");
  else {
    try {
      safeFileName(file);
    } catch {
      blockers.push('That file name is not allowed');
    }
    meta = await readJarMeta(source).catch(() => null);
    if (!meta) blockers.push("This jar has no Fabric, Forge or NeoForge mod metadata, so it isn't a mod Minecraft would load");
    else {
      if (meta.loader === 'quilt') blockers.push('This is a Quilt mod; Quilt profiles are not supported');
      else if (meta.loader !== ctx.profile.loader) {
        const hint = meta.loader === 'forge' && ctx.profile.loader === 'neoforge' ? ' Some older Forge mods load on NeoForge, many do not.' : ' It will most likely not load.';
        warnings.push(`This mod is built for ${LOADER_NAME[meta.loader]}, but the profile uses ${LOADER_NAME[ctx.profile.loader]}.${hint}`);
      }
      const provided = await providedIds(ctx.modsDir);
      const existing = provided.get(meta.id.toLowerCase());
      if (existing) warnings.push(`${meta.name} (${meta.id}) already seems to be installed as ${existing}; two copies usually crash the game`);
      const fromPack = new Set(packModIds(ctx.profile)); // synced at the next launch
      const missing = meta.requires.filter((d) => !provided.has(d.toLowerCase()) && !fromPack.has(d.toLowerCase()) && !(ctx.profile.loader === 'fabric' && d === 'fabric'));
      if (missing.length) warnings.push(`It declares required dependencies that aren't in this profile: ${missing.slice(0, 8).join(', ')}`);
    }
    if (fs.existsSync(path.join(ctx.modsDir, file)) || fs.existsSync(path.join(ctx.modsDir, `${file}.disabled`))) blockers.push(`A file named ${file} is already in the mods folder`);

    sha512 = await hashFile(source, 'sha512');
    version = await identify(sha512);
    if (version && /^[A-Za-z0-9]{8}$/.test(version.project_id)) {
      const project = await getProject(version.project_id).catch(() => null);
      title = project?.title ?? null;
      icon = project?.icon ?? null;
      if (!version.game_versions?.includes(ctx.gameVersion)) warnings.push(`Modrinth lists this file for Minecraft ${(version.game_versions ?? []).slice(-3).join(', ')}, not ${ctx.gameVersion}`);
      if ((await readManifest(ctx)).mods.some((m) => m.projectId === version!.project_id)) blockers.push(`${title ?? 'This mod'} is already installed from the mod browser`);
    } else {
      version = null;
      warnings.push("Modrinth doesn't recognise this exact file, so its origin can't be confirmed and it won't get update checks");
    }
  }

  for (const [id, r] of jarReviews) if (Date.now() - r.createdAt > REVIEW_TTL_MS) jarReviews.delete(id);
  const review: JarImportReview = {
    id: newId(),
    file,
    size: st.size,
    meta: meta ? { loader: meta.loader, id: meta.id, name: meta.name, version: meta.version } : null,
    identified: version ? { title: title ?? meta?.name ?? file, versionNumber: String(version.version_number ?? '').slice(0, 64) } : null,
    warnings,
    blockers,
  };
  jarReviews.set(review.id, { review, source, profileId: profile.id, gameDir: ctx.gameDir, sha512, version, title, icon, createdAt: Date.now() });
  return review;
}

/** Copies a reviewed jar into the profile's mods folder (undoable). The source file is left untouched. */
export async function confirmJar(profile: InstallProfile, reviewId: string): Promise<void> {
  const state = jarReviews.get(reviewId);
  if (!state || Date.now() - state.createdAt > REVIEW_TTL_MS) throw new Error('That import review expired; please pick the file again');
  const ctx = contextFor(profile);
  if (state.profileId !== profile.id || state.gameDir !== ctx.gameDir) throw new Error('The selected profile changed; please import again');
  if (state.review.blockers.length) throw new Error(state.review.blockers[0]);
  jarReviews.delete(reviewId);
  // The file must still be exactly what was reviewed.
  if ((await hashFile(state.source, 'sha512')) !== state.sha512) throw new Error('The file changed after it was reviewed; please import it again');

  const name = safeFileName(state.review.file);
  const manifestBefore = await readManifest(ctx);
  await fsp.mkdir(ctx.modsDir, { recursive: true });
  await fsp.copyFile(state.source, safeJoin(ctx.modsDir, name), fs.constants.COPYFILE_EXCL);
  if (state.version) {
    await writeManifest(ctx, { version: 1, mods: [...manifestBefore.mods, entryFrom(state.version, state.title ?? name, state.icon, name, state.sha512, state.review.size)] });
  }
  await pushHistory(ctx, { id: newId(), at: Date.now(), label: `Imported ${state.title ?? state.review.meta?.name ?? name}`, added: [name], removed: [], renamed: [], manifestBefore });
}

// ── Mod list export / import ──────────────────────────────────────────────────

export const ModListFile = z.object({
  format: z.literal('sleepynes-mod-list'),
  version: z.literal(1),
  name: z.string().max(64),
  gameVersion: z.string().max(64),
  loader: z.enum(['vanilla', 'fabric', 'forge', 'neoforge']),
  pack: z.record(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), z.boolean()).optional(),
  mods: z
    .array(z.object({ projectId: z.string().regex(/^[A-Za-z0-9]{8}$/), versionId: z.string().regex(/^[A-Za-z0-9]{8}$/), title: z.string().max(128), enabled: z.boolean() }))
    .max(500),
  manual: z.array(z.string().max(255)).max(500).optional(),
});
export type ModListFile = z.infer<typeof ModListFile>;

/** Builds the shareable list for a profile: Modrinth ids and versions, pack choices, names of hand-added jars. */
export async function buildModList(profile: InstallProfile, manualFiles: string[]): Promise<ModListFile> {
  const ctx = contextFor(profile);
  const manifest = await readManifest(ctx);
  return {
    format: 'sleepynes-mod-list',
    version: 1,
    name: profile.name,
    gameVersion: ctx.gameVersion,
    loader: profile.loader,
    pack: profile.loader === 'fabric' ? Object.fromEntries(MOD_PACK.filter((m) => !m.locked).map((m) => [m.slug, profile.mods[m.slug] ?? m.enabled])) : undefined,
    mods: manifest.mods.filter((m) => !m.dependency).map((m) => ({ projectId: m.projectId, versionId: m.versionId, title: m.title, enabled: m.enabled })),
    manual: manualFiles,
  };
}

/**
 * Turns an imported list into a normal install plan (reviewed like any other install). Exact versions are
 * kept when they fit this profile; otherwise the newest compatible build is planned and the user is told.
 */
export async function planFromModList(settings: Settings, profile: InstallProfile, raw: string, applyPack: (mods: Record<string, boolean>) => void): Promise<ModPlan> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("That file isn't a SleepynesLauncher mod list");
  }
  const parsed = ModListFile.safeParse(json);
  if (!parsed.success) throw new Error("That file isn't a valid SleepynesLauncher mod list");
  const list = parsed.data;
  const ctx = contextFor(profile);
  const sameTarget = list.gameVersion === ctx.gameVersion && list.loader === profile.loader;
  const plan = await createPlan(
    settings,
    profile,
    list.mods.map((m) => ({ projectId: m.projectId, versionId: sameTarget ? m.versionId : undefined, reason: 'requested', requiredBy: null, replaces: null })),
  );
  if (!sameTarget) plan.warnings.unshift(`This list was made for ${LOADER_NAME[list.loader]} ${list.gameVersion}; the newest compatible builds for ${LOADER_NAME[profile.loader]} ${ctx.gameVersion} were chosen instead`);
  if (list.manual?.length) plan.warnings.push(`The list mentions ${list.manual.length} hand-added jar(s) that can't be downloaded automatically: ${list.manual.slice(0, 5).join(', ')}`);
  // Installed mods are skipped by the planner as "already installed"; that's not a reason to block the rest.
  plan.blockers = plan.blockers.filter((b) => !/already installed|already part of the performance pack/.test(b));
  const off = new Set(list.mods.filter((m) => !m.enabled).map((m) => m.projectId));
  const offTitles = plan.items.filter((i) => off.has(i.projectId)).map((i) => i.title);
  if (offTitles.length) {
    setPlanDisabled(plan.id, off);
    plan.warnings.push(`Installed but turned off, as in the list: ${offTitles.join(', ')}`);
  }
  if (list.pack && profile.loader === 'fabric') {
    const pack = list.pack;
    setPlanFollowUp(plan.id, () => applyPack(pack));
    plan.warnings.push('Performance pack choices from the list will be applied too');
  }
  return plan;
}

// ── Modrinth modpacks (.mrpack) ───────────────────────────────────────────────

// Hosts the .mrpack format allows for file downloads.
const MRPACK_HOSTS = /^https:\/\/(cdn\.modrinth\.com|github\.com|raw\.githubusercontent\.com|gitlab\.com)\//;
const RelPath = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => !p.startsWith('/') && !/^[a-zA-Z]:/.test(p) && !p.includes('\\') && !p.split('/').some((s) => s === '..' || s === '.' || s === ''), 'Unsafe path');

export const MrpackIndex = z.object({
  formatVersion: z.literal(1),
  game: z.literal('minecraft'),
  versionId: z.string().max(64),
  name: z.string().min(1).max(64),
  summary: z.string().max(500).optional(),
  files: z
    .array(
      z.object({
        path: RelPath,
        hashes: z.object({ sha1: z.string().regex(/^[0-9a-f]{40}$/), sha512: z.string().regex(/^[0-9a-f]{128}$/) }),
        env: z.object({ client: z.enum(['required', 'optional', 'unsupported']), server: z.enum(['required', 'optional', 'unsupported']) }).optional(),
        downloads: z.array(z.string().url()).min(1).max(10),
        fileSize: z.number().int().nonnegative().max(512 * 1024 * 1024),
      }),
    )
    .max(2000),
  dependencies: z.record(z.string(), z.string().max(64)),
});
export type MrpackIndex = z.infer<typeof MrpackIndex>;

/** Validates a modpack index and works out what installing it means. Pure: no network, no writes. */
export function analyseMrpack(index: unknown): { pack: MrpackIndex; review: Omit<ModpackReview, 'id' | 'overrides'> } {
  const parsed = MrpackIndex.safeParse(index);
  if (!parsed.success) throw new Error("That file isn't a valid Modrinth modpack (its modrinth.index.json didn't pass validation)");
  const pack = parsed.data;
  const warnings: string[] = [];
  const blockers: string[] = [];
  const deps = pack.dependencies;
  const gameVersion = deps.minecraft ?? '';
  if (!/^[0-9A-Za-z][0-9A-Za-z._\- ]{0,63}$/.test(gameVersion)) blockers.push("The modpack doesn't say which Minecraft version it needs");
  let loader: ModpackReview['loader'] = 'vanilla';
  let loaderVersion: string | null = null;
  if (deps['fabric-loader']) [loader, loaderVersion] = ['fabric', deps['fabric-loader']];
  else if (deps.neoforge) [loader, loaderVersion] = ['neoforge', deps.neoforge];
  else if (deps.forge) [loader, loaderVersion] = ['forge', deps.forge];
  if (deps['quilt-loader']) blockers.push('This modpack needs Quilt, which SleepynesLauncher does not support');
  if (loaderVersion) warnings.push(`The pack was made with ${LOADER_NAME[loader]} ${loaderVersion}; the launcher installs the current recommended ${LOADER_NAME[loader]} build, which normally works`);

  const clientFiles = pack.files.filter((f) => f.env?.client !== 'unsupported');
  for (const f of clientFiles) {
    if (!f.downloads.some((u) => MRPACK_HOSTS.test(u))) blockers.push(`${f.path} would be downloaded from a host the modpack format doesn't allow`);
  }
  return {
    pack,
    review: {
      name: pack.name,
      summary: pack.summary ?? '',
      gameVersion,
      loader,
      loaderVersion,
      files: clientFiles.length,
      downloadSize: clientFiles.reduce((n, f) => n + f.fileSize, 0),
      skipped: pack.files.length - clientFiles.length,
      warnings,
      blockers: [...new Set(blockers)].slice(0, 10),
    },
  };
}

interface PackReviewState {
  review: ModpackReview;
  source: string;
  sha512: string;
  pack: MrpackIndex;
  createdAt: number;
}
const packReviews = new Map<string, PackReviewState>();

export async function reviewMrpack(source: string): Promise<ModpackReview> {
  const st = await fsp.stat(source);
  if (!/\.mrpack$/i.test(source) || !st.isFile()) throw new Error('Choose a .mrpack file');
  if (st.size > 1024 * 1024 * 1024) throw new Error('That modpack file is larger than 1 GB');
  const raw = await readZipEntry(source, 'modrinth.index.json', 5 * 1024 * 1024).catch(() => null);
  if (!raw) throw new Error("That file has no modrinth.index.json, so it isn't a Modrinth modpack");
  let json: unknown;
  try {
    json = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error("The modpack's index isn't valid JSON");
  }
  const { pack, review } = analyseMrpack(json);
  const overrides = await countOverrides(source);
  for (const [id, r] of packReviews) if (Date.now() - r.createdAt > REVIEW_TTL_MS) packReviews.delete(id);
  const full: ModpackReview = { id: newId(), ...review, overrides };
  packReviews.set(full.id, { review: full, source, sha512: await hashFile(source, 'sha512'), pack, createdAt: Date.now() });
  return full;
}

async function countOverrides(source: string): Promise<number> {
  const { default: yauzl } = await import('yauzl');
  return new Promise((resolve) => {
    yauzl.open(source, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) return resolve(0);
      let n = 0;
      zip.on('entry', (e: { fileName: string }) => {
        if (/^(client-)?overrides\/.+[^/]$/.test(e.fileName)) n++;
        zip.readEntry();
      });
      zip.on('end', () => resolve(n));
      zip.on('error', () => resolve(n));
      zip.readEntry();
    });
  });
}

/**
 * Installs a reviewed modpack as a brand-new profile: downloads every client file (SHA-512 verified, paths
 * confined to the new profile's folder), applies overrides, and records Modrinth-hosted mods in the
 * manifest so they get update checks. On failure or cancel, the half-created profile and folder are removed.
 */
export async function installMrpack({
  reviewId,
  createProfile,
  removeProfile,
  onProgress,
  signal,
}: {
  reviewId: string;
  createProfile: (name: string, gameVersion: string, loader: ModpackReview['loader']) => InstallProfile;
  removeProfile: (id: string) => void;
  onProgress: ProgressFn;
  signal?: AbortSignal;
}): Promise<InstallProfile> {
  const state = packReviews.get(reviewId);
  if (!state || Date.now() - state.createdAt > REVIEW_TTL_MS) throw new Error('That modpack review expired; please pick the file again');
  if (state.review.blockers.length) throw new Error(state.review.blockers[0]);
  packReviews.delete(reviewId);
  if ((await hashFile(state.source, 'sha512')) !== state.sha512) throw new Error('The modpack file changed after it was reviewed; please pick it again');

  const profile = createProfile(state.review.name.slice(0, 32), state.review.gameVersion, state.review.loader);
  const ctx = contextFor(profile.loader === 'vanilla' ? { ...profile, loader: 'fabric' } : profile);
  try {
    await fsp.mkdir(ctx.gameDir, { recursive: true });
    const files = state.pack.files.filter((f) => f.env?.client !== 'unsupported');
    const tasks = files.map((f) => ({ url: f.downloads.find((u) => MRPACK_HOSTS.test(u))!, dest: safeJoin(ctx.gameDir, ...f.path.split('/')), sha512: f.hashes.sha512, size: f.fileSize }));
    await downloadAll(tasks, { concurrency: 6, signal, onProgress: (done, total) => onProgress({ stage: 'Downloading modpack files', done, total, phase: 'mods' }) });
    signal?.throwIfAborted();
    onProgress({ stage: 'Applying modpack settings', done: 0, total: 0, phase: 'mods' });
    await safeExtract(state.source, ctx.gameDir, { onlyPrefixes: ['overrides/', 'client-overrides/'], maxTotalBytes: 1024 * 1024 * 1024 });

    // Recognise Modrinth-hosted mods so they show up in Installed with update checks.
    const modFiles = files.filter((f) => /^mods\/[^/]+\.jar$/i.test(f.path));
    if (modFiles.length && profile.loader !== 'vanilla') {
      const known = await fetchJson<Record<string, ModrinthVersion>>(`${MODRINTH_API}/version_files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hashes: modFiles.map((f) => f.hashes.sha512), algorithm: 'sha512' }),
      }).catch(() => ({}) as Record<string, ModrinthVersion>);
      const entries: ManifestEntry[] = [];
      for (const f of modFiles) {
        const v = known[f.hashes.sha512];
        if (!v || !/^[A-Za-z0-9]{8}$/.test(v.project_id) || !/^[A-Za-z0-9]{8}$/.test(v.id)) continue;
        const project = await getProject(v.project_id).catch(() => null);
        entries.push(entryFrom(v, project?.title ?? path.basename(f.path), cdnUrl(project?.icon), path.basename(f.path), f.hashes.sha512, f.fileSize));
      }
      await writeManifest(ctx, { version: 1, mods: entries });
    }
    return profile;
  } catch (err) {
    removeProfile(profile.id);
    // The folder was created moments ago by this install, inside the launcher's instances folder.
    if (!profile.gameDir) await fsp.rm(ctx.gameDir, { recursive: true, force: true });
    throw signal?.aborted ? new Error('Cancelled; the modpack was not installed') : err;
  }
}
