import fsp from 'node:fs/promises';
import path from 'node:path';
import { fetchJson, downloadAll } from '../net/http';
import { safeFileName, safeJoin } from '../security/safe-path';
import type { LogFn, ProgressFn } from '../game/types';

const MODRINTH = 'https://api.modrinth.com/v2';
const MANAGED_FILE = '.launcher-managed.json';
const MAX_MOD_BYTES = 256 * 1024 * 1024;

export interface ModrinthFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: { sha1?: string; sha512?: string };
}
export interface ModrinthVersion {
  id: string;
  project_id: string;
  name?: string;
  version_number?: string;
  version_type: 'release' | 'beta' | 'alpha';
  date_published: string;
  featured: boolean;
  downloads?: number;
  loaders?: string[];
  game_versions?: string[];
  files: ModrinthFile[];
  dependencies?: { project_id: string | null; version_id?: string | null; dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded' }[];
}

/**
 * Required mods that a pack mod's builds need but don't list on Modrinth, by Modrinth project id. Without
 * them Fabric refuses to start the game.
 */
const UNDECLARED_DEPENDENCIES: Record<string, { gameVersions: string[]; requires: string[] }> = {
  // Zoomify 1.1.0 (1.18, 1.18.1) lists nothing; 1.6.0 (1.18.2) lists Cloth Config but not Fabric Language Kotlin.
  w7ThoJFB: { gameVersions: ['1.18', '1.18.1', '1.18.2'], requires: ['Ha28R6CL' /* fabric-language-kotlin */, '9s6osm5g' /* cloth-config */] },
};

async function projectVersions(project: string, gameVersion: string): Promise<ModrinthVersion[]> {
  const query = new URLSearchParams({
    loaders: JSON.stringify(['fabric']),
    game_versions: JSON.stringify([gameVersion]),
  });
  return fetchJson<ModrinthVersion[]>(`${MODRINTH}/project/${encodeURIComponent(project)}/version?${query}`);
}

/**
 * Picks which Modrinth version of a mod to install for this game version (versions arrive newest first).
 * Default policy: newest stable release; if a mod has no release for this game version yet, its newest
 * beta; alphas never. With allowPrerelease the newest build of any type wins. undefined skips the mod.
 */
export function chooseModVersion(versions: ModrinthVersion[], allowPrerelease = false): ModrinthVersion | undefined {
  if (allowPrerelease) return versions[0];
  return versions.find((v) => v.version_type === 'release') ?? versions.find((v) => v.version_type === 'beta');
}

// Only Modrinth's own CDN is accepted for files, and only jars.
export function validateFile(file: ModrinthFile) {
  const host = new URL(file.url).hostname;
  if (new URL(file.url).protocol !== 'https:' || !(host === 'cdn.modrinth.com' || host.endsWith('.modrinth.com'))) {
    throw new Error(`Unexpected download host ${host}`);
  }
  const filename = safeFileName(file.filename);
  if (!filename.toLowerCase().endsWith('.jar')) throw new Error(`Not a jar: ${filename}`);
  if (file.size > MAX_MOD_BYTES) throw new Error(`${filename} is unreasonably large`);
  if (!file.hashes.sha512 && !file.hashes.sha1) throw new Error(`${filename} has no checksum`);
  return filename;
}

// Breadth-first walk over the pack plus each mod's *required* dependencies. `incomplete` means a lookup
// failed (offline, Modrinth down), so a mod missing from the result may still be wanted.
async function resolveMods(projects: string[], gameVersion: string, allowPrerelease: boolean, onLog: LogFn, signal?: AbortSignal, exclude: Set<string> = new Set()) {
  const resolved = new Map<string, { projectId: string; filename: string; url: string; sha512?: string; sha1?: string; size: number }>();
  const queue = [...projects];
  const seen = new Set<string>();
  let incomplete = false;
  while (queue.length) {
    signal?.throwIfAborted();
    const ref = queue.shift()!;
    if (seen.has(ref)) continue;
    seen.add(ref);

    let chosen: ModrinthVersion | undefined;
    try {
      chosen = chooseModVersion(await projectVersions(ref, gameVersion), allowPrerelease);
    } catch (err) {
      if (signal?.aborted) throw err;
      incomplete = true;
      onLog(`[mods] Could not look up "${ref}": ${(err as Error).message}`);
      continue;
    }
    if (!chosen) {
      onLog(`[mods] Skipping "${ref}": no Fabric build for ${gameVersion}`);
      continue;
    }
    if (resolved.has(chosen.project_id)) continue;
    if (exclude.has(chosen.project_id)) {
      onLog(`[mods] ${ref} is installed from the mod browser; the pack leaves it alone`);
      continue;
    }

    const file = chosen.files.find((f) => f.primary) ?? chosen.files[0];
    if (!file) continue;
    try {
      const filename = validateFile(file);
      resolved.set(chosen.project_id, { projectId: chosen.project_id, filename, url: file.url, sha512: file.hashes.sha512, sha1: file.hashes.sha1, size: file.size });
    } catch (err) {
      onLog(`[mods] Skipping "${ref}": ${(err as Error).message}`);
      continue;
    }
    for (const dep of chosen.dependencies ?? []) {
      if (dep.dependency_type === 'required' && dep.project_id && !resolved.has(dep.project_id)) queue.push(dep.project_id);
    }
    const undeclared = UNDECLARED_DEPENDENCIES[chosen.project_id];
    if (undeclared?.gameVersions.includes(gameVersion)) queue.push(...undeclared.requires);
  }
  return { mods: [...resolved.values()], incomplete };
}

interface ManagedManifest {
  slugs: string[];
  files: string[];
  /** Which Modrinth project each file came from, and the version they are for (absent in older manifests). */
  projects?: Record<string, string>;
  gameVersion?: string;
}

// The manifest started as a bare array of file names; newer ones also record which pack slugs produced them.
async function readManifest(file: string): Promise<ManagedManifest> {
  const raw: unknown = await fsp.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  if (Array.isArray(raw)) return { slugs: [], files: strings(raw) };
  if (raw && typeof raw === 'object') {
    const { slugs, files, projects, gameVersion } = raw as Partial<ManagedManifest>;
    return { slugs: strings(slugs), files: strings(files), projects: projects && typeof projects === 'object' ? projects : undefined, gameVersion };
  }
  return { slugs: [], files: [] };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

// Installs the enabled pack into <instance>/mods. Only jars this launcher put there are ever removed,
// so mods the player dropped in by hand survive.
export async function syncMods({ gameVersion, modsDir, slugs, allowPrerelease = false, checkForUpdates = true, excludeProjects = new Set<string>(), onProgress, onLog, signal }: { gameVersion: string; modsDir: string; slugs: string[]; allowPrerelease?: boolean; checkForUpdates?: boolean; excludeProjects?: Set<string>; onProgress: ProgressFn; onLog: LogFn; signal?: AbortSignal }) {
  onProgress({ stage: 'Resolving mods', done: 0, total: 0, phase: 'mods' });
  await fsp.mkdir(modsDir, { recursive: true });
  const manifestPath = path.join(modsDir, MANAGED_FILE);
  const previous = await readManifest(manifestPath);

  // With update checks off, keep the installed jars as long as the chosen pack hasn't changed.
  if (!checkForUpdates && previous.files.length > 0 && sameSet(previous.slugs, slugs)) {
    const present = await Promise.all(previous.files.map((f) => fsp.stat(safeJoin(modsDir, safeFileName(f))).then(() => true, () => false)));
    if (present.every(Boolean)) {
      onLog(`[mods] Update checks are off; using the ${previous.files.length} installed mods`);
      return;
    }
  }

  const { mods, incomplete } = await resolveMods(slugs, gameVersion, allowPrerelease, onLog, signal, excludeProjects);
  if (mods.length === 0) {
    onLog('[mods] Modrinth unreachable or nothing resolved; launching with the mods already installed');
    return;
  }

  const wanted = new Set(mods.map((m) => m.filename));
  await downloadAll(
    mods.map((m) => ({ url: m.url, dest: safeJoin(modsDir, m.filename), sha512: m.sha512, sha1: m.sha512 ? undefined : m.sha1, size: m.size })),
    { concurrency: 6, signal, onProgress: (done, total) => onProgress({ stage: 'Downloading mods', done, total, phase: 'mods' }) },
  );

  // Old jars go only once their replacements are on disk. After a failed lookup, a jar is kept unless it is
  // known to be replaced, installed from the browser instead, or built for another Minecraft version.
  const settled = new Set([...mods.map((m) => m.projectId), ...excludeProjects]);
  const otherVersion = previous.gameVersion !== undefined && previous.gameVersion !== gameVersion;
  const kept: string[] = [];
  for (const name of previous.files) {
    if (wanted.has(name)) continue;
    if (incomplete && !otherVersion && !settled.has(previous.projects?.[name] ?? '')) {
      kept.push(name);
      continue;
    }
    try {
      await fsp.rm(safeJoin(modsDir, safeFileName(name)), { force: true });
    } catch {
      // a hand-edited manifest entry that isn't a plain file name is ignored, never followed
    }
  }
  if (kept.length) onLog(`[mods] Some lookups failed; keeping ${kept.join(', ')}`);

  const projects = Object.fromEntries([...kept.flatMap((f) => (previous.projects?.[f] ? [[f, previous.projects[f]]] : [])), ...mods.map((m) => [m.filename, m.projectId])]) as Record<string, string>;
  // No slugs after a failed lookup: the pack isn't complete, so the next launch checks again even with update checks off.
  const manifest: ManagedManifest = { slugs: incomplete ? [] : [...slugs], files: [...wanted, ...kept], projects, gameVersion };
  await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  onLog(`[mods] ${mods.length} mods ready: ${[...wanted].join(', ')}`);
}

// Icons + download counts for the Mods page tiles; one batched request, cached for the session.
let projectInfoCache: Promise<Record<string, { id?: string; icon?: string; downloads?: number }>> | undefined;
export function projectInfo(slugs: string[]) {
  projectInfoCache ??= fetchJson<{ id: string; slug: string; icon_url: string | null; downloads: number }[]>(`${MODRINTH}/projects?ids=${encodeURIComponent(JSON.stringify(slugs))}`)
    .then((projects) =>
      Object.fromEntries(
        projects.map((p) => [p.slug, { id: /^[A-Za-z0-9]{8}$/.test(p.id) ? p.id : undefined, icon: p.icon_url?.startsWith('https://cdn.modrinth.com/') ? p.icon_url : undefined, downloads: p.downloads }]),
      ),
    )
    .catch(() => {
      projectInfoCache = undefined;
      return {};
    });
  return projectInfoCache;
}
