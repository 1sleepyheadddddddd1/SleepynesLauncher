import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import yazl from 'yazl';
import { safeExtract } from '../../src/main/security/safe-extract';

let work: string;
beforeAll(async () => {
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-extract-'));
});
afterAll(async () => {
  await fsp.rm(work, { recursive: true, force: true });
});

type Entry = { name: string; data?: string; mode?: number };

async function makeZip(entries: Entry[], rename?: [string, string]): Promise<string> {
  const zip = new yazl.ZipFile();
  for (const e of entries) zip.addBuffer(Buffer.from(e.data ?? 'x'), e.name, e.mode ? { mode: e.mode } : {});
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream) chunks.push(c as Buffer);
  let buf = Buffer.concat(chunks);
  // yazl refuses to write malicious names, so write a same-length placeholder and patch the bytes
  // in both the local header and the central directory. Exactly what an attacker's tool would emit.
  if (rename) {
    const [from, to] = rename.map((s) => Buffer.from(s)) as [Buffer, Buffer];
    expect(from.length).toBe(to.length);
    let i = buf.indexOf(from);
    while (i !== -1) {
      to.copy(buf, i);
      i = buf.indexOf(from, i + 1);
    }
  }
  const file = path.join(work, `${Math.random().toString(36).slice(2)}.zip`);
  await fsp.writeFile(file, buf);
  return file;
}

const freshDir = () => fsp.mkdtemp(path.join(work, 'out-'));

describe('safeExtract', () => {
  it('extracts nested entries inside the destination', async () => {
    const dest = await freshDir();
    const written = await safeExtract(await makeZip([{ name: 'a/b/c.txt', data: 'hello' }]), dest);
    expect(written).toEqual([path.join(dest, 'a', 'b', 'c.txt')]);
    expect(await fsp.readFile(written[0]!, 'utf8')).toBe('hello');
  });

  it('flattens and honours exclusions (natives layout)', async () => {
    const dest = await freshDir();
    await safeExtract(await makeZip([{ name: 'windows/x64/lwjgl.dll' }, { name: 'META-INF/MANIFEST.MF' }]), dest, { flatten: true, exclude: ['META-INF/'] });
    expect(fs.readdirSync(dest)).toEqual(['lwjgl.dll']);
  });

  it('refuses a zip-slip entry and writes nothing outside the destination', async () => {
    const dest = await freshDir();
    const zip = await makeZip([{ name: 'aa/evil.txt' }], ['aa/evil.txt', '../evil.txt']);
    await expect(safeExtract(zip, dest)).rejects.toThrow();
    expect(fs.existsSync(path.join(path.dirname(dest), 'evil.txt'))).toBe(false);
  });

  it('refuses an absolute-path entry', async () => {
    const dest = await freshDir();
    const zip = await makeZip([{ name: 'xetc/passwd' }], ['xetc/passwd', '/etc/passwd']);
    await expect(safeExtract(zip, dest)).rejects.toThrow();
  });

  it('refuses symlink entries', async () => {
    const dest = await freshDir();
    const zip = await makeZip([{ name: 'link', data: '../../outside', mode: 0o120777 }]);
    await expect(safeExtract(zip, dest)).rejects.toThrow(/symlink/);
  });

  it('enforces entry-count and total-size limits', async () => {
    const many = await makeZip(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt` })));
    await expect(safeExtract(many, await freshDir(), { maxEntries: 5 })).rejects.toThrow(/more than 5 entries/);
    const big = await makeZip([{ name: 'a.bin', data: 'a'.repeat(1000) }, { name: 'b.bin', data: 'b'.repeat(1000) }]);
    await expect(safeExtract(big, await freshDir(), { maxTotalBytes: 1500 })).rejects.toThrow(/expands beyond/);
  });
});
