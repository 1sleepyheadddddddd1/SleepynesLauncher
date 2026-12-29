import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Diagnosis, Finding, InstallProfile, Settings } from '@sleepynes/shared';
import { paths } from '../paths';
import { packModIds } from '../config';
import { readJarMeta, providedIds } from '../mods/jarmeta';
import { readManifest, setModEnabled, unavailableReason } from '../mods/manager';
import { analyzeLog, extractStackTrace, redact, type FixSpec, type RawFinding } from './rules';
import { addRecord, consecutiveFailures, diffSinceWorking, noteFix, readRecords, summarize, type LaunchRecord } from './records';

const MAX_CAPTURE_LINES = 20_000;

// ── Capturing a launch ────────────────────────────────────────────────────────

interface Capture {
  profile: InstallProfile;
  settings: Settings;
  startedAt: number;
  lines: string[];
  ready: boolean;
  closedByUser: boolean;
  error: string | null;
  exitCode: number | null;
  mods: string[];
}
let current: Capture | null = null;
let last: Capture | null = null;

async function enabledJars(profile: InstallProfile): Promise<string[]> {
  const names = await fsp.readdir(path.join(paths.profileDir(profile), 'mods')).catch(() => [] as string[]);
  return names.filter((n) => /\.jar$/i.test(n)).sort();
}

export async function startCapture(settings: Settings, profile: InstallProfile) {
  current = { profile, settings, startedAt: Date.now(), lines: [], ready: false, closedByUser: false, error: null, exitCode: null, mods: await enabledJars(profile) };
}
export function captureLine(line: string) {
  if (!current) return;
  current.lines.push(line);
  if (current.lines.length > MAX_CAPTURE_LINES) current.lines.splice(0, current.lines.length - MAX_CAPTURE_LINES);
}
export const markReady = () => current && (current.ready = true);
export const markClosedByUser = () => current && (current.closedByUser = true);

/** Records how a launch ended (failed to start, crashed, worked, or closed by the user). */
export async function finishCapture({ exitCode, error }: { exitCode: number | null; error?: string }): Promise<LaunchRecord['outcome'] | null> {
  const c = current;
  if (!c) return null;
  current = null;
  c.exitCode = exitCode;
  c.error = error ?? null;
  // The mod list as the launch actually used it (the pack may have changed it during preparation).
  c.mods = await enabledJars(c.profile);
  const outcome: LaunchRecord['outcome'] = error ? 'failed-to-start' : c.closedByUser ? 'closed-by-user' : c.ready && (exitCode === 0 || exitCode === null) ? 'worked' : !c.ready && exitCode === 0 ? 'closed-by-user' : 'crashed';
  last = c;
  await addRecord({ at: c.startedAt, profileId: c.profile.id, profileName: c.profile.name.slice(0, 64), gameVersion: c.profile.gameVersion, loader: c.profile.loader, outcome, exitCode, mods: c.mods });
  return outcome;
}

// ── Diagnoses ─────────────────────────────────────────────────────────────────

interface StoredDiagnosis {
  diagnosis: Diagnosis;
  profileId: string;
  fixes: FixSpec[];
  /** Fix indexes already applied; each fix runs at most once. */
  applied: Set<number>;
}
const diagnoses = new Map<string, StoredDiagnosis>();
const newId = () => crypto.randomBytes(8).toString('hex');

function finalize(raw: RawFinding[], redactText: (s: string) => string): { findings: Finding[]; fixes: FixSpec[] } {
  const fixes: FixSpec[] = [];
  const findings = raw.map((f) => ({
    id: newId(),
    severity: f.severity,
    category: f.category,
    title: redactText(f.title),
    explanation: redactText(f.explanation),
    evidence: f.evidence.map(redactText),
    mods: f.mods,
    actions: f.fixes.map((fix) => {
      fixes.push(fix);
      return { index: fixes.length - 1, label: fix.label, description: fix.description, kind: fix.kind, query: fix.kind === 'search-mod' ? fix.query : undefined };
    }),
  }));
  return { findings, fixes };
}

async function newestCrashReport(gameDir: string, since: number): Promise<string> {
  const dir = path.join(gameDir, 'crash-reports');
  const names = await fsp.readdir(dir).catch(() => [] as string[]);
  let best: { file: string; mtime: number } | null = null;
  for (const n of names.filter((x) => x.endsWith('.txt'))) {
    const st = await fsp.stat(path.join(dir, n)).catch(() => null);
    if (st && st.mtimeMs >= since - 5000 && (!best || st.mtimeMs > best.mtime)) best = { file: path.join(dir, n), mtime: st.mtimeMs };
  }
  if (!best) return '';
  const fh = await fsp.open(best.file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(512 * 1024, (await fh.stat()).size));
    await fh.read(buf, 0, buf.length, 0);
    return buf.toString('utf8');
  } finally {
    await fh.close();
  }
}

