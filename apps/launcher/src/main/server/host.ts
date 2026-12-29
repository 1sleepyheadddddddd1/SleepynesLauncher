import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, type ChildProcess } from 'node:child_process';
import { paths } from '../paths';
import { loadVanillaJson } from '../game/versions';
import { downloadFile, USER_AGENT } from '../net/http';
import { ensureJava } from '../game/java';
import { LOG4J_FIX_UNAVAILABLE, serverLog4jFix } from '../game/log4j';
import { offlineUuid, dashed } from '../game/identity';
import type { LogFn, ProgressFn } from '../game/types';

const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;

// server.properties is a flat key=value file; keep every key the player may have edited by hand.
export async function updateProperties(file: string, overrides: Record<string, string | number | boolean>) {
  const text = await fsp.readFile(file, 'utf8').catch(() => '');
  const props = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([^#=\s][^=]*)=(.*)$/);
    if (m) props.set(m[1]!, m[2]!);
  }
  // Values are written verbatim, so strip anything that could start a new property line.
  for (const [k, v] of Object.entries(overrides)) props.set(k, String(v).replace(/[\r\n]/g, ''));
  await fsp.writeFile(file, [...props].map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
}

interface OpEntry {
  uuid: string;
  name: string;
  level: number;
  bypassesPlayerLimit: boolean;
}

/**
 * Adds or removes the host's own operator entry and leaves every other entry untouched (players the host
 * opped through the server console stay opped). In offline mode names aren't verified, so whoever joins
 * with the host's name gets these rights; that's why granting is opt-in.
 */
export function applyHostOp(ops: unknown, host: string | null, grant: boolean, hostUuid = host ? dashed(offlineUuid(host)) : ''): OpEntry[] {
  const existing = (Array.isArray(ops) ? ops : []).filter(
    (o): o is OpEntry => !!o && typeof o === 'object' && typeof o.uuid === 'string' && typeof o.name === 'string',
  );
  if (!host || !NAME_RE.test(host)) return existing;
  // Remove the host by name as well, so switching between offline and online mode doesn't leave a stale entry.
  const others = existing.filter((o) => o.uuid !== hostUuid && o.name.toLowerCase() !== host.toLowerCase());
  return grant ? [...others, { uuid: hostUuid, name: host, level: 4, bypassesPlayerLimit: true }] : others;
}

/**
 * Real Mojang UUIDs for online-mode servers (offline UUIDs would never match a verified player).
 * Names that aren't Java Edition accounts produce a clear error instead of a silently useless entry.
 */
export async function lookupMojangUuids(names: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const name of names) {
    const res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res) throw new Error("Couldn't reach Mojang to check player names; online mode needs an internet connection");
    if (res.status === 404 || res.status === 204) throw new Error(`"${name}" isn't a Minecraft: Java Edition account, so it can't join an online-mode server`);
    if (!res.ok) throw new Error(`Mojang's name lookup failed (HTTP ${res.status}); try again shortly`);
    const body = (await res.json()) as { id?: string; name?: string };
    if (!body.id || !/^[0-9a-f]{32}$/.test(body.id)) throw new Error(`Mojang returned an invalid profile for "${name}"`);
    result.set(name.toLowerCase(), dashed(body.id));
  }
  return result;
}

async function writePlayerLists(dir: string, { host, friends, grantHostOp, onlineMode }: { host: string | null; friends: string[]; grantHostOp: boolean; onlineMode: boolean }) {
  const players = [...new Set([host, ...friends].filter((n): n is string => !!n && NAME_RE.test(n)))];
  const online = onlineMode ? await lookupMojangUuids(players) : null;
  const uuidOf = (name: string) => online?.get(name.toLowerCase()) ?? dashed(offlineUuid(name));
  const entries = players.map((name) => ({ uuid: uuidOf(name), name }));
  await fsp.writeFile(path.join(dir, 'whitelist.json'), JSON.stringify(entries, null, 2));

  const opsFile = path.join(dir, 'ops.json');
  const current: unknown = await fsp.readFile(opsFile, 'utf8').then(JSON.parse).catch(() => []);
  const hostOk = host && NAME_RE.test(host);
  await fsp.writeFile(opsFile, JSON.stringify(applyHostOp(current, host, grantHostOp, hostOk ? uuidOf(host) : ''), null, 2));
}

