import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { paths } from '../paths';
import { fetchJson, fetchVerifiedJson, downloadAll, type DownloadTask } from '../net/http';
import { safeJoin } from '../security/safe-path';
import type { ProgressFn } from './types';

// Mojang's own Java runtime index — the same one the official launcher uses.
const RUNTIME_INDEX = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const COMPONENT_RE = /^[a-z0-9-]{1,64}$/;

function platformKey(): string {
  const { platform, arch } = process;
  if (platform === 'win32') return ({ x64: 'windows-x64', arm64: 'windows-arm64', ia32: 'windows-x86' } as Record<string, string>)[arch] ?? 'windows-x64';
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return arch === 'ia32' ? 'linux-i386' : 'linux';
}

function javaExecutable(dir: string): string {
  if (process.platform === 'win32') return path.join(dir, 'bin', 'javaw.exe');
  if (process.platform === 'darwin') return path.join(dir, 'jre.bundle', 'Contents', 'Home', 'bin', 'java');
  return path.join(dir, 'bin', 'java');
}

interface RuntimeEntry {
  manifest: { url: string; sha1: string };
  version: { name: string };
}
type RuntimeFile =
  | { type: 'directory' }
  | { type: 'link'; target: string }
  | { type: 'file'; executable?: boolean; downloads: { raw: { url: string; sha1: string; size: number } } };

// Downloads (once) the Java runtime a version asks for, e.g. "java-runtime-delta" (Java 21).
export async function ensureJava(component: string, onProgress: ProgressFn, signal?: AbortSignal, concurrency = 16): Promise<string> {
  if (!COMPONENT_RE.test(component)) throw new Error(`Invalid Java component name: ${component}`);
  const dir = safeJoin(paths.runtime(), component);
  const exe = javaExecutable(dir);
  const marker = path.join(dir, '.installed');
  if (fs.existsSync(marker) && fs.existsSync(exe)) return exe;

  const index = await fetchJson<Record<string, Record<string, RuntimeEntry[]>>>(RUNTIME_INDEX);
  const entry = index[platformKey()]?.[component]?.[0];
  if (!entry) throw new Error(`Mojang has no "${component}" Java runtime for ${platformKey()}; choose a Java executable in Settings`);

  // The per-runtime manifest is checksummed by the index, so file URLs and paths can't be swapped in transit.
  const { files } = await fetchVerifiedJson<{ files: Record<string, RuntimeFile> }>(entry.manifest.url, entry.manifest.sha1);
  const tasks: (DownloadTask & { executable?: boolean })[] = [];
  const links: { dest: string; target: string }[] = [];
  for (const [rel, file] of Object.entries(files)) {
    const dest = safeJoin(dir, ...rel.split('/'));
    if (file.type === 'directory') await fsp.mkdir(dest, { recursive: true });
    else if (file.type === 'link') links.push({ dest, target: file.target });
    else tasks.push({ url: file.downloads.raw.url, dest, sha1: file.downloads.raw.sha1, size: file.downloads.raw.size, executable: file.executable });
  }
  await downloadAll(tasks, { concurrency, signal, onProgress: (done, total) => onProgress({ stage: `Installing Java ${entry.version.name}`, done, total, phase: 'java' }) });

  if (process.platform !== 'win32') {
    for (const t of tasks) if (t.executable) await fsp.chmod(t.dest, 0o755);
    for (const l of links) {
      safeJoin(dir, path.relative(dir, path.resolve(path.dirname(l.dest), l.target))); // link targets must stay inside the runtime
      await fsp.symlink(l.target, l.dest).catch(() => {});
    }
  }
  await fsp.writeFile(marker, entry.version.name);
  return exe;
}

const execFileAsync = promisify(execFile);
const JAVA_NAMES = new Set(['java.exe', 'javaw.exe', 'java']);

/**
 * Validates a user-chosen Java executable before it is ever stored or run: absolute path, an existing
 * regular file named java/javaw, and (when probe=true) it must answer `-version` like a JVM.
 * Arguments are passed as an array; no shell is involved.
 */
export async function validateJavaExecutable(file: string, probe = true): Promise<string> {
  if (!path.isAbsolute(file)) throw new Error('Java path must be absolute');
  if (!JAVA_NAMES.has(path.basename(file).toLowerCase())) throw new Error('Choose java.exe or javaw.exe');
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile()) throw new Error('That Java executable does not exist');
  if (!probe) return file;
  // javaw has no console; probe through the sibling java(.exe) when it exists.
  const sibling = path.join(path.dirname(file), process.platform === 'win32' ? 'java.exe' : 'java');
  const probeExe = fs.existsSync(sibling) ? sibling : file;
  const { stderr, stdout } = await execFileAsync(probeExe, ['-version'], { timeout: 10_000, windowsHide: true }).catch(() => {
    throw new Error('That file did not run as a Java runtime');
  });
  const banner = `${stderr}${stdout}`;
  if (!/version "?\d/.test(banner)) throw new Error('That file did not identify as a Java runtime');
  return file;
}