async function modIdMap(modsDir: string): Promise<Map<string, string>> {
  return providedIds(modsDir).catch(() => new Map<string, string>());
}

function buildReport(c: { profile: InstallProfile; settings: Settings; exitCode: number | null; startedAt: number }, findings: Finding[], since: Diagnosis['sinceLastWorking'], logTail: string[], stack: string[], appVersion: string, redactText: (s: string) => string): string {
  const p = c.profile;
  const out = [
    'SleepynesLauncher diagnostic report',
    `Launcher ${appVersion} · Windows ${os.release()} ${process.arch} · RAM ${Math.round(os.totalmem() / 1024 ** 3)} GB`,
    `Minecraft ${p.gameVersion ?? '?'} · ${p.loader} · memory ${p.memoryMb ?? c.settings.memoryMb} MB · JVM preset ${p.jvmPreset} · Java ${c.settings.javaPath ? 'custom' : 'automatic'}`,
    `Launch at ${new Date(c.startedAt).toISOString()} · exit code ${c.exitCode ?? 'none'}`,
    '',
    'Findings:',
    ...(findings.length ? findings.map((f) => `- [${f.category}] ${f.title}${f.mods.length ? ` (mods: ${f.mods.join(', ')})` : ''}`) : ['- none recognised']),
  ];
  if (since) out.push('', `Since the last working launch (${new Date(since.lastWorkingAt).toISOString()}):`, `  added: ${since.added.join(', ') || 'nothing'}`, `  removed: ${since.removed.join(', ') || 'nothing'}`);
  if (stack.length) out.push('', 'Stack trace:', ...stack);
  out.push('', `Last ${logTail.length} log lines:`, ...logTail);
  return redactText(out.join('\n'));
}

export async function analyzeLastCrash({ appVersion, player }: { appVersion: string; player: string | null }): Promise<Diagnosis | null> {
  const c = last;
  if (!c) return null;
  const gameDir = paths.profileDir(c.profile);
  const crashReport = await newestCrashReport(gameDir, c.startedAt);
  const text = [...c.lines, c.error ? `[launcher] ${c.error}` : '', crashReport].join('\n');
  const redactText = (s: string) => redact(s, { home: os.homedir(), player });
  const raw = analyzeLog(text, {
    loader: c.profile.loader,
    gameVersion: c.profile.gameVersion,
    memoryMb: c.profile.memoryMb ?? c.settings.memoryMb,
    totalMemoryMb: Math.floor(os.totalmem() / 1024 / 1024),
    customJava: Boolean(c.settings.javaPath),
    modFiles: await modIdMap(path.join(gameDir, 'mods')),
  });
  const records = await readRecords();
  const since = diffSinceWorking(records.slice(0, -1), c.profile.id, c.mods);
  const recent = since && since.added.length ? since.added : [];
  const { findings, fixes } = finalize(raw, redactText);
  if (recent.length && !findings.some((f) => f.category === 'missing-dependency' && f.actions.some((a) => a.kind === 'disable-mod'))) {
    fixes.push({ kind: 'disable-recent', label: `Disable the ${recent.length} mod${recent.length > 1 ? 's' : ''} added since the last working launch`, description: `Disables ${recent.join(', ')} (renamed to .disabled, undo any time in Mods, under History). If the game then starts, one of them caused the crash.`, files: recent });
    findings.push({ id: newId(), severity: 'info', category: 'unknown', title: 'Mods changed since the last launch that worked', explanation: `Added since then: ${recent.join(', ')}. New mods are the most common cause of a new crash.`, evidence: [], mods: recent, actions: [{ index: fixes.length - 1, label: fixes.at(-1)!.label, description: fixes.at(-1)!.description, kind: 'disable-recent' }] });
  }
  const stack = extractStackTrace(text).map(redactText);
  const diagnosis: Diagnosis = {
    id: newId(),
    kind: 'crash',
    createdAt: Date.now(),
    profileName: c.profile.name,
    gameVersion: c.profile.gameVersion,
    loader: c.profile.loader,
    exitCode: c.exitCode,
    findings,
    sinceLastWorking: since,
    consecutiveFailures: consecutiveFailures(records, c.profile.id),
    report: buildReport(c, findings, since, c.lines.slice(-200), stack, appVersion, redactText),
  };
  diagnoses.set(diagnosis.id, { diagnosis, profileId: c.profile.id, fixes, applied: new Set() });
  return diagnosis;
}

