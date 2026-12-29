import type { ModProject, ModSearchHit, ModSearchQuery, ModVersionInfo, NewsBlock } from '@sleepynes/shared';
import { fetchJson } from '../net/http';
import type { ModrinthVersion } from './modpack';

// Modrinth's public API (no key needed). Requests carry the launcher's User-Agent as Modrinth asks,
// and stay far below its 300 requests/minute limit thanks to small caches.
export const MODRINTH_API = 'https://api.modrinth.com/v2';
const ID_RE = /^[A-Za-z0-9]{8}$/;
const CACHE_MS = 10 * 60_000;

const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);
// Images are only ever shown from Modrinth's CDN (the CSP allows exactly that host).
export const cdnUrl = (u: unknown): string | null => (typeof u === 'string' && /^https:\/\/cdn\.modrinth\.com\/[\w./%-]+$/.test(u) ? u : null);

interface RawHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  icon_url: string | null;
  downloads: number;
  follows: number;
  date_modified: string;
  display_categories?: string[];
  categories?: string[];
}

export async function searchMods(q: ModSearchQuery, loader: string, gameVersion: string): Promise<{ hits: ModSearchHit[]; total: number }> {
  // Facets: AND between groups. Loader + version filters mean every hit lists a build for this profile.
  const facets = [[`categories:${loader}`], [`versions:${gameVersion}`], ['project_type:mod'], ...q.categories.map((c) => [`categories:${c}`])];
  const params = new URLSearchParams({ query: q.query, facets: JSON.stringify(facets), index: q.sort, offset: String(q.offset), limit: '20' });
  const res = await fetchJson<{ hits: RawHit[]; total_hits: number }>(`${MODRINTH_API}/search?${params}`);
  const hits = (res.hits ?? [])
    .filter((h) => ID_RE.test(h.project_id))
    .map(
      (h): ModSearchHit => ({
        id: h.project_id,
        slug: clip(h.slug, 64),
        title: clip(h.title, 128),
        description: clip(h.description, 300),
        author: clip(h.author, 64),
        icon: cdnUrl(h.icon_url),
        downloads: Number(h.downloads) || 0,
        follows: Number(h.follows) || 0,
        updated: clip(h.date_modified, 40),
        categories: (h.display_categories ?? h.categories ?? []).filter((c) => /^[a-z0-9-]{1,32}$/.test(c) && !['fabric', 'forge', 'neoforge', 'quilt'].includes(c)).slice(0, 6),
        compatible: true,
      }),
    );
  return { hits, total: Number(res.total_hits) || 0 };
}

let categoriesCache: Promise<string[]> | undefined;
export function modCategories(): Promise<string[]> {
  categoriesCache ??= fetchJson<{ name: string; project_type: string; header: string }[]>(`${MODRINTH_API}/tag/category`)
    .then((cats) =>
      cats
        .filter((c) => c.project_type === 'mod' && c.header === 'categories' && /^[a-z0-9-]{1,32}$/.test(c.name))
        .map((c) => c.name)
        .sort(),
    )
    .catch((err) => {
      categoriesCache = undefined;
      throw err;
    });
  return categoriesCache;
}

/**
 * Project descriptions are Markdown with embedded HTML and remote images. They are reduced to plain text
 * blocks (headings, paragraphs, list items); links keep only their text, images and badges are dropped.
 * Nothing from the description is ever rendered as HTML.
 */
export function markdownToBlocks(markdown: string): NewsBlock[] {
  const text = markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(br|\/p|\/div|\/h\d|\/li)\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '') // remaining HTML tags (their text content stays)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '') // linked images (badges)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> their text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[*_`~]{1,3}([^*_`~\n]+)[*_`~]{1,3}/g, '$1');

  const blocks: NewsBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    const p = paragraph.join(' ').replace(/\s+/g, ' ').trim();
    if (p) blocks.push({ kind: 'p', text: p.slice(0, 2000) });
    paragraph = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    if (blocks.length >= 300) break;
    if (!line || /^[-=*_]{3,}$/.test(line) || /^\|?[-: |]+\|?$/.test(line)) {
      flush();
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      if (heading[1]!.trim()) blocks.push({ kind: 'h', text: heading[1]!.trim().slice(0, 200) });
    } else if (item) {
      flush();
      if (item[1]!.trim()) blocks.push({ kind: 'li', text: item[1]!.trim().slice(0, 2000) });
    } else {
      paragraph.push(line.replace(/^>\s?/, '').replace(/\|/g, ' '));
    }
  }
  flush();
  return blocks;
}

