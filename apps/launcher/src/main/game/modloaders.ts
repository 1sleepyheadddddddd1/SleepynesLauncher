import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { paths } from '../paths';
import { fetchJson, downloadFile, USER_AGENT, assertHttps } from '../net/http';
import { safeJoin } from '../security/safe-path';
import { readZipEntry } from '../security/safe-extract';
import type { Library, LogFn, ProgressFn } from './types';

export type ForgeLike = 'forge' | 'neoforge';

const NEOFORGE_VERSIONS = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge';
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const CACHE_MS = 30 * 60_000;

// "1.21.1" -> [1, 21, 1]; "26.3" -> [26, 3, 0]. Non-release ids (snapshots) -> null.
export function parseMc(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}
const atLeast = (v: [number, number, number], min: [number, number, number]) => {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i]! > min[i]!;
  return true;
};

/**
 * NeoForge encodes the Minecraft version in its own: 1.21.1 -> 21.1.x, 1.20.4 -> 20.4.x, and for
 * year-based releases 26.3 -> 26.3.0.x. NeoForge starts at 1.20.2 (1.20.1 was still "Forge").
 */
export function neoforgePrefix(mc: string): string | null {
  const v = parseMc(mc);
  if (!v) return null;
  if (v[0] === 1) return atLeast(v, [1, 20, 2]) ? `${v[1]}.${v[2]}.` : null;
  return `${v[0]}.${v[1]}.${v[2]}.`;
}

const compareDotted = (a: string, b: string) => {
  const pa = a.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : 0));
  const pb = b.split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : 0));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
};

/** Newest stable NeoForge for a Minecraft version, falling back to its newest beta. */
export function pickNeoforge(versions: string[], mc: string): string | null {
  const prefix = neoforgePrefix(mc);
  if (!prefix) return null;
  const matching = versions.filter((v) => v.startsWith(prefix) && /^[\w.+-]+$/.test(v)).sort(compareDotted);
  const stable = matching.filter((v) => !v.includes('-'));
  return stable.at(-1) ?? matching.at(-1) ?? null;
}

/** Forge's own recommended build for a Minecraft version, else its latest. Installer support starts at 1.17. */
export function pickForge(promos: Record<string, string>, mc: string): string | null {
  const v = parseMc(mc);
  if (!v || (v[0] === 1 && !atLeast(v, [1, 17, 0]))) return null;
  const build = promos[`${mc}-recommended`] ?? promos[`${mc}-latest`];
  return build && /^[\w.+-]+$/.test(build) ? build : null;
}

let neoCache: { at: number; versions: Promise<string[]> } | undefined;
let forgeCache: { at: number; promos: Promise<Record<string, string>> } | undefined;
const neoforgeVersions = () => {
  if (!neoCache || Date.now() - neoCache.at > CACHE_MS) {
    neoCache = { at: Date.now(), versions: fetchJson<{ versions: string[] }>(NEOFORGE_VERSIONS).then((r) => r.versions ?? []) };
    neoCache.versions.catch(() => (neoCache = undefined));
  }
  return neoCache.versions;
};
const forgePromos = () => {
  if (!forgeCache || Date.now() - forgeCache.at > CACHE_MS) {
    forgeCache = { at: Date.now(), promos: fetchJson<{ promos: Record<string, string> }>(FORGE_PROMOS).then((r) => r.promos ?? {}) };
    forgeCache.promos.catch(() => (forgeCache = undefined));
  }
  return forgeCache.promos;
};

/** The build to use for a Minecraft version; null if the loader has none. Throws when the lookup itself fails. */
const lookupBuild = async (loader: ForgeLike, gameVersion: string) =>
  loader === 'forge' ? pickForge(await forgePromos(), gameVersion) : pickNeoforge(await neoforgeVersions(), gameVersion);

