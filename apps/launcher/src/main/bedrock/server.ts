import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, type ChildProcess } from 'node:child_process';
import { z } from 'zod';
import type { BedrockHostSettings } from '@sleepynes/shared';
import { downloadFile, fetchJson, USER_AGENT } from '../net/http';
import { safeExtract } from '../security/safe-extract';
import { safeJoin } from '../security/safe-path';
import { updateProperties } from '../server/host';
import type { LogFn, ProgressFn } from '../game/types';

// The official Bedrock Dedicated Server (BDS), from the same API minecraft.net's download page uses.
// Mojang publishes no SHA for it, so integrity rests on: HTTPS, a pinned host and path shape, the exact
// Content-Length, and the Content-MD5 the CDN sends (a transfer check: it catches corruption, not a
// compromised origin). The zip is then extracted with the same caps as every other archive.
export const BDS_LINKS_URL = 'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links';
const BDS_PATH = /^\/bedrockdedicatedserver\/bin-win\/bedrock-server-(\d+(?:\.\d+){2,3})\.zip$/;
// Files the player (or the launcher) edits: kept as they are when the server is updated.
const USER_FILES = ['server.properties', 'allowlist.json', 'permissions.json'];
const VERSION_FILE = '.sleepynes-bds-version';

const Links = z.object({ result: z.object({ links: z.array(z.object({ downloadType: z.string(), downloadUrl: z.string() })) }) });

/** Validates a download link: only minecraft.net's Windows BDS zips are accepted. */
export function parseBdsLink(url: string): { url: string; version: string } {
  const parsed = new URL(url);
  const m = parsed.pathname.match(BDS_PATH);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'www.minecraft.net' || parsed.search || !m) throw new Error('Unexpected Bedrock server download link');
  return { url: parsed.href, version: m[1]! };
}

export async function latestBds(): Promise<{ url: string; version: string }> {
  const { result } = Links.parse(await fetchJson(BDS_LINKS_URL));
  const link = result.links.find((l) => l.downloadType === 'serverBedrockWindows');
  if (!link) throw new Error("Mojang's download list has no Windows Bedrock server right now");
  return parseBdsLink(link.downloadUrl);
}

export async function installedBdsVersion(dir: string): Promise<string | null> {
  const text = await fsp.readFile(path.join(dir, VERSION_FILE), 'utf8').catch(() => '');
  const exe = await fsp.stat(path.join(dir, 'bedrock_server.exe')).then((s) => s.isFile(), () => false);
  return exe && /^[\d.]{1,32}$/.test(text.trim()) ? text.trim() : null;
}

async function headInfo(url: string): Promise<{ size: number; md5: string | undefined }> {
  const res = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Couldn't reach the Bedrock server download (HTTP ${res.status})`);
  const size = Number(res.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size < 1024 * 1024 || size > 1024 ** 3) throw new Error('The Bedrock server download has an unexpected size');
  const b64 = res.headers.get('content-md5');
  const md5 = b64 && /^[A-Za-z0-9+/]{22}==$/.test(b64) ? Buffer.from(b64, 'base64').toString('hex') : undefined;
  return { size, md5 };
}

/** Downloads or updates BDS into dir, keeping the player's config files and worlds. */
export async function ensureBds(dir: string, cacheDir: string, onProgress: ProgressFn, onLog: LogFn): Promise<string> {
  await fsp.mkdir(dir, { recursive: true });
  const installed = await installedBdsVersion(dir);
  let latest: { url: string; version: string };
  try {
    latest = await latestBds();
  } catch (err) {
    if (!installed) throw err;
    onLog(`[launcher] Couldn't check for a Bedrock server update (${(err as Error).message}); starting ${installed}`);
    return installed;
  }
  if (installed === latest.version) return installed;

  onProgress({ stage: installed ? `Updating Bedrock server to ${latest.version}` : `Downloading Bedrock server ${latest.version}`, done: 0, total: 0 });
  const { size, md5 } = await headInfo(latest.url);
  const zip = safeJoin(cacheDir, `bedrock-server-${latest.version}.zip`);
  await downloadFile({ url: latest.url, dest: zip, size, md5 });
  onProgress({ stage: 'Unpacking Bedrock server', done: 0, total: 0 });
  const keep = await Promise.all(USER_FILES.map(async (f) => ((await fsp.stat(path.join(dir, f)).catch(() => null)) ? f : null)));
  await safeExtract(zip, dir, { exclude: keep.filter((f): f is string => !!f), maxEntries: 100_000, maxTotalBytes: 2 * 1024 ** 3 });
  await fsp.writeFile(path.join(dir, VERSION_FILE), latest.version);
  await fsp.rm(zip, { force: true });
  onLog(`[launcher] Bedrock server ${latest.version} installed`);
  return latest.version;
}

interface AllowEntry {
  name: string;
  ignoresPlayerLimit: boolean;
  xuid?: string;
}

/** Rebuilds allowlist.json from the launcher's list, keeping the xuid BDS records once a player has joined. */
export function mergeAllowlist(current: unknown, names: string[]): AllowEntry[] {
  const existing = (Array.isArray(current) ? current : []).filter((e): e is AllowEntry => !!e && typeof e === 'object' && typeof e.name === 'string');
  return [...new Map(names.map((n) => [n.toLowerCase(), n])).values()].map((name) => {
    const prev = existing.find((e) => e.name.toLowerCase() === name.toLowerCase());
    return { name, ignoresPlayerLimit: false, ...(prev?.xuid && /^\d{1,20}$/.test(prev.xuid) ? { xuid: prev.xuid } : {}) };
  });
}

export async function writeConfig(dir: string, cfg: BedrockHostSettings) {
  await updateProperties(path.join(dir, 'server.properties'), {
    'server-name': cfg.serverName,
    gamemode: cfg.gamemode,
    difficulty: cfg.difficulty,
    'max-players': cfg.maxPlayers,
    'allow-cheats': cfg.allowCheats,
    'server-port': cfg.port,
    'server-portv6': cfg.port + 1,
    // Xbox Live verifies every player, and only allowlisted gamertags get in.
    'online-mode': true,
    'allow-list': true,
  });
  const file = path.join(dir, 'allowlist.json');
  const current: unknown = await fsp.readFile(file, 'utf8').then(JSON.parse).catch(() => []);
  await fsp.writeFile(file, JSON.stringify(mergeAllowlist(current, cfg.allowlist), null, 2));
}

export function startBds(dir: string, onLog: LogFn): ChildProcess {
  const child = spawn(path.join(dir, 'bedrock_server.exe'), [], { cwd: dir, windowsHide: true });
  for (const stream of [child.stdout, child.stderr]) {
    if (stream) readline.createInterface({ input: stream }).on('line', onLog);
  }
  return child;
}
