import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import yazl from 'yazl';
import type { BedrockContent, BedrockImportItem, BedrockImportReview, BedrockPack, BedrockPackKind, BedrockWorld } from '@sleepynes/shared';
import { safeExtract } from '../security/safe-extract';
import { safeJoin } from '../security/safe-path';

// Bedrock keeps everything in plain folders under com.mojang: worlds per Xbox user, packs in "Shared".
//   <data>/Users/<xuid-ish id>/games/com.mojang/minecraftWorlds/<world>/{level.dat, levelname.txt, db/}
//   <data>/Users/Shared/games/com.mojang/{resource_packs, behavior_packs, skin_packs}/<pack>/manifest.json
// Imports are staged and reviewed first, and only copied in after the player confirms.

let dirs: { data: () => string; staging: () => string } | null = null;
/** Wired up by the IPC layer (Electron paths) and by tests (temp folders). */
export function setBedrockDirs(data: () => string, staging: () => string) {
  dirs = { data, staging };
}
const need = () => {
  if (!dirs) throw new Error('Bedrock folders are not configured');
  return dirs;
};

const comMojang = (user: string) => safeJoin(need().data(), 'Users', user, 'games', 'com.mojang');
const SHARED = 'Shared';
const PACK_DIRS: Record<BedrockPackKind, string> = { resource: 'resource_packs', behavior: 'behavior_packs', skin: 'skin_packs', world_template: 'world_templates' };
const IMPORT_EXTENSIONS = ['.mcpack', '.mcaddon', '.mcworld', '.mctemplate'];
const MAX_ICON_BYTES = 512 * 1024;

const isDir = (p: string) => fsp.stat(p).then((s) => s.isDirectory(), () => false);
const isFile = (p: string) => fsp.stat(p).then((s) => s.isFile(), () => false);
const childDirs = async (dir: string) =>
  (await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));

/** Xbox user folders (numeric ids), not counting Shared. */
export async function userFolders(): Promise<string[]> {
  const users = await childDirs(path.join(need().data(), 'Users'));
  const names = users.map((u) => path.basename(u)).filter((n) => n !== SHARED);
  const withData = await Promise.all(names.map(async (n) => ((await isDir(comMojang(n))) ? n : null)));
  return withData.filter((n): n is string => !!n).sort();
}

const ownerLabel = (user: string, users: string[]) => (user === SHARED ? 'Shared' : users.length > 1 ? `Xbox profile ${users.indexOf(user) + 1}` : 'Your worlds');

// ── Manifests ────────────────────────────────────────────────────────────────

/** Bedrock's JSON allows comments and trailing commas; strip those (outside strings) before parsing. */
export function parseLenientJson(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/^﻿/, '').replace(/,(\s*[}\]])/g, '$1'));
}

export const versionString = (v: unknown): string =>
  Array.isArray(v) ? v.map((n) => Number(n) || 0).join('.') : typeof v === 'string' && /^[\w.+-]{1,32}$/.test(v) ? v : '?';

/** Numeric, dot-separated comparison ("1.10.0" > "1.9.2"); non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

const clean = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/§./g, '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads a pack's identity from its manifest. Kind comes from the module types, not the folder it sits in. */
export function packFromManifest(manifest: unknown): BedrockPack | null {
  if (!manifest || typeof manifest !== 'object') return null;
  const { header, modules } = manifest as { header?: Record<string, unknown>; modules?: unknown };
  if (!header || typeof header !== 'object') return null;
  const types = (Array.isArray(modules) ? modules : []).map((m) => String((m as { type?: unknown })?.type ?? '').toLowerCase());
  const kind: BedrockPackKind | null = types.includes('resources')
    ? 'resource'
    : types.some((t) => t === 'data' || t === 'script' || t === 'javascript')
      ? 'behavior'
      : types.includes('skin_pack')
        ? 'skin'
        : types.includes('world_template')
          ? 'world_template'
          : null;
  if (!kind) return null;
  const uuid = typeof header.uuid === 'string' && UUID_RE.test(header.uuid) ? header.uuid.toLowerCase() : null;
  return {
    name: clean(header.name, 96) || 'Unnamed pack',
    description: clean(header.description, 300),
    version: versionString(header.version),
    uuid,
    kind,
    scripts: types.some((t) => t === 'script' || t === 'javascript'),
  };
}