/** The builds the loader picker offers. Offline, that's the newest installed one (null if there is none). */
export async function loaderVersions(gameVersion: string): Promise<{ forge: string | null; neoforge: string | null }> {
  const find = (loader: ForgeLike) => lookupBuild(loader, gameVersion).catch(async () => (await newestInstalled(loader, gameVersion))?.build ?? null);
  const [forge, neoforge] = await Promise.all([find('forge'), find('neoforge')]);
  return { forge, neoforge };
}

function installerUrl(loader: ForgeLike, gameVersion: string, build: string): string {
  return loader === 'neoforge'
    ? `${NEOFORGE_MAVEN}/${build}/neoforge-${build}-installer.jar`
    : `${FORGE_MAVEN}/${gameVersion}-${build}/forge-${gameVersion}-${build}-installer.jar`;
}

// The checksum comes from the same official maven as the installer: it proves the download is intact,
// not who published it. Both mavens are HTTPS-only.
async function fetchSha1(url: string): Promise<string | undefined> {
  assertHttps(url);
  const res = await fetch(`${url}.sha1`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const text = res?.ok ? (await res.text()).trim().slice(0, 40).toLowerCase() : '';
  return /^[0-9a-f]{40}$/.test(text) ? text : undefined;
}

const LibraryShape = z.object({
  name: z.string().regex(/^[\w.-]+:[\w.-]+:[\w.+-]+(:[\w.-]+)?(@[a-z0-9]+)?$/),
  downloads: z
    .object({
      artifact: z
        .object({
          path: z.string().regex(/^[\w./+-]+$/),
          url: z.union([z.literal(''), z.string().startsWith('https://')]),
          sha1: z.string().regex(/^[0-9a-f]{40}$/).optional(),
          size: z.number().int().nonnegative().optional(),
        })
        .optional(),
    })
    .optional(),
});
const ArgShape = z.union([z.string(), z.object({ rules: z.array(z.any()).optional(), value: z.union([z.string(), z.array(z.string())]) })]);
// Shape check for the version JSON the installer writes; library paths are additionally contained by safeJoin.
const ForgeProfile = z.object({
  id: z.string().regex(/^[\w.+-]{1,96}$/),
  mainClass: z.string().regex(/^[\w.$]+$/),
  libraries: z.array(LibraryShape),
  arguments: z.object({ game: z.array(ArgShape).optional(), jvm: z.array(ArgShape).optional() }).optional(),
});
export type ForgeProfile = z.infer<typeof ForgeProfile> & { libraries: Library[] };

// Written next to the version JSON once the official installer finished: "<loader> <build>".
const MARKER = '.installed-by-sleepynes';
const readProfile = async (id: string) => JSON.parse(await fsp.readFile(safeJoin(paths.versions(), id, `${id}.json`), 'utf8')) as unknown;

/** The newest completely installed build of a loader for a Minecraft version, read from disk only. */
async function newestInstalled(loader: ForgeLike, gameVersion: string): Promise<{ build: string; profile: ForgeProfile } | null> {
  const found: { build: string; profile: ForgeProfile }[] = [];
  for (const id of await fsp.readdir(paths.versions()).catch(() => [] as string[])) {
    const marker = await fsp.readFile(path.join(paths.versions(), id, MARKER), 'utf8').catch(() => '');
    const [name, build] = marker.trim().split(' ');
    if (name !== loader || !build) continue;
    const raw = await readProfile(id).catch(() => null);
    const profile = ForgeProfile.safeParse(raw);
    if (profile.success && (raw as { inheritsFrom?: unknown }).inheritsFrom === gameVersion) found.push({ build, profile: profile.data as ForgeProfile });
  }
  return found.sort((a, b) => compareDotted(a.build, b.build)).at(-1) ?? null;
}

async function runInstaller({ java, installer, onLog, signal }: { java: string; installer: string; onLog: LogFn; signal?: AbortSignal }) {
  // The installer expects a launcher folder with launcher_profiles.json; the shared data folder has the same layout.
  const profiles = path.join(paths.root(), 'launcher_profiles.json');
  if (!fs.existsSync(profiles)) await fsp.writeFile(profiles, JSON.stringify({ profiles: {} }));
  // Console java (not javaw) so the installer's output can be captured; argv array, no shell.
  const consoleJava = process.platform === 'win32' && /javaw\.exe$/i.test(java) ? path.join(path.dirname(java), 'java.exe') : java;
  const tail: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(fs.existsSync(consoleJava) ? consoleJava : java, ['-jar', installer, '--installClient', paths.root()], { cwd: path.dirname(installer), windowsHide: true });
    const timer = setTimeout(() => child.kill(), 15 * 60_000);
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      readline.createInterface({ input: stream }).on('line', (line) => {
        tail.push(line);
        if (tail.length > 20) tail.shift();
        if (/^(Downloading|Processor|Extracting|Successfully|ERROR|Exception)/i.test(line.trim())) onLog(`[loader] ${line.trim().slice(0, 300)}`);
      });
    }
    child.once('error', (err) => reject(new Error(`Could not run the installer: ${err.message}`)));
    child.once('exit', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(signal.reason ?? new Error('Launch cancelled'));
      else if (code === 0) resolve();
      else reject(new Error(`The loader installer failed (exit code ${code}). Last output: ${tail.slice(-3).join(' | ').slice(0, 400)}`));
    });
  });
}