const execFileAsync = promisify(execFile);
async function javaMajor(javaPath: string): Promise<number | null> {
  const probe = path.join(path.dirname(javaPath), process.platform === 'win32' ? 'java.exe' : 'java');
  const out = await execFileAsync(probe, ['-version'], { timeout: 10_000, windowsHide: true }).catch(() => null);
  const m = out && /version "(\d+)(?:\.(\d+))?/.exec(`${out.stderr}${out.stdout}`);
  if (!m) return null;
  return m[1] === '1' ? Number(m[2]) : Number(m[1]);
}

/**
 * Checks a profile before launching: unreadable or non-mod jars, mods for another loader, duplicate mod
 * ids, declared dependencies nothing provides, memory outside safe limits and a custom Java that is
 * older than the Minecraft version requires. Reads files only; changes nothing.
 */
export async function checkProfile({ settings, profile, player, appVersion }: { settings: Settings; profile: InstallProfile; player: string | null; appVersion: string }): Promise<Diagnosis> {
  const raw: RawFinding[] = [];
  const redactText = (s: string) => redact(s, { home: os.homedir(), player });
  const gameDir = paths.profileDir(profile);
  const modsDir = path.join(gameDir, 'mods');
  const disable = (file: string, why: string): FixSpec => ({ kind: 'disable-mod', label: `Disable ${file}`, description: `Renames ${file} to ${file}.disabled so Minecraft skips it (${why}). Undo any time in Mods, under History.`, file });

  if (!unavailableReason(profile)) {
    const names = (await fsp.readdir(modsDir).catch(() => [] as string[])).filter((n) => /\.jar$/i.test(n));
    const byId = new Map<string, string[]>();
    // Enabled performance-pack mods are synced at launch, so they count as installed for dependency checks.
    const provided = new Set<string>(packModIds(profile));
    const metas: { file: string; meta: NonNullable<Awaited<ReturnType<typeof readJarMeta>>> }[] = [];
    for (const file of names) {
      const meta = await readJarMeta(path.join(modsDir, file)).catch(() => null);
      if (!meta) {
        raw.push({ category: 'invalid-mod-file', severity: 'error', title: `${file} isn't a loadable mod`, explanation: "It can't be read as a Fabric, Forge or NeoForge mod. It may be damaged, or a library that doesn't belong in the mods folder.", evidence: [], mods: [file], fixes: [disable(file, "it can't be read as a mod")] });
        continue;
      }
      metas.push({ file, meta });
      for (const id of meta.provides) provided.add(id.toLowerCase());
      byId.set(meta.id.toLowerCase(), [...(byId.get(meta.id.toLowerCase()) ?? []), file]);
      if (meta.loader !== profile.loader && !(meta.loader === 'forge' && profile.loader === 'neoforge')) {
        raw.push({ category: 'wrong-loader', severity: 'error', title: `${file} is a ${meta.loader} mod`, explanation: `This profile runs ${profile.loader}, so ${meta.name} won't load and may stop the game from starting.`, evidence: [], mods: [meta.name], fixes: [disable(file, `it's for ${meta.loader}`)] });
      }
    }
    for (const [id, files] of byId) {
      if (files.length < 2) continue;
      raw.push({ category: 'duplicate-mod', severity: 'error', title: `${id} is installed ${files.length} times`, explanation: `${files.join(' and ')} are the same mod. Keep the newest one; two copies stop the game from starting.`, evidence: [], mods: files, fixes: files.slice(0, -1).map((f) => disable(f, 'it is a duplicate')) });
    }
    for (const { file, meta } of metas) {
      // "fabric" is the old id of Fabric API, which the pack always provides on Fabric profiles.
      const missing = meta.requires.filter((d) => !provided.has(d.toLowerCase()) && !(profile.loader === 'fabric' && d === 'fabric'));
      if (missing.length) raw.push({ category: 'missing-dependency', severity: 'error', title: `${meta.name} needs ${missing.join(', ')}`, explanation: `${meta.name} declares required mods that aren't installed: ${missing.join(', ')}.`, evidence: [], mods: [meta.name], fixes: [...missing.slice(0, 2).map((d): FixSpec => ({ kind: 'search-mod', label: `Find ${d}`, description: `Opens the mod browser searching for "${d}".`, query: d })), disable(file, `it needs ${missing[0]}`)] });
    }
  }

  const totalMb = Math.floor(os.totalmem() / 1024 / 1024);
  const memory = profile.memoryMb ?? settings.memoryMb;
  const safeMax = Math.floor((totalMb * 0.75) / 512) * 512;
  if (memory > totalMb * 0.85) raw.push({ category: 'memory', severity: 'warning', title: 'More memory than this PC can spare', explanation: `This profile asks for ${(memory / 1024).toFixed(1)} GB of ${(totalMb / 1024).toFixed(1)} GB. Windows needs some too; the launcher caps it at 85%, but ${(safeMax / 1024).toFixed(1)} GB is a safer setting.`, evidence: [], mods: [], fixes: [{ kind: 'set-memory', label: `Set ${(safeMax / 1024).toFixed(1)} GB`, description: `Sets this profile's memory to ${(safeMax / 1024).toFixed(1)} GB.`, memoryMb: safeMax }] });
  const modCount = (await readManifest({ gameDir }).catch(() => ({ mods: [] }))).mods.length;
  if (memory < 3072 && modCount >= 40) raw.push({ category: 'memory', severity: 'warning', title: 'Probably too little memory for this many mods', explanation: `${modCount} mods with ${(memory / 1024).toFixed(1)} GB often runs out of memory.`, evidence: [], mods: [], fixes: [{ kind: 'set-memory', label: 'Set 6 GB', description: "Sets this profile's memory to 6 GB.", memoryMb: Math.min(6144, safeMax) }] });

  if (settings.javaPath && profile.gameVersion) {
    const versionJson = await fsp.readFile(path.join(paths.versions(), profile.gameVersion, `${profile.gameVersion}.json`), 'utf8').then(JSON.parse).catch(() => null);
    const need = Number(versionJson?.javaVersion?.majorVersion) || null;
    const have = await javaMajor(settings.javaPath);
    if (need && have && have < need) raw.push({ category: 'java-version', severity: 'error', title: `Custom Java ${have} is too old for Minecraft ${profile.gameVersion}`, explanation: `This version needs Java ${need}.`, evidence: [], mods: [], fixes: [{ kind: 'use-auto-java', label: 'Use automatic Java', description: 'Clears the custom Java path so the launcher uses the version Mojang specifies.' }] });
  }

  const { findings, fixes } = finalize(raw, redactText);
  const records = await readRecords();
  const diagnosis: Diagnosis = {
    id: newId(),
    kind: 'check',
    createdAt: Date.now(),
    profileName: profile.name,
    gameVersion: profile.gameVersion,
    loader: profile.loader,
    exitCode: null,
    findings,
    sinceLastWorking: null,
    consecutiveFailures: consecutiveFailures(records, profile.id),
    report: buildReport({ profile, settings, exitCode: null, startedAt: Date.now() }, findings, null, [], [], appVersion, redactText),
  };
  diagnoses.set(diagnosis.id, { diagnosis, profileId: profile.id, fixes, applied: new Set() });
  return diagnosis;
}