const projectCache = new Map<string, { at: number; value: Promise<ModProject> }>();
const LINK_HOSTS = /^https:\/\/([\w-]+\.)*(github\.com|gitlab\.com|codeberg\.org|modrinth\.com|discord\.gg|discord\.com)\//;

export function getProject(id: string): Promise<ModProject> {
  const hit = projectCache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = fetchJson<Record<string, unknown>>(`${MODRINTH_API}/project/${encodeURIComponent(id)}`).then((p): ModProject => {
    if (!ID_RE.test(String(p.id))) throw new Error('Modrinth returned an invalid project');
    const license = p.license as { id?: string; name?: string } | undefined;
    const links: { label: string; url: string }[] = [{ label: 'Modrinth', url: `https://modrinth.com/mod/${encodeURIComponent(String(p.slug ?? p.id))}` }];
    for (const [label, key] of [['Source', 'source_url'], ['Issues', 'issues_url'], ['Wiki', 'wiki_url'], ['Discord', 'discord_url']] as const) {
      const url = p[key];
      if (typeof url === 'string' && LINK_HOSTS.test(url)) links.push({ label, url: url.slice(0, 300) });
    }
    return {
      id: String(p.id),
      slug: clip(p.slug, 64),
      title: clip(p.title, 128),
      description: clip(p.description, 400),
      icon: cdnUrl(p.icon_url),
      downloads: Number(p.downloads) || 0,
      follows: Number(p.followers) || 0,
      updated: clip(p.updated, 40),
      categories: ((p.categories as string[]) ?? []).filter((c) => /^[a-z0-9-]{1,32}$/.test(c)).slice(0, 10),
      loaders: ((p.loaders as string[]) ?? []).filter((l) => /^[a-z0-9-]{1,32}$/.test(l)),
      gameVersions: ((p.game_versions as string[]) ?? []).filter((v) => /^[\w.-]{1,40}$/.test(v)).slice(-400),
      license: license?.name ? clip(license.name, 120) : license?.id ? clip(license.id, 60) : null,
      clientSide: clip(p.client_side, 20),
      serverSide: clip(p.server_side, 20),
      gallery: ((p.gallery as { url?: string; title?: string | null; ordering?: number }[]) ?? [])
        .sort((a, b) => (a.ordering ?? 0) - (b.ordering ?? 0))
        .map((g) => ({ url: cdnUrl(g.url), title: g.title ? clip(g.title, 120) : null }))
        .filter((g): g is { url: string; title: string | null } => !!g.url)
        .slice(0, 12),
      body: markdownToBlocks(clip(p.body, 200_000)),
      links,
    };
  });
  value.catch(() => projectCache.delete(id));
  projectCache.set(id, { at: Date.now(), value });
  return value;
}

export async function projectVersionsFor(id: string, loader: string, gameVersion: string): Promise<ModrinthVersion[]> {
  const params = new URLSearchParams({ loaders: JSON.stringify([loader]), game_versions: JSON.stringify([gameVersion]) });
  const versions = await fetchJson<ModrinthVersion[]>(`${MODRINTH_API}/project/${encodeURIComponent(id)}/version?${params}`);
  return versions.filter((v) => ID_RE.test(v.id) && ID_RE.test(v.project_id));
}

export async function getVersion(id: string): Promise<ModrinthVersion> {
  const v = await fetchJson<ModrinthVersion>(`${MODRINTH_API}/version/${encodeURIComponent(id)}`);
  if (!ID_RE.test(v.id) || !ID_RE.test(v.project_id)) throw new Error('Modrinth returned an invalid version');
  return v;
}

export function toVersionInfo(v: ModrinthVersion): ModVersionInfo {
  return {
    id: v.id,
    name: clip(v.name, 128),
    versionNumber: clip(v.version_number, 64),
    type: v.version_type,
    published: clip(v.date_published, 40),
    loaders: (v.loaders ?? []).slice(0, 10),
    gameVersions: (v.game_versions ?? []).slice(0, 60),
    downloads: Number(v.downloads) || 0,
    requiredDependencies: (v.dependencies ?? []).filter((d) => d.dependency_type === 'required').length,
  };
}

/** Latest matching version per installed file, identified by its SHA-512 (one request for all mods). */
export async function latestForHashes(hashes: string[], loader: string, gameVersion: string): Promise<Record<string, ModrinthVersion>> {
  if (hashes.length === 0) return {};
  return fetchJson<Record<string, ModrinthVersion>>(`${MODRINTH_API}/version_files/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hashes, algorithm: 'sha512', loaders: [loader], game_versions: [gameVersion] }),
  });
}
