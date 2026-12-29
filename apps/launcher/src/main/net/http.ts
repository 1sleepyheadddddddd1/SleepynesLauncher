import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { APP_NAME } from '../config';
import { version } from '../../../package.json';

export const USER_AGENT = `${APP_NAME}-Launcher/${version}`;
const JSON_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_UNSIZED_DOWNLOAD = 512 * 1024 * 1024;

export class HttpError extends Error {
  override name = 'HttpError';
  constructor(message: string, readonly status: number, readonly body: string) {
    super(message);
  }
}

// Every remote source we talk to is HTTPS; refusing anything else means a tampered manifest can't
// downgrade a download to plaintext. TLS certificates are validated by Node/Chromium defaults; never disabled.
export function assertHttps(url: string): URL {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error(`Refusing non-HTTPS URL: ${parsed.origin}`);
  return parsed;
}

export interface FetchJsonInit extends RequestInit {
  timeoutMs?: number;
}

export async function fetchJson<T = unknown>(url: string, init: FetchJsonInit = {}): Promise<T> {
  assertHttps(url);
  const { timeoutMs = JSON_TIMEOUT_MS, ...rest } = init;
  const res = await fetch(url, {
    ...rest,
    headers: { 'User-Agent': USER_AGENT, ...(rest.headers as Record<string, string> | undefined) },
    signal: rest.signal ?? AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 4000);
    throw new HttpError(`${rest.method ?? 'GET'} ${new URL(url).host}${new URL(url).pathname} failed with HTTP ${res.status}`, res.status, body);
  }
  return (await res.json()) as T;
}

/** Fetches JSON whose SHA-1 is published by a trusted parent manifest, and refuses it on mismatch. */
export async function fetchVerifiedJson<T = unknown>(url: string, sha1: string): Promise<T> {
  assertHttps(url);
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(JSON_TIMEOUT_MS) });
  if (!res.ok) throw new HttpError(`GET ${new URL(url).host} failed with HTTP ${res.status}`, res.status, '');
  const buf = Buffer.from(await res.arrayBuffer());
  const actual = crypto.createHash('sha1').update(buf).digest('hex');
  if (actual !== sha1) throw new Error(`Checksum mismatch for ${new URL(url).pathname}`);
  return JSON.parse(buf.toString('utf8')) as T;
}

export async function hashFile(file: string, algorithm: 'sha1' | 'sha512' | 'md5'): Promise<string> {
  const hash = crypto.createHash(algorithm);
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

// Cheap check for files already on disk: size match only. Hashes are verified right after download,
// so re-hashing ~4000 asset files on every launch would just slow startup down.
async function isPresent(file: string, size?: number): Promise<boolean> {
  try {
    const st = await fsp.stat(file);
    return st.isFile() && (size == null || st.size === size);
  } catch {
    return false;
  }
}

export interface DownloadTask {
  url: string;
  dest: string;
  sha1?: string;
  sha512?: string;
  /** Transfer-integrity check only (e.g. a Content-MD5 header), never a substitute for a published SHA. */
  md5?: string;
  size?: number;
  /** Only for testing the updater against a feed on this PC: allows http://127.0.0.1. Checksums still apply. */
  allowLoopbackHttp?: boolean;
  /** Time limit for one attempt; big files need more than the default on slow connections. */
  timeoutMs?: number;
}

function byteLimit(limit: number): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) cb(new Error(`Download exceeded ${limit} bytes`));
      else cb(null, chunk);
    },
  });
}

export async function downloadFile(task: DownloadTask, signal?: AbortSignal, attempts = 3): Promise<boolean> {
  const { url, dest, sha1, sha512, md5, size, allowLoopbackHttp, timeoutMs = DOWNLOAD_TIMEOUT_MS } = task;
  if (!(allowLoopbackHttp && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url))) assertHttps(url);
  if (await isPresent(dest, size)) return false;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  // Unique temp name next to the destination: same volume (atomic rename), and concurrent writers never collide.
  const tmp = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!res.ok || !res.body) throw new HttpError(`HTTP ${res.status} for ${new URL(url).host}${new URL(url).pathname}`, res.status, '');
      await pipeline(Readable.fromWeb(res.body as never), byteLimit(size ?? MAX_UNSIZED_DOWNLOAD), fs.createWriteStream(tmp, { flags: 'wx' }));
      if (size != null && (await fsp.stat(tmp)).size !== size) throw new Error(`Size mismatch for ${path.basename(dest)}`);
      if (sha1 && (await hashFile(tmp, 'sha1')) !== sha1) throw new Error(`Checksum mismatch for ${path.basename(dest)}`);
      if (sha512 && (await hashFile(tmp, 'sha512')) !== sha512) throw new Error(`Checksum mismatch for ${path.basename(dest)}`);
      if (md5 && (await hashFile(tmp, 'md5')) !== md5) throw new Error(`Checksum mismatch for ${path.basename(dest)}`);
      await fsp.rename(tmp, dest);
      return true;
    } catch (err) {
      // Windows may still hold the handle for a moment after the stream errors; retry the delete briefly.
      await fsp.rm(tmp, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
      if (signal?.aborted || attempt >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
}

export interface DownloadAllOptions {
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

// Runs downloads through a fixed-size worker pool. Duplicate destinations are collapsed first
// (asset indexes reference the same hash more than once).
export async function downloadAll(tasks: DownloadTask[], { concurrency = 16, onProgress, signal }: DownloadAllOptions = {}): Promise<void> {
  const unique = [...new Map(tasks.map((t) => [t.dest, t])).values()];
  // One failure (or the caller cancelling) stops every worker...
  const local = new AbortController();
  const stop = signal ? AbortSignal.any([signal, local.signal]) : local.signal;
  let next = 0;
  let done = 0;
  onProgress?.(0, unique.length);
  async function worker() {
    try {
      while (next < unique.length) {
        stop.throwIfAborted();
        await downloadFile(unique[next++]!, stop);
        onProgress?.(++done, unique.length);
      }
    } catch (err) {
      local.abort(err);
      throw err;
    }
  }
  // ...and the error is only reported once all of them have finished cleaning up their temp files,
  // so a cancelled or failed install never leaves partial downloads behind.
  const results = await Promise.allSettled(Array.from({ length: Math.min(concurrency, unique.length) }, worker));
  const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failure) throw signal?.aborted ? (signal.reason ?? failure.reason) : failure.reason;
}