/** "pack.name"-style keys are translated by the pack's own texts/en_US.lang ("key=value" lines). */
export function translate(value: string, lang: string): string {
  if (!/^[\w.]+$/.test(value) || !value.includes('.')) return value;
  for (const line of lang.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0 && line.slice(0, eq).trim() === value) return clean(line.slice(eq + 1).replace(/\s*##.*$/, ''), 96) || value;
  }
  return value;
}

async function readPack(dir: string): Promise<BedrockPack | null> {
  const file = path.join(dir, 'manifest.json');
  const st = await fsp.stat(file).catch(() => null);
  if (!st?.isFile() || st.size > 256 * 1024) return null;
  try {
    const pack = packFromManifest(parseLenientJson(await fsp.readFile(file, 'utf8')));
    if (pack && (pack.name.startsWith('pack.') || pack.description.startsWith('pack.'))) {
      const langFile = path.join(dir, 'texts', 'en_US.lang');
      const lang = (await fsp.stat(langFile).catch(() => null))?.size ?? Infinity;
      const text = lang <= 64 * 1024 ? await fsp.readFile(langFile, 'utf8').catch(() => '') : '';
      return { ...pack, name: translate(pack.name, text), description: translate(pack.description, text) };
    }
    return pack;
  } catch {
    return null;
  }
}

// ── Listing ──────────────────────────────────────────────────────────────────

// Worlds are addressed by opaque ids so the renderer never sends a path back.
const worldIds = new Map<string, string>();

async function readWorld(dir: string, owner: string): Promise<BedrockWorld | null> {
  const level = await fsp.stat(path.join(dir, 'level.dat')).catch(() => null);
  if (!level?.isFile()) return null;
  const name = clean(await fsp.readFile(path.join(dir, 'levelname.txt'), 'utf8').catch(() => ''), 64) || path.basename(dir);
  const iconFile = path.join(dir, 'world_icon.jpeg');
  const iconStat = await fsp.stat(iconFile).catch(() => null);
  const icon = iconStat?.isFile() && iconStat.size <= MAX_ICON_BYTES ? `data:image/jpeg;base64,${(await fsp.readFile(iconFile)).toString('base64')}` : null;
  const id = crypto.randomBytes(8).toString('hex');
  worldIds.set(id, dir);
  return { id, name, owner, lastPlayed: Math.round(level.mtimeMs), icon };
}

async function packsIn(dir: string): Promise<BedrockPack[]> {
  return (await Promise.all((await childDirs(dir)).map(readPack))).filter((p): p is BedrockPack => !!p).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listContent(): Promise<BedrockContent> {
  worldIds.clear();
  const users = await userFolders();
  const worlds: BedrockWorld[] = [];
  for (const user of [...users, SHARED]) {
    for (const dir of await childDirs(path.join(comMojang(user), 'minecraftWorlds'))) {
      const world = await readWorld(dir, ownerLabel(user, users));
      if (world) worlds.push(world);
    }
  }
  worlds.sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
  return {
    worlds,
    resourcePacks: await packsIn(path.join(comMojang(SHARED), PACK_DIRS.resource)),
    behaviorPacks: await packsIn(path.join(comMojang(SHARED), PACK_DIRS.behavior)),
  };
}

export function folderFor(which: 'worlds' | 'resource_packs' | 'behavior_packs' | 'root', firstUser: string | undefined): string {
  if (which === 'root') return need().data();
  if (which === 'worlds') return path.join(comMojang(firstUser ?? SHARED), 'minecraftWorlds');
  return path.join(comMojang(SHARED), which);
}

// ── Import ───────────────────────────────────────────────────────────────────

/**
 * What to do when an imported pack has the same uuid as one already installed. Bedrock tells packs
 * apart by uuid + version, and worlds pin the exact version they were built with.
 */
export function duplicateAction(installedVersion: string, incomingVersion: string): 'replace' | 'skip' | 'keep-both' {
  const order = compareVersions(incomingVersion, installedVersion);
  if (order > 0) return 'replace';
  return 'skip';
}

interface StagedItem {
  info: BedrockImportItem;
  dir: string;
  existingDir: string | null;
}
interface PendingImport {
  review: BedrockImportReview;
  stage: string;
  items: StagedItem[];
}
let pending: PendingImport | null = null;

async function findInstalled(kind: BedrockPackKind, uuid: string, users: string[]): Promise<{ dir: string; pack: BedrockPack } | null> {
  const owner = kind === 'world_template' ? (users[0] ?? SHARED) : SHARED;
  for (const dir of await childDirs(path.join(comMojang(owner), PACK_DIRS[kind]))) {
    const pack = await readPack(dir);
    if (pack?.uuid === uuid) return { dir, pack };
  }
  return null;
}

/** Walks a staged archive for worlds (level.dat) and packs (manifest.json), ignoring packs embedded in worlds. */
async function discover(root: string, depth = 0): Promise<{ worlds: string[]; packs: string[] }> {
  if (await isFile(path.join(root, 'level.dat'))) return { worlds: [root], packs: [] };
  if (await isFile(path.join(root, 'manifest.json'))) return { worlds: [], packs: [root] };
  const found = { worlds: [] as string[], packs: [] as string[] };
  if (depth >= 3) return found;
  for (const child of await childDirs(root)) {
    const sub = await discover(child, depth + 1);
    found.worlds.push(...sub.worlds);
    found.packs.push(...sub.packs);
  }
  return found;
}

/**
 * One unpacking budget per import, shared by the outer file and every archive nested in it, so a small
 * .mcaddon full of nested bombs can't multiply the limit. Exported so tests can lower it.
 */
export const IMPORT_LIMITS = { bytes: 2 * 1024 ** 3, entries: 20_000 };
interface Budget {
  bytes: number;
  entries: number;
}

async function extractWithin(archive: string, dest: string, budget: Budget): Promise<void> {
  if (budget.bytes <= 0 || budget.entries <= 0) throw new Error('it expands beyond the import size limit');
  const written = await safeExtract(archive, dest, { maxEntries: budget.entries, maxTotalBytes: budget.bytes });
  budget.entries -= written.length;
  for (const file of written) budget.bytes -= (await fsp.stat(file)).size;
}

/** .mcaddon files often bundle .mcpack/.mcworld archives: unpack those (one level deep) in place. */
async function expandNested(root: string, budget: Budget): Promise<void> {
  const walk = async (dir: string, depth: number): Promise<string[]> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    const out: string[] = [];
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && IMPORT_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) out.push(full);
      else if (e.isDirectory() && depth < 3) out.push(...(await walk(full, depth + 1)));
    }
    return out;
  };
  for (const [i, archive] of (await walk(root, 0)).slice(0, 20).entries()) {
    await extractWithin(archive, path.join(path.dirname(archive), `nested-${i}-${path.basename(archive, path.extname(archive))}`), budget);
    await fsp.rm(archive, { force: true });
  }
}

