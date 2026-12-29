import crypto from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// electron-builder's NSIS installer names its registry keys after a UUID v5 of the app id in this namespace
// (app-builder-lib NsisTarget). An install "for all users" writes HKLM\Software\{guid}; "only for me" writes HKCU.
const ELECTRON_BUILDER_NS = '50e065bc-3134-11e6-9bab-38c9862bdaf3';

export function installerGuid(appId: string): string {
  const hash = crypto.createHash('sha1').update(Buffer.concat([Buffer.from(ELECTRON_BUILDER_NS.replace(/-/g, ''), 'hex'), Buffer.from(appId, 'utf8')])).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The installer flag that matches how this copy was installed. A silent installer otherwise picks a mode by
 * itself when both kinds of install exist, and would update the wrong copy or stop at a UAC prompt. The slash matters:
 * a silent installer ignores --allusers and --currentuser.
 */
export async function installModeFlag(appId: string, exePath: string): Promise<'/allusers' | '/currentuser'> {
  const key = `HKLM\\Software\\${installerGuid(appId)}`;
  const { stdout } = await run('reg.exe', ['query', key, '/v', 'InstallLocation'], { windowsHide: true, timeout: 10_000 }).catch(() => ({ stdout: '' }));
  const location = stdout.match(/InstallLocation\s+REG_\w+\s+(.+)/)?.[1]?.trim();
  const normal = (p: string) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  return location && normal(location) === normal(path.dirname(exePath)) ? '/allusers' : '/currentuser';
}
