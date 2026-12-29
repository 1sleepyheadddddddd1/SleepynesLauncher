import fsp from 'node:fs/promises';
import { paths } from '../paths';
import { downloadFile, downloadAll, type DownloadTask } from '../net/http';
import { safeFileName, safeJoin } from '../security/safe-path';
import { safeExtract } from '../security/safe-extract';
import { OS_NAME, isAllowed } from './rules';
import { LOG4J_FIX_UNAVAILABLE, isLog4jVulnerable } from './log4j';
import type { Library, ProgressFn, VersionJson } from './types';

const RESOURCES_URL = 'https://resources.download.minecraft.net';
const SHA1_RE = /^[0-9a-f]{40}$/;

// "net.fabricmc:fabric-loader:0.16.9[:classifier][@ext]" -> net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar
export function mavenPath(name: string): string {
  const [coords = '', ext = 'jar'] = name.split('@');
  const [group = '', artifact = '', version = '', classifier] = coords.split(':');
  if (!group || !artifact || !version) throw new Error(`Invalid maven coordinate: ${name}`);
  const file = `${artifact}-${version}${classifier ? `-${classifier}` : ''}.${ext}`;
  return [...group.split('.'), artifact, version, file].join('/');
}

interface LibraryFile extends DownloadTask {
  classpath: boolean;
  extract?: Library['extract'];
}

export function collectLibraries(version: VersionJson, librariesRoot = paths.libraries()): LibraryFile[] {
  const out: LibraryFile[] = [];
  for (const lib of version.libraries) {
    if (!isAllowed(lib.rules)) continue;

    const artifact = lib.downloads?.artifact;
    if (artifact) {
      out.push({ dest: safeJoin(librariesRoot, ...artifact.path.split('/')), url: artifact.url, sha1: artifact.sha1, size: artifact.size, classpath: true });
    } else if (!lib.downloads) {
      // Maven-style entry (Fabric): only a name and a repository base URL.
      const rel = mavenPath(lib.name);
      const base = (lib.url ?? 'https://libraries.minecraft.net/').replace(/\/?$/, '/');
      out.push({ dest: safeJoin(librariesRoot, ...rel.split('/')), url: base + rel, sha1: lib.sha1, size: lib.size, classpath: true });
    }

    // Pre-1.19 style natives: a separate classifier jar that must be unpacked before launch.
    // Newer versions ship natives as regular classpath jars that LWJGL extracts on its own.
    const nativeKey = lib.natives?.[OS_NAME];
    const native = nativeKey ? lib.downloads?.classifiers?.[nativeKey.replace('${arch}', process.arch === 'ia32' ? '32' : '64')] : undefined;
    if (native) {
      out.push({ dest: safeJoin(librariesRoot, ...native.path.split('/')), url: native.url, sha1: native.sha1, size: native.size, classpath: false, extract: lib.extract });
    }
  }
  return out;
}

async function installAssets(assetIndex: VersionJson['assetIndex'], onProgress: ProgressFn, signal: AbortSignal | undefined, concurrency: number) {
  const indexPath = safeJoin(paths.assets(), 'indexes', `${assetIndex.id}.json`);
  await downloadFile({ url: assetIndex.url, dest: indexPath, sha1: assetIndex.sha1, size: assetIndex.size }, signal);
  const { objects } = JSON.parse(await fsp.readFile(indexPath, 'utf8')) as { objects: Record<string, { hash: string; size: number }> };
  const tasks = Object.values(objects).map(({ hash, size }) => {
    if (!SHA1_RE.test(hash)) throw new Error('Asset index contains an invalid hash');
    return {
      url: `${RESOURCES_URL}/${hash.slice(0, 2)}/${hash}`,
      dest: safeJoin(paths.assets(), 'objects', hash.slice(0, 2), hash),
      sha1: hash,
      size,
    };
  });
  // Assets are thousands of tiny files, so they get twice the parallelism of the larger downloads.
  await downloadAll(tasks, { concurrency: Math.min(48, concurrency * 2), signal, onProgress: (done, total) => onProgress({ stage: 'Downloading assets', done, total, phase: 'download' }) });
}

// Same place the official launcher keeps it. Returns undefined when there is nothing to pass to the game.
async function installLogConfig(version: VersionJson, signal?: AbortSignal): Promise<string | undefined> {
  const file = version.logging?.client?.file;
  if (!file) return undefined;
  const dest = safeJoin(paths.assets(), 'log_configs', safeFileName(file.id));
  try {
    await downloadFile({ url: file.url, dest, sha1: file.sha1, size: file.size }, signal);
    return dest;
  } catch (err) {
    if (signal?.aborted) throw err;
    // Patched versions only lose a log format, so being offline mustn't stop them. Vulnerable ones never start without it.
    if (isLog4jVulnerable(version.jarId)) throw new Error(LOG4J_FIX_UNAVAILABLE, { cause: err });
    return undefined;
  }
}

// Makes sure every file the version needs is on disk. Returns what the launch step needs to build arguments.
export async function installVersion(version: VersionJson, onProgress: ProgressFn, signal?: AbortSignal, concurrency = 16) {
  const vanillaJar = safeJoin(paths.versions(), version.jarId, `${version.jarId}.jar`);
  const jarPath = version.copyJar ? safeJoin(paths.versions(), version.id, `${version.id}.jar`) : vanillaJar;
  const libs = collectLibraries(version);

  const tasks: DownloadTask[] = libs.filter((l) => l.url);
  const client = version.downloads?.client;
  if (client) tasks.push({ url: client.url, dest: vanillaJar, sha1: client.sha1, size: client.size });
  await downloadAll(tasks, { concurrency, signal, onProgress: (done, total) => onProgress({ stage: 'Downloading game files', done, total, phase: 'download' }) });
  if (version.copyJar) {
    // Same bytes as the verified vanilla jar, placed where Forge/NeoForge arguments expect it.
    const [src, dst] = await Promise.all([fsp.stat(vanillaJar), fsp.stat(jarPath).catch(() => null)]);
    if (!dst || dst.size !== src.size) {
      await fsp.mkdir(safeJoin(paths.versions(), version.id), { recursive: true });
      await fsp.copyFile(vanillaJar, jarPath);
    }
  }

  await installAssets(version.assetIndex, onProgress, signal, concurrency);
  const logConfig = await installLogConfig(version, signal);

  const nativesDir = safeJoin(paths.versions(), version.id, 'natives');
  for (const lib of libs.filter((l) => !l.classpath)) {
    await safeExtract(lib.dest, nativesDir, { flatten: true, exclude: lib.extract?.exclude ?? ['META-INF/'], maxTotalBytes: 64 * 1024 * 1024 });
  }
  await fsp.mkdir(nativesDir, { recursive: true });

  const classpath = [...new Set(libs.filter((l) => l.classpath).map((l) => l.dest)), jarPath];
  return { classpath, nativesDir, logConfig };
}
