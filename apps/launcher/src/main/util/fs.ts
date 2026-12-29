import fs from 'node:fs';
import crypto from 'node:crypto';

// Write-then-rename so a crash mid-write never leaves a truncated settings/accounts file behind.
export function writeFileAtomic(file: string, data: string | Buffer) {
  const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
