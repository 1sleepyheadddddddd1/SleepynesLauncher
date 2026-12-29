import crypto from 'node:crypto';
import { z } from 'zod';

// The update feed is two small files published with every release (scripts/release.mjs):
//   update.json      what the newest version is, where its installer is, and its exact size and SHA-512
//   update.json.sig  an Ed25519 signature over the exact bytes of update.json
// The launcher only trusts update.json when the signature matches the public key built into it, so whoever hosts
// the files (or sits between them and the player) can't substitute an installer. The private key never leaves
// the developer's PC.

const SEMVER = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
export const MAX_FEED_BYTES = 64 * 1024;

export const UpdateManifest = z.strictObject({
  schema: z.literal(1),
  version: z.string().max(64).regex(SEMVER),
  releasedAt: z.string().max(40),
  notes: z.string().max(2000),
  installer: z.strictObject({
    url: z.string().max(1024),
    size: z.number().int().min(1024 * 1024).max(1024 ** 3),
    sha512: z.string().regex(/^[0-9a-f]{128}$/),
  }),
  downloadPage: z.string().max(1024).nullable(),
});
export type UpdateManifest = z.infer<typeof UpdateManifest>;

/** Semantic-version order: 1.2.0 > 1.2.0-beta.2 > 1.2.0-beta.1 > 1.1.9. Returns -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.match(SEMVER);
  const pb = b.match(SEMVER);
  if (!pa || !pb) throw new Error(`Not a version: ${!pa ? a : b}`);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return Math.sign(d);
  }
  const [preA, preB] = [pa[4], pb[4]];
  if (!preA || !preB) return preA ? -1 : preB ? 1 : 0; // a release outranks its pre-releases
  const ia = preA.split('.');
  const ib = preB.split('.');
  for (let i = 0; i < Math.max(ia.length, ib.length); i++) {
    if (ia[i] === undefined) return -1;
    if (ib[i] === undefined) return 1;
    const na = /^\d+$/.test(ia[i]!);
    const nb = /^\d+$/.test(ib[i]!);
    if (na && nb) {
      const d = Number(ia[i]) - Number(ib[i]);
      if (d) return Math.sign(d);
    } else if (na !== nb) return na ? -1 : 1;
    else if (ia[i] !== ib[i]) return ia[i]! < ib[i]! ? -1 : 1;
  }
  return 0;
}

const isLoopback = (u: URL) => u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';

/**
 * Where files may come from: HTTPS on an allowed host. Plain http is accepted only on this PC (127.0.0.1) and only
 * when the feed itself is local, which exists for testing the updater; signatures and checksums still apply.
 */
export function checkUrl(url: string, { allowedHosts, allowLoopbackHttp }: { allowedHosts: string[]; allowLoopbackHttp: boolean }): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('The update points at an invalid address');
  }
  if (u.username || u.password) throw new Error('The update address contains credentials');
  if (u.protocol === 'http:' && allowLoopbackHttp && isLoopback(u)) return u;
  if (u.protocol !== 'https:') throw new Error('Refusing an update that is not served over HTTPS');
  if (!allowedHosts.includes(u.hostname.toLowerCase())) throw new Error(`Refusing an update from ${u.hostname}`);
  return u;
}

export function feedIsLoopback(feedUrl: string): boolean {
  try {
    const u = new URL(feedUrl);
    return u.protocol === 'http:' && isLoopback(u);
  } catch {
    return false;
  }
}

/**
 * Checks the signature over the exact feed bytes, then the content. Throws with a player-readable reason;
 * returns the manifest only when everything holds.
 */
export function verifyManifest(bytes: Buffer, signatureText: string, publicKeyB64: string, opts: { allowedHosts: string[]; allowLoopbackHttp: boolean }): UpdateManifest {
  if (bytes.length > MAX_FEED_BYTES) throw new Error('The update information is too large');
  const signature = Buffer.from(signatureText.trim(), 'base64');
  if (signature.length !== 64) throw new Error('The update signature is malformed');
  const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  if (!crypto.verify(null, bytes, key, signature)) throw new Error("The update's signature doesn't match; it was not published by SleepynesLauncher and is ignored");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('The update information is not valid JSON');
  }
  const result = UpdateManifest.safeParse(parsed);
  if (!result.success) throw new Error('The update information has an unexpected format');
  const manifest = result.data;
  checkUrl(manifest.installer.url, opts);
  if (manifest.downloadPage) checkUrl(manifest.downloadPage, { ...opts, allowLoopbackHttp: false });
  return manifest;
}