/**
 * Installs Forge or NeoForge for a Minecraft version with its official installer (once per build)
 * and returns the loader's version JSON, ready to merge onto the vanilla one.
 */
export async function installForgeLike({ loader, gameVersion, java, onProgress, onLog, signal }: { loader: ForgeLike; gameVersion: string; java: string; onProgress: ProgressFn; onLog: LogFn; signal?: AbortSignal }): Promise<ForgeProfile> {
  const label = loader === 'neoforge' ? 'NeoForge' : 'Forge';
  onProgress({ stage: `Finding ${label}`, done: 0, total: 0, phase: 'prepare' });
  let build: string | null;
  try {
    build = await lookupBuild(loader, gameVersion);
  } catch (err) {
    // Offline (or the loader's site is down): a build that is already installed is all that's needed.
    const installed = await newestInstalled(loader, gameVersion);
    if (!installed) throw new Error(`${label} for Minecraft ${gameVersion} isn't installed yet, and its version list could not be downloaded`, { cause: err });
    onLog(`[loader] Couldn't check for a newer ${label}; using the installed build ${installed.build}`);
    return installed.profile;
  }
  if (!build) throw new Error(`${label} isn't available for Minecraft ${gameVersion}`);

  const url = installerUrl(loader, gameVersion, build);
  const installer = safeJoin(paths.cache(), 'installers', `${loader}-${gameVersion}-${build}-installer.jar`);
  onProgress({ stage: `Downloading ${label} ${build}`, done: 0, total: 0, phase: 'download' });
  await downloadFile({ url, dest: installer, sha1: await fetchSha1(url) }, signal);

  const raw = await readZipEntry(installer, 'version.json');
  if (!raw) throw new Error(`The ${label} installer has no version.json`);
  const { id } = ForgeProfile.pick({ id: true }).parse(JSON.parse(raw.toString('utf8')));
  const versionDir = safeJoin(paths.versions(), id);
  const marker = path.join(versionDir, MARKER);

  if (!fs.existsSync(marker)) {
    onProgress({ stage: `Installing ${label} ${build} (official installer)`, done: 0, total: 0, phase: 'prepare' });
    onLog(`[loader] Running the official ${label} ${build} installer for Minecraft ${gameVersion}`);
    await runInstaller({ java, installer, onLog, signal });
    await fsp.writeFile(marker, `${loader} ${build}\n`);
  }
  return ForgeProfile.parse(await readProfile(id)) as ForgeProfile;
}
