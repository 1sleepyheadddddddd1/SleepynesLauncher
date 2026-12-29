import type { NewsArticle, NewsBlock, NewsItem } from '@sleepynes/shared';
import { fetchJson } from './http';

// Mojang's official Java patch-notes feed (the same one the official launcher shows).
const BASE = 'https://launchercontent.mojang.com';
const FEED = `${BASE}/v2/javaPatchNotes.json`;
const CACHE_MS = 30 * 60_000;

interface FeedEntry {
  id: string;
  title: string;
  version: string;
  type: string;
  date: string;
  image?: { url?: string };
  contentPath?: string;
}

let cache: { at: number; entries: FeedEntry[] } | undefined;

async function entries(): Promise<FeedEntry[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.entries;
  const feed = await fetchJson<{ entries?: FeedEntry[] }>(FEED);
  const list = (feed.entries ?? []).filter(
    (e) => typeof e.id === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(e.id) && typeof e.title === 'string' && (e.type === 'release' || e.type === 'snapshot'),
  );
  cache = { at: Date.now(), entries: list };
  return list;
}

// Only Mojang-hosted images, as absolute HTTPS URLs (the CSP allows exactly this host).
function imageUrl(entry: FeedEntry): string | null {
  const url = entry.image?.url;
  return typeof url === 'string' && /^\/v2\/images\/[\w.%-]+$/.test(url) ? `${BASE}${url}` : null;
}

const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);

export async function listNews({ includeSnapshots }: { includeSnapshots: boolean }): Promise<NewsItem[]> {
  return (await entries())
    .filter((e) => includeSnapshots || e.type === 'release')
    .slice(0, 8)
    .map((e) => ({ id: e.id, title: clip(e.title, 120), version: clip(e.version, 40), type: e.type as NewsItem['type'], date: clip(e.date, 40), image: imageUrl(e) }));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/**
 * Turns patch-note HTML into plain text blocks. Remote HTML is never rendered: the result is text that
 * React escapes. The feed doesn't close <p>/<li> tags, so blocks are cut at every block-level tag.
 */
export function htmlToBlocks(html: string): NewsBlock[] {
  const blocks: NewsBlock[] = [];
  const TOKEN = /<(\/?)(h[1-6]|p|li|ul|ol|div|br|table|tr)\b[^>]*>/gi;
  let kind: NewsBlock['kind'] = 'p';
  let last = 0;
  let buffer = '';
  const flush = () => {
    const text = decodeEntities(buffer.replace(/<[^>]*>/g, ''))
      .replace(/[ \t\r\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .trim();
    if (text && blocks.length < 400) blocks.push({ kind, text: text.slice(0, 2000) });
    buffer = '';
  };
  for (const m of html.matchAll(TOKEN)) {
    buffer += html.slice(last, m.index);
    last = m.index + m[0].length;
    const [, closing, tag = ''] = m;
    if (tag.toLowerCase() === 'br') {
      buffer += '\n';
      continue;
    }
    flush();
    const t = tag.toLowerCase();
    kind = closing ? 'p' : t.startsWith('h') ? 'h' : t === 'li' ? 'li' : 'p';
  }
  buffer += html.slice(last);
  flush();
  return blocks;
}

export async function getArticle(id: string): Promise<NewsArticle> {
  const entry = (await entries()).find((e) => e.id === id);
  // Only paths taken from the feed itself, in the expected folder; never a path supplied by the caller.
  if (!entry?.contentPath || !/^javaPatchNotes\/[\w.-]+\.json$/.test(entry.contentPath)) throw new Error('That article is not available');
  const article = await fetchJson<{ body?: string }>(`${BASE}/v2/${entry.contentPath}`);
  return {
    id: entry.id,
    title: clip(entry.title, 120),
    version: clip(entry.version, 40),
    date: clip(entry.date, 40),
    image: imageUrl(entry),
    blocks: htmlToBlocks(clip(article.body, 500_000)),
  };
}
