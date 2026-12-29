import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

// Folders a game directory must never be, or live inside: the OS, installed programs, and the
// launcher's own shared data (versions/libraries/assets/runtime are managed and pruned by the launcher).
function forbiddenRoots(launcherRoot: string): string[] {
  const env = process.env;
  return [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.ProgramW6432]
    .filter((p): p is string => !!p)
    .concat(['versions', 'libraries', 'assets', 'runtime', 'servers'].map((d) => path.join(launcherRoot, d)));
}

const isInside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Validates a folder chosen in the native dialog before a profile may use it as its game directory:
 * absolute, an existing directory, not a drive root, not a system/program folder or the launcher's
 * shared data, and actually writable (probed with a uniquely named temp file that is removed again).
 */
export async function validateGameDir(dir: string, launcherRoot: string): Promise<string> {
  if (!path.isAbsolute(dir)) throw new Error('Choose a full folder path');
  const resolved = path.resolve(dir);
  if (path.parse(resolved).root === resolved) throw new Error("A drive's root folder can't be a game folder; choose or create a folder inside it");
  const lower = resolved.toLowerCase();
  for (const root of forbiddenRoots(launcherRoot)) {
    if (isInside(lower, root.toLowerCase())) throw new Error('That folder belongs to Windows, an installed program or the launcher itself; choose another one');
  }
  const st = await fsp.stat(resolved).catch(() => null);
  if (!st?.isDirectory()) throw new Error('That folder does not exist');
  const probe = path.join(resolved, `.sleepynes-write-test-${crypto.randomBytes(4).toString('hex')}`);
  try {
    await fsp.writeFile(probe, '', { flag: 'wx' });
  } catch {
    throw new Error("The launcher can't write to that folder");
  } finally {
    await fsp.rm(probe, { force: true });
  }
  return resolved;
}
