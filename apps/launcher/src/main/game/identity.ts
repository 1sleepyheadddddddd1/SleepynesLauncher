import crypto from 'node:crypto';

// Same algorithm as Java's UUID.nameUUIDFromBytes("OfflinePlayer:" + name), which offline-mode servers use.
// Matching it exactly means a player keeps the same inventory/position on the server between sessions.
export function offlineUuid(name: string): string {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
  hash[6] = (hash[6]! & 0x0f) | 0x30;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  return hash.toString('hex');
}

// Server JSON files (whitelist.json, ops.json) want the dashed 8-4-4-4-12 form.
export const dashed = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

export interface ParsedAddress {
  host: string;
  port: number;
  explicitPort: boolean;
}

// "play.example.com", "192.168.1.20:25570", "[::1]:25565" -> { host, port, explicitPort }
export function parseAddress(address: string | undefined | null): ParsedAddress | null {
  const text = String(address ?? '').trim();
  if (!text) return null;
  const m = text.match(/^\[([^\]]+)\](?::(\d+))?$/) ?? text.match(/^([^:\s]+)(?::(\d+))?$/);
  if (!m) throw new Error(`"${text}" is not a valid server address`);
  const port = m[2] ? Number(m[2]) : 25565;
  if (port < 1 || port > 65535) throw new Error(`Port ${port} is out of range`);
  return { host: m[1]!, port, explicitPort: Boolean(m[2]) };
}
