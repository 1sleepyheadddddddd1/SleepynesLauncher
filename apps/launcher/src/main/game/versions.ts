import fsp from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { paths } from '../paths';
import { fetchJson, downloadFile } from '../net/http';
import { safeJoin } from '../security/safe-path';
import type { Argument, Library, VersionJson } from './types';

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const FABRIC_META = 'https://meta.fabricmc.net/v2';

interface ManifestEntry {
  id: string;
  type: string;
  url: string;
  sha1: string;
}
interface Manifest {
  latest: { release: string; snapshot: string };
  versions: ManifestEntry[];
}

let manifestCache: Promise<Manifest> | undefined;
function getManifest(): Promise<Manifest> {
  manifestCache ??= fetchJson<Manifest>(MANIFEST_URL).catch((err) => {
    manifestCache = undefined;
    throw err;
  });
  return manifestCache;
}

export async function listPlayableVersions() {
  const [manifest, fabric] = await Promise.all([
    getManifest(),
    fetchJson<{ version: string }[]>(`${FABRIC_META}/versions/game`).catch(() => []),
  ]);
  const fabricSet = new Set(fabric.map((v) => v.version));
  return {
    latest: manifest.latest.release,
    versions: manifest.versions.filter((v) => v.type === 'release').map((v) => ({ id: v.id, fabric: fabricSet.has(v.id) })),
  };
}

const readJson = async <T>(file: string): Promise<T> => JSON.parse(await fsp.readFile(file, 'utf8')) as T;

export async function loadVanillaJson(id: string): Promise<VersionJson> {
  const file = safeJoin(paths.versions(), id, `${id}.json`);
  // When offline, fall back to whatever JSON is already cached on disk. The download itself is
  // SHA-1-verified against Mojang's manifest.
  const entry = await getManifest()
    .then((m) => m.versions.find((v) => v.id === id))
    .catch(() => undefined);
  if (entry) await downloadFile({ url: entry.url, dest: file, sha1: entry.sha1 });
  const json = await readJson<Omit<VersionJson, 'jarId'>>(file).catch(() => {
    throw new Error(`Minecraft ${id} is not installed and the version list could not be downloaded`);
  });
  // The client jar always comes from the vanilla version, even when a loader renames the profile.
  return { ...json, jarId: json.id };
}

// Fabric publishes no checksum for its profile JSON, so it is shape-checked instead: maven coordinates
// may only contain safe characters and repositories must be HTTPS. That keeps a tampered profile from
// steering library paths outside libraries/ or downloads onto plaintext.
const MavenCoord = z.string().regex(/^[\w.-]+:[\w.-]+:[\w.+-]+(:[\w.-]+)?(@[a-z0-9]+)?$/);
const FabricProfile = z.object({
  id: z.string().regex(/^[\w.+-]+$/),
  mainClass: z.string().regex(/^[\w.$]+$/),
  libraries: z.array(z.object({ name: MavenCoord, url: z.string().startsWith('https://').optional(), sha1: z.string().regex(/^[0-9a-f]{40}$/).optional(), size: z.number().int().nonnegative().optional() })),
  arguments: z.object({ game: z.array(z.string()).optional(), jvm: z.array(z.string()).optional() }).optional(),
});
type FabricProfile = z.infer<typeof FabricProfile>;

async function loadFabricJson(gameVersion: string): Promise<FabricProfile> {
  let loaderVersion: string | undefined;
  try {
    const loaders = await fetchJson<{ loader: { version: string; stable: boolean } }[]>(`${FABRIC_META}/versions/loader/${encodeURIComponent(gameVersion)}`);
    loaderVersion = (loaders.find((l) => l.loader.stable) ?? loaders[0])?.loader.version;
    if (!loaderVersion) throw new Error(`Fabric does not support Minecraft ${gameVersion} yet`);
  } catch (err) {
    // Offline: reuse a previously installed Fabric profile for this game version.
    const cached = (await fsp.readdir(paths.versions()).catch(() => [] as string[]))
      .filter((d) => d.startsWith('fabric-loader-') && d.endsWith(`-${gameVersion}`))
      .sort()
      .pop();
    if (!cached) throw err;
    return FabricProfile.parse(await readJson(safeJoin(paths.versions(), cached, `${cached}.json`)));
  }

  const id = `fabric-loader-${loaderVersion}-${gameVersion}`;
  const file = safeJoin(paths.versions(), id, `${id}.json`);
  try {
    return FabricProfile.parse(await readJson(file));
  } catch {
    const profile = FabricProfile.parse(
      await fetchJson(`${FABRIC_META}/versions/loader/${encodeURIComponent(gameVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`),
    );
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(profile, null, 2));
    return profile;
  }
}

// group:artifact[:classifier]; the version is deliberately left out so a child's newer lib replaces the parent's.
export function libKey(lib: Pick<Library, 'name'>): string {
  const [group, artifact, , classifier = ''] = lib.name.split(':');
  return `${group}:${artifact}:${classifier}`;
}

// Applies an "inheritsFrom" child profile (Fabric) on top of the vanilla version JSON.
export function mergeVersions(parent: VersionJson, child: { id: string; mainClass?: string; libraries: Library[]; arguments?: { game?: Argument[]; jvm?: Argument[] }; minecraftArguments?: string }): VersionJson {
  const childKeys = new Set(child.libraries.map(libKey));
  const merged: VersionJson = {
    ...parent,
    id: child.id,
    mainClass: child.mainClass ?? parent.mainClass,
    libraries: [...child.libraries, ...parent.libraries.filter((l) => !childKeys.has(libKey(l)))],
    minecraftArguments: child.minecraftArguments ?? parent.minecraftArguments,
  };
  if (parent.arguments || child.arguments) {
    merged.arguments = {
      game: [...(parent.arguments?.game ?? []), ...(child.arguments?.game ?? [])],
      jvm: [...(parent.arguments?.jvm ?? []), ...(child.arguments?.jvm ?? [])],
    };
  }
  return merged;
}

export async function resolveVersion({ gameVersion, loader }: { gameVersion: string; loader: 'vanilla' | 'fabric' }): Promise<VersionJson> {
  const vanilla = await loadVanillaJson(gameVersion);
  if (loader !== 'fabric') return vanilla;
  return mergeVersions(vanilla, await loadFabricJson(gameVersion));
}