export interface PreparedServer {
  dir: string;
  jarPath: string;
  java: string;
  /** Extra JVM arguments this version needs (the Log4Shell fix). */
  jvmArgs: string[];
}

// Downloads the official server jar + matching Java and writes a whitelisted config (offline or online mode).
export async function prepareServer({ gameVersion, port, motd, host, friends, eulaAccepted, grantHostOp, onlineMode, onProgress }: { gameVersion: string; port: number; motd: string; host: string | null; friends: string[]; eulaAccepted: boolean; grantHostOp: boolean; onlineMode: boolean; onProgress: ProgressFn }): Promise<PreparedServer> {
  const dir = paths.serverDir(gameVersion);
  await fsp.mkdir(dir, { recursive: true });

  onProgress({ stage: 'Downloading server', done: 0, total: 0, phase: 'download' });
  const version = await loadVanillaJson(gameVersion);
  const jar = version.downloads?.server;
  if (!jar) throw new Error(`Mojang doesn't publish a server for ${gameVersion}`);
  const jarPath = path.join(dir, 'server.jar');
  await downloadFile({ url: jar.url, dest: jarPath, sha1: jar.sha1, size: jar.size });
  const { jvmArgs, config } = serverLog4jFix(gameVersion);
  if (config) {
    await downloadFile({ url: config.url, dest: path.join(dir, config.name), sha1: config.sha1, size: config.size }).catch((err: unknown) => {
      throw new Error(LOG4J_FIX_UNAVAILABLE, { cause: err });
    });
  }
  const java = await ensureJava(version.javaVersion?.component ?? 'jre-legacy', onProgress);

  await updateProperties(path.join(dir, 'server.properties'), {
    // offline lets non-Microsoft accounts join (names unverified); online makes Mojang verify every player
    'online-mode': onlineMode,
    'white-list': true,
    'enforce-whitelist': true,
    'server-port': port,
    motd,
  });
  await writePlayerLists(dir, { host, friends, grantHostOp, onlineMode });
  // The EULA is only ever marked accepted when the player ticked the box in the UI themselves.
  if (eulaAccepted) await fsp.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');

  return { dir, jarPath, java, jvmArgs };
}

export function startServer({ dir, jarPath, java, jvmArgs, memoryMb, onLog }: PreparedServer & { memoryMb: number; onLog: LogFn }): ChildProcess {
  const child = spawn(java, [`-Xmx${memoryMb}M`, `-Xms${Math.min(1024, memoryMb)}M`, ...jvmArgs, '-jar', jarPath, 'nogui'], { cwd: dir, windowsHide: true });
  for (const stream of [child.stdout, child.stderr]) {
    if (stream) readline.createInterface({ input: stream }).on('line', onLog);
  }
  return child;
}

// Rewrites the whitelist and the host's operator entry. A running server picks up the whitelist via
// `whitelist reload`; operator rights are applied through console commands because ops.json is only read at startup.
export async function syncWhitelist(server: ChildProcess | null, { gameVersion, host, friends, grantHostOp, onlineMode }: { gameVersion: string; host: string | null; friends: string[]; grantHostOp: boolean; onlineMode: boolean }) {
  const dir = paths.serverDir(gameVersion);
  await fsp.mkdir(dir, { recursive: true });
  await writePlayerLists(dir, { host, friends, grantHostOp, onlineMode });
  if (!server?.stdin) return;
  server.stdin.write('whitelist reload\n');
  if (host && NAME_RE.test(host)) server.stdin.write(`${grantHostOp ? 'op' : 'deop'} ${host}\n`);
}

// Private IPv4 addresses that friends on the same Wi-Fi / LAN can connect to.
export function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}
