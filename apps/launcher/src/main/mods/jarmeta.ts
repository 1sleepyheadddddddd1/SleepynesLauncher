import fsp from 'node:fs/promises';
import path from 'node:path';
import { readZipEntry } from '../security/safe-extract';

export type JarLoader = 'fabric' | 'quilt' | 'forge' | 'neoforge';

export interface JarMeta {
  loader: JarLoader;
  id: string;
  name: string;
  version: string;
  /** Mod ids this jar says it needs (platform ids like minecraft/java/loader removed). */
  requires: string[];
  /** Ids this jar satisfies for others (its own id plus declared "provides"). */
  provides: string[];
}

// Dependencies every launch already satisfies; never reported as missing.
const PLATFORM_IDS = new Set(['minecraft', 'java', 'fabricloader', 'fabric-loader', 'quilt_loader', 'forge', 'neoforge', 'fml', 'javafml']);
const ID_RE = /^[a-z0-9_.-]{1,64}$/i;
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);

/** Minimal reader for the few keys Forge/NeoForge mods.toml files use; not a general TOML parser. */
export function parseModsToml(toml: string): { id: string; name: string; version: string; requires: string[] } | null {
  const text = toml.replace(/\r\n?/g, '\n');
  const modsBlock = /\[\[mods\]\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1] ?? '';
  const key = (block: string, k: string) => new RegExp(`^\\s*${k}\\s*=\\s*["']([^"'\\n]*)["']`, 'm').exec(block)?.[1];
  const id = key(modsBlock, 'modId');
  if (!id || !ID_RE.test(id)) return null;
  const requires: string[] = [];
  for (const m of text.matchAll(/\[\[dependencies\.[^\]]+\]\]([\s\S]*?)(?=\n\[|$)/g)) {
    const block = m[1]!;
    const dep = key(block, 'modId');
    // Forge: mandatory=true; NeoForge: type="required".
    const required = /^\s*mandatory\s*=\s*true/m.test(block) || key(block, 'type')?.toLowerCase() === 'required';
    if (dep && required && ID_RE.test(dep) && !PLATFORM_IDS.has(dep.toLowerCase())) requires.push(dep);
  }
  return { id, name: clip(key(modsBlock, 'displayName') ?? id, 80), version: clip(key(modsBlock, 'version') ?? '', 64), requires: [...new Set(requires)] };
}

/**
 * Reads a jar's own metadata (fabric.mod.json, quilt.mod.json, META-INF/neoforge.mods.toml or
 * META-INF/mods.toml) to learn which loader it is for, its id, version and required dependencies.
 * Returns null when the file isn't a recognisable mod. Nothing in the jar is executed.
 */
export async function readJarMeta(file: string): Promise<JarMeta | null> {
  const fabric = await readZipEntry(file, 'fabric.mod.json', 512 * 1024);
  if (fabric) {
    let json: Record<string, unknown>;
    try {
      // Some mods ship JSON with stray control characters (e.g. raw newlines in strings).
      json = JSON.parse(fabric.toString('utf8').replace(/[\u0000-\u001f]+/g, ' '));
    } catch {
      return null;
    }
    const id = String(json.id ?? '');
    if (!ID_RE.test(id)) return null;
    const depends = json.depends && typeof json.depends === 'object' ? Object.keys(json.depends) : [];
    const provides = Array.isArray(json.provides) ? json.provides.filter((p): p is string => typeof p === 'string' && ID_RE.test(p)) : [];
    return {
      loader: 'fabric',
      id,
      name: clip(json.name ?? id, 80),
      version: clip(json.version, 64),
      requires: depends.filter((d) => ID_RE.test(d) && !PLATFORM_IDS.has(d.toLowerCase())),
      provides: [id, ...provides],
    };
  }
  if (await readZipEntry(file, 'quilt.mod.json', 512 * 1024)) {
    return { loader: 'quilt', id: path.basename(file), name: path.basename(file), version: '', requires: [], provides: [] };
  }
  for (const [entry, loader] of [['META-INF/neoforge.mods.toml', 'neoforge'], ['META-INF/mods.toml', 'forge']] as const) {
    const toml = await readZipEntry(file, entry, 512 * 1024);
    if (!toml) continue;
    const parsed = parseModsToml(toml.toString('utf8'));
    if (parsed) return { loader, ...parsed, provides: [parsed.id] };
  }
  return null;
}

/** Ids provided by the jars already in a mods folder (enabled ones only); used to spot missing dependencies. */
export async function providedIds(modsDir: string): Promise<Map<string, string>> {
  const provided = new Map<string, string>();
  const names = await fsp.readdir(modsDir).catch(() => [] as string[]);
  for (const name of names.filter((n) => /\.jar$/i.test(n))) {
    const meta = await readJarMeta(path.join(modsDir, name)).catch(() => null);
    for (const id of meta?.provides ?? []) provided.set(id.toLowerCase(), name);
  }
  return provided;
}
