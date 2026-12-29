import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import { safeFileName, safeJoin, UnsafePathError } from './safe-path';

export interface ExtractOptions {
  /** Put every file directly in destDir (used for LWJGL natives). */
  flatten?: boolean;
  /** Entry-name prefixes to skip, e.g. ['META-INF/']. */
  exclude?: string[];
  /** Only extract entries under these prefixes, with the prefix removed (e.g. a modpack's overrides/). */
  onlyPrefixes?: string[];
  maxEntries?: number;
  maxTotalBytes?: number;
}

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** Reads one entry from a ZIP/JAR into memory (bounded), e.g. an installer's version.json. null if absent. */
export async function readZipEntry(zipPath: string, entryName: string, maxBytes = 1024 * 1024): Promise<Buffer | null> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (err, z) => (err || !z ? reject(err) : resolve(z))),
  );
  return new Promise((resolve, reject) => {
    let found = false;
    zip.on('error', reject);
    zip.on('end', () => !found && resolve(null));
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName !== entryName) return zip.readEntry();
      found = true;
      if (entry.uncompressedSize > maxBytes) {
        zip.close();
        return reject(new Error(`${entryName} is unexpectedly large`));
      }
      zip.openReadStream(entry, (err, stream) => {
        if (err || !stream) return reject(err);
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('error', reject);
        stream.on('end', () => {
          zip.close();
          resolve(Buffer.concat(chunks));
        });
      });
    });
    zip.readEntry();
  });
}

/**
 * Extracts a ZIP/JAR without trusting its contents: every entry path is contained with safeJoin,
 * symlink entries are refused, and entry count and declared + actual sizes are capped
 * (yauzl's validateEntrySizes stops streams that inflate beyond their declared size: zip bombs).
 */
export async function safeExtract(zipPath: string, destDir: string, options: ExtractOptions = {}): Promise<string[]> {
  const { flatten = false, exclude = [], onlyPrefixes, maxEntries = 10_000, maxTotalBytes = 512 * 1024 * 1024 } = options;
  await fsp.mkdir(destDir, { recursive: true });

  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(zipPath, { lazyEntries: true, autoClose: true, validateEntrySizes: true }, (err, z) => (err || !z ? reject(err) : resolve(z))),
  );

  const written: string[] = [];
  let entries = 0;
  let totalBytes = 0;

  await new Promise<void>((resolve, reject) => {
    const fail = (err: unknown) => {
      zip.close();
      reject(err);
    };
    zip.on('error', fail);
    zip.on('end', resolve);
    zip.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        if (++entries > maxEntries) throw new UnsafePathError(`Archive has more than ${maxEntries} entries`);
        let name = entry.fileName;
        const isDir = name.endsWith('/');
        if (isDir || exclude.some((prefix) => name.startsWith(prefix))) return;
        if (onlyPrefixes) {
          const prefix = onlyPrefixes.find((p) => name.startsWith(p));
          if (!prefix) return;
          name = name.slice(prefix.length);
          if (!name) return;
        }
        if (((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) throw new UnsafePathError(`Archive contains a symlink: ${name}`);
        totalBytes += entry.uncompressedSize;
        if (totalBytes > maxTotalBytes) throw new UnsafePathError(`Archive expands beyond ${maxTotalBytes} bytes`);

        const dest = flatten ? safeJoin(destDir, safeFileName(name)) : safeJoin(destDir, ...name.split('/').filter(Boolean));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => zip.openReadStream(entry, (err, s) => (err || !s ? rej(err) : res(s))));
        await pipeline(stream, fs.createWriteStream(dest));
        written.push(dest);
      })().then(() => zip.readEntry(), fail);
    });
    zip.readEntry();
  });
  return written;
}