export async function reviewImport(file: string, gameRunning: boolean): Promise<BedrockImportReview> {
  await discardPending();
  const id = crypto.randomBytes(8).toString('hex');
  const stage = safeJoin(need().staging(), id);
  const warnings: string[] = [];
  const blockers: string[] = [];
  const items: StagedItem[] = [];
  const users = await userFolders();

  if (!IMPORT_EXTENSIONS.includes(path.extname(file).toLowerCase())) blockers.push('Only .mcpack, .mcaddon, .mcworld and .mctemplate files can be imported.');
  else {
    try {
      const budget: Budget = { ...IMPORT_LIMITS };
      await extractWithin(file, path.join(stage, 'root'), budget);
      await expandNested(path.join(stage, 'root'), budget);
      const found = await discover(path.join(stage, 'root'));
      for (const dir of found.worlds) {
        const name = clean(await fsp.readFile(path.join(dir, 'levelname.txt'), 'utf8').catch(() => ''), 64) || path.basename(file, path.extname(file));
        items.push({ info: { kind: 'world', name, version: '', uuid: null, scripts: false, existing: null }, dir, existingDir: null });
      }
      for (const dir of found.packs) {
        const pack = await readPack(dir);
        if (!pack) {
          warnings.push(`Skipped "${path.basename(dir)}": its manifest.json isn't a pack Bedrock recognises.`);
          continue;
        }
        const installed = pack.uuid ? await findInstalled(pack.kind, pack.uuid, users) : null;
        const existing = installed ? { version: installed.pack.version, action: duplicateAction(installed.pack.version, pack.version) } : null;
        items.push({ info: { kind: pack.kind, name: pack.name, version: pack.version, uuid: pack.uuid, scripts: pack.scripts, existing }, dir, existingDir: installed?.dir ?? null });
      }
    } catch (err) {
      blockers.push(`This file couldn't be read safely: ${(err as Error).message}`);
    }
  }

  if (!blockers.length && !items.length) blockers.push("No worlds or packs were found in this file. It may not be a Bedrock add-on.");
  if (items.some((i) => i.info.scripts)) warnings.push('A behaviour pack contains scripts. They run inside the game\'s sandboxed Script API, only in worlds where you turn the pack on.');
  if (items.some((i) => i.info.kind === 'world' || i.info.kind === 'world_template') && !users.length) warnings.push('No Xbox profile folder was found yet, so worlds go to the Shared folder. Start Minecraft once and sign in to create yours.');
  if (gameRunning && items.length) warnings.push('Minecraft is open. New packs show up after you restart it.');

  const review: BedrockImportReview = { id, file: path.basename(file), items: items.map((i) => i.info), worldTargets: users.length ? users.map((u) => ownerLabel(u, users)) : ['Shared'], warnings, blockers };
  pending = { review, stage, items };
  if (blockers.length) await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
  return review;
}