export { setRecordsDir as setRecordsDirFor } from './records';
export async function launchHistory() {
  return (await readRecords()).map(summarize);
}

export function getDiagnosis(id: string) {
  return diagnoses.get(id) ?? null;
}

/**
 * Applies one fix the user reviewed and confirmed. Only fixes produced by this diagnosis can run, only
 * for the profile it was made for, and the result is noted in the local launch history.
 */
export async function applyFix(
  id: string,
  index: number,
  { profile, setProfileMemory, useAutoJava }: { profile: InstallProfile; setProfileMemory: (mb: number) => void; useAutoJava: () => void },
): Promise<string> {
  const stored = diagnoses.get(id);
  if (!stored) throw new Error('That diagnosis is no longer available; run it again');
  if (stored.profileId !== profile.id) throw new Error('The selected profile changed; run the diagnosis again');
  const fix = stored.fixes[index];
  if (!fix) throw new Error('Unknown fix');
  if (stored.applied.has(index)) throw new Error('That fix was already applied');
  const manifest = await readManifest({ gameDir: paths.profileDir(profile) });
  const keyFor = (file: string) => {
    const entry = manifest.mods.find((m) => m.file === file);
    return entry ? ({ kind: 'modrinth', projectId: entry.projectId } as const) : ({ kind: 'manual', file } as const);
  };
  switch (fix.kind) {
    case 'disable-mod':
      await setModEnabled(profile, keyFor(fix.file), false);
      break;
    case 'disable-recent':
      for (const file of fix.files) await setModEnabled(profile, keyFor(file), false).catch(() => {});
      break;
    case 'set-memory':
      setProfileMemory(fix.memoryMb);
      break;
    case 'use-auto-java':
      useAutoJava();
      break;
    case 'search-mod':
      throw new Error('Searching happens in the mod browser');
  }
  stored.applied.add(index);
  await noteFix(profile.id, fix.label);
  return fix.label;
}
