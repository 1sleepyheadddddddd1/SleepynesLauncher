import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import type { LaunchRecordSummary } from '@sleepynes/shared';

// Local launch history used to compare a failed launch with the last one that worked.
// Stored only on this PC (userData/diagnostics/launches.json), never uploaded.

const Record = z.object({
  id: z.string(),
  at: z.number(),
  profileId: z.string(),
  profileName: z.string().max(64),
  gameVersion: z.string().max(64).nullable(),
  loader: z.enum(['vanilla', 'fabric', 'forge', 'neoforge']),
  outcome: z.enum(['worked', 'crashed', 'failed-to-start', 'closed-by-user']),
  exitCode: z.number().nullable(),
  /** Enabled jar file names in the mods folder at launch time. */
  mods: z.array(z.string().max(255)).max(2000),
  fixesApplied: z.array(z.string().max(200)).max(50),
});
export type LaunchRecord = z.infer<typeof Record>;
const MAX_RECORDS = 50;

let dir = '';
export function setRecordsDir(d: string) {
  dir = d;
}
const file = () => path.join(dir, 'launches.json');

export async function readRecords(): Promise<LaunchRecord[]> {
  if (!dir) return [];
  const raw: unknown = await fsp.readFile(file(), 'utf8').then(JSON.parse).catch(() => []);
  return (Array.isArray(raw) ? raw : []).map((r) => Record.safeParse(r)).filter((r) => r.success).map((r) => r.data);
}

async function writeRecords(records: LaunchRecord[]) {
  if (!dir) return;
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file(), JSON.stringify(records.slice(-MAX_RECORDS), null, 2));
}

export async function addRecord(record: Omit<LaunchRecord, 'id' | 'fixesApplied'>): Promise<LaunchRecord> {
  const full: LaunchRecord = { ...record, id: crypto.randomBytes(8).toString('hex'), fixesApplied: [] };
  await writeRecords([...(await readRecords()), full]);
  return full;
}

/** Notes an approved fix on the newest record for a profile (the result log asked for by the brief). */
export async function noteFix(profileId: string, label: string) {
  const records = await readRecords();
  const latest = [...records].reverse().find((r) => r.profileId === profileId);
  if (!latest) return;
  latest.fixesApplied = [...latest.fixesApplied, label].slice(-50);
  await writeRecords(records);
}

/** What changed in the mods folder between the last working launch of a profile and the given one. */
export function diffSinceWorking(records: LaunchRecord[], profileId: string, current: string[]) {
  const working = [...records].reverse().find((r) => r.profileId === profileId && r.outcome === 'worked');
  if (!working) return null;
  const before = new Set(working.mods);
  const now = new Set(current);
  return { lastWorkingAt: working.at, added: current.filter((m) => !before.has(m)), removed: working.mods.filter((m) => !now.has(m)) };
}

/** Failed launches in a row for a profile, counting back from the newest record. */
export function consecutiveFailures(records: LaunchRecord[], profileId: string): number {
  let n = 0;
  for (const r of [...records].reverse()) {
    if (r.profileId !== profileId || r.outcome === 'closed-by-user') continue;
    if (r.outcome === 'worked') break;
    n++;
  }
  return n;
}

export function summarize(r: LaunchRecord): LaunchRecordSummary {
  return { at: r.at, profileName: r.profileName, gameVersion: r.gameVersion, loader: r.loader, outcome: r.outcome, exitCode: r.exitCode, fixesApplied: r.fixesApplied };
}