async function uniqueDir(parent: string, base: string): Promise<string> {
  const safe = base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 48) || 'pack';
  for (let n = 1; ; n++) {
    const candidate = safeJoin(parent, n === 1 ? safe : `${safe} (${n})`);
    if (!(await fsp.stat(candidate).catch(() => null))) return candidate;
  }
}

/** Copies the reviewed items in. Replaced packs are moved aside into the staging area's backup folder, not deleted. */
export async function confirmImport(id: string, worldTarget: number): Promise<{ imported: number; skipped: number }> {
  if (!pending || pending.review.id !== id) throw new Error('This import has expired. Choose the file again.');
  if (pending.review.blockers.length) throw new Error(pending.review.blockers[0]);
  const { stage, items } = pending;
  const users = await userFolders();
  const user = users[worldTarget] ?? users[0] ?? SHARED;
  let imported = 0;
  let skipped = 0;
  try {
    for (const item of items) {
      const { kind, existing, name } = item.info;
      if (existing?.action === 'skip') {
        skipped++;
        continue;
      }
      let dest: string;
      if (kind === 'world') {
        // Bedrock names world folders with short random ids; any unique folder name works.
        dest = safeJoin(comMojang(user), 'minecraftWorlds', crypto.randomBytes(9).toString('base64url'));
      } else {
        const parent = path.join(comMojang(kind === 'world_template' ? user : SHARED), PACK_DIRS[kind]);
        if (existing?.action === 'replace' && item.existingDir) {
          const backup = safeJoin(need().staging(), 'replaced', `${Date.now()}-${path.basename(item.existingDir)}`);
          await fsp.mkdir(path.dirname(backup), { recursive: true });
          await fsp.cp(item.existingDir, backup, { recursive: true });
          await fsp.rm(item.existingDir, { recursive: true, force: true });
        }
        dest = await uniqueDir(parent, name);
      }
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.cp(item.dir, dest, { recursive: true, errorOnExist: true, force: false });
      imported++;
    }
  } finally {
    await discardPending();
  }
  return { imported, skipped };
}

export async function discardPending() {
  if (pending) await fsp.rm(pending.stage, { recursive: true, force: true }).catch(() => {});
  pending = null;
}

// ── Export ───────────────────────────────────────────────────────────────────

export function worldDir(id: string): string {
  const dir = worldIds.get(id);
  if (!dir) throw new Error('This world is no longer listed. Refresh and try again.');
  return dir;
}

/** Zips a world folder into a .mcworld that Bedrock (on any device) can import. */
export async function exportWorld(id: string, destFile: string): Promise<void> {
  const root = worldDir(id);
  const zip = new yazl.ZipFile();
  const add = async (dir: string, rel: string) => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const entry = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await add(full, entry);
      else if (e.isFile() && e.name !== 'LOCK') zip.addFile(full, entry);
    }
  };
  await add(root, '');
  zip.end();
  const tmp = `${destFile}.${crypto.randomBytes(4).toString('hex')}.part`;
  try {
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      out.on('close', resolve);
      out.on('error', reject);
      zip.outputStream.on('error', reject).pipe(out);
    });
    await fsp.rename(tmp, destFile);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
