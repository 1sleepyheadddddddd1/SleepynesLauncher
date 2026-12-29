import type { Finding, FindingCategory } from '@sleepynes/shared';

/** A suggested fix as the main process stores it (the renderer only ever sees label/description). */
export type FixSpec =
  | { kind: 'disable-mod'; label: string; description: string; file: string }
  | { kind: 'disable-recent'; label: string; description: string; files: string[] }
  | { kind: 'set-memory'; label: string; description: string; memoryMb: number }
  | { kind: 'use-auto-java'; label: string; description: string }
  | { kind: 'search-mod'; label: string; description: string; query: string };

export interface RawFinding extends Omit<Finding, 'actions' | 'id'> {
  fixes: FixSpec[];
}

export interface AnalyzeContext {
  loader: string;
  gameVersion: string | null;
  memoryMb: number;
  totalMemoryMb: number;
  customJava: boolean;
  /** Mod id (lower-case) -> jar file name, from the jars' own metadata. */
  modFiles: Map<string, string>;
}

const MAX_EVIDENCE = 6;
const clipLine = (s: string) => s.trim().slice(0, 300);
const lines = (text: string) => text.split(/\r?\n/);

/** Java version from a class-file major version (52 = Java 8, 61 = Java 17, 65 = Java 21). */
export const javaFromClassVersion = (major: number) => Math.round(major) - 44;

function disableFix(file: string, why: string): FixSpec {
  return { kind: 'disable-mod', label: `Disable ${file}`, description: `Renames ${file} to ${file}.disabled so Minecraft skips it (${why}). Undo any time in Mods, under History.`, file };
}
const fileFor = (ctx: AnalyzeContext, idOrName: string) => ctx.modFiles.get(idOrName.toLowerCase()) ?? null;

/**
 * First exception in the log with its "at" frames and "Caused by" chain: the part of a stack trace
 * that actually explains a crash. Bounded so huge logs stay readable.
 */
export function extractStackTrace(text: string): string[] {
  const all = lines(text);
  const start = all.findIndex((l) => /^\s*(Exception in thread|[\w.$]+(Exception|Error)(:|$))/.test(l) || /^\s*Caused by: /.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start; i < all.length && out.length < 25; i++) {
    const l = all[i]!;
    if (i > start && !/^\s+at |^\s*Caused by: |^\s+\.\.\. \d+ more|^\s*Suppressed: /.test(l)) break;
    out.push(clipLine(l));
  }
  return out;
}

/** Mods a crash report names as suspects (Forge/NeoForge/Fabric crash reports print this line). */
export function suspectedMods(text: string): string[] {
  const m = /Suspected Mods?:\s*(.+)/i.exec(text);
  if (!m || /none|unknown/i.test(m[1]!)) return [];
  return m[1]!
    .split(',')
    .map((s) => s.trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * Turns launcher output, the game log and a crash report into findings. Pure: no files, no network.
 * Rules recognise the messages Fabric, Forge, NeoForge, the JVM and Minecraft itself print for the
 * common failure types; anything unrecognised falls back to the extracted stack trace.
 */
export function analyzeLog(text: string, ctx: AnalyzeContext): RawFinding[] {
  const findings: RawFinding[] = [];
  const add = (category: FindingCategory, severity: RawFinding['severity'], title: string, explanation: string, evidence: string[], mods: string[] = [], fixes: FixSpec[] = []) =>
    findings.push({ category, severity, title, explanation, evidence: evidence.slice(0, MAX_EVIDENCE).map(clipLine), mods: [...new Set(mods)].slice(0, 8), fixes });
  const all = lines(text);
  const grep = (re: RegExp) => all.filter((l) => re.test(l));

  // ── Fabric: dependency resolution ("Incompatible mods found!") ────────────
  const fabricMissing = new Map<string, { needs: string; by: string[]; ids: string[] }>();
  for (const l of all) {
    const m = /Mod '([^']+)' \(([\w.-]+)\) \S+ requires (?:any version|version [^,]+?|[^,]+?) of (?:mod )?'?([^'\s,()]+)'?(?: \(([\w.-]+)\))?,? which is missing/.exec(l);
    if (!m) continue;
    const dep = (m[4] ?? m[3])!;
    const entry = fabricMissing.get(dep) ?? { needs: m[3]!, by: [], ids: [] };
    entry.by.push(m[1]!);
    entry.ids.push(m[2]!);
    fabricMissing.set(dep, entry);
  }
  for (const [dep, { needs, by, ids }] of fabricMissing) {
    const evidence = grep(new RegExp(`which is missing`)).filter((l) => l.includes(dep) || l.includes(needs));
    add('missing-dependency', 'error', `Missing dependency: ${needs}`, `${by.join(', ')} ${by.length === 1 ? 'needs' : 'need'} the mod "${needs}", which isn't installed in this profile. Fabric stops before the game starts when a required mod is missing.`, evidence, by, [
      { kind: 'search-mod', label: `Find ${needs} in the mod browser`, description: `Opens the mod browser searching for "${needs}". Nothing is changed until you install something.`, query: needs },
      ...ids.map((id) => fileFor(ctx, id)).filter((f): f is string => !!f).slice(0, 2).map((f) => disableFix(f, `it needs ${needs}`)),
    ]);
  }
  for (const l of all) {
    // "Mod 'X' (x) 1.0 requires version 1.20 of 'Minecraft' (minecraft), but only the wrong version is present: 1.21.1!"
    const m = /Mod '([^']+)' \(([\w.-]+)\) \S+ requires (?:version|any version)? ?([^,]*?) of '?([^'\s,()]+)'?(?: \(([\w.-]+)\))?, but only the wrong version is present: ([^!\s]+)/.exec(l);
    if (!m) continue;
    const target = (m[5] ?? m[4])!.toLowerCase();
    const file = fileFor(ctx, m[2]!);
    const isGame = target === 'minecraft';
    add(
      isGame ? 'incompatible-version' : 'incompatible-version',
      'error',
      isGame ? `${m[1]} doesn't support Minecraft ${m[6]}` : `${m[1]} needs a different version of ${m[4]}`,
      isGame ? `${m[1]} is made for Minecraft ${m[3] || 'another version'}, but this profile runs ${m[6]}. Install a build of ${m[1]} for ${m[6]}, or disable it.` : `${m[1]} needs ${m[4]} ${m[3]}, but ${m[6]} is installed. Update one of them so their versions match.`,
      [l],
      [m[1]!],
      [...(file ? [disableFix(file, `it doesn't fit this setup`)] : []), { kind: 'search-mod', label: `Find a matching ${m[1]}`, description: `Opens the mod browser searching for "${m[1]}" builds for this profile.`, query: m[1]! }],
    );
  }
  for (const l of all) {
    const m = /Mod '([^']+)' \(([\w.-]+)\) \S+ is incompatible with (?:any version of |version [^ ]+ of )?(?:mod )?'?([^'\s,()]+)'?/.exec(l);
    if (!m) continue;
    const file = fileFor(ctx, m[2]!);
    add('incompatible-version', 'error', `${m[1]} conflicts with ${m[3]}`, `${m[1]} declares that it can't run together with ${m[3]}. Keep only one of them.`, [l], [m[1]!, m[3]!], file ? [disableFix(file, `it conflicts with ${m[3]}`)] : []);
  }

  // ── Forge / NeoForge: missing or unsupported mandatory dependencies ──────────
  const forgeMissing = all.filter((l) => /Mod ID: '([\w.-]+)', Requested by: '([\w.-]+)', Expected range: '([^']*)', Actual version: '([^']*)'/.test(l));
  for (const l of forgeMissing) {
    const m = /Mod ID: '([\w.-]+)', Requested by: '([\w.-]+)', Expected range: '([^']*)', Actual version: '([^']*)'/.exec(l)!;
    const missing = /MISSING/i.test(m[4]!);
    const requester = fileFor(ctx, m[2]!);
    if (m[1] === 'minecraft' || m[1] === 'neoforge' || m[1] === 'forge') {
      add('incompatible-version', 'error', `${m[2]} needs ${m[1]} ${m[3]}`, `${m[2]} was made for ${m[1]} ${m[3]}, but this profile has ${m[4]}. Install a build of ${m[2]} that matches this profile.`, [l], [m[2]!], requester ? [disableFix(requester, 'it was made for another version')] : []);
    } else {
      add(missing ? 'missing-dependency' : 'incompatible-version', 'error', missing ? `Missing dependency: ${m[1]}` : `${m[2]} needs ${m[1]} ${m[3]}`, missing ? `${m[2]} needs the mod "${m[1]}" (${m[3]}), which isn't installed.` : `${m[2]} needs ${m[1]} ${m[3]}, but version ${m[4]} is installed.`, [l], [m[2]!], [
        { kind: 'search-mod', label: `Find ${m[1]} in the mod browser`, description: `Opens the mod browser searching for "${m[1]}". Nothing is changed until you install something.`, query: m[1]! },
        ...(requester ? [disableFix(requester, `it needs ${m[1]}`)] : []),
      ]);
    }
  }

  // ── Duplicate mods ───────────────────────────────────────────────────────────
  const dup = grep(/(Duplicate mods? found|duplicate mod|found in multiple|Mod ID .* (has been )?(found|loaded) (twice|multiple times)|DuplicateModsFoundException)/i);
  if (dup.length) {
    add('duplicate-mod', 'error', 'The same mod is installed twice', 'Two jars provide the same mod (often two versions of it). Remove the older copy from the mods folder.', dup);
  }

  // ── Broken mod files ───────────────────────────────────────────────────────────
  const zipErr = grep(/(zip END header not found|invalid CEN header|ZipException|error in opening zip file|Failed to read|Error reading mod file|InvalidModFileException)/i);
  if (zipErr.length) {
    const named = zipErr.map((l) => /([\w.+\-\s]+\.jar)/i.exec(l)?.[1]?.trim()).filter((f): f is string => !!f);
    const files = [...new Set(named)].slice(0, 3);
    add('invalid-mod-file', 'error', files.length ? `Broken mod file: ${files.join(', ')}` : 'A mod file is broken', 'A jar in the mods folder is damaged or not a real mod (often an interrupted download). Remove it and download it again.', zipErr, files, files.map((f) => disableFix(f, "it can't be read")));
  }

  // ── Java version ──────────────────────────────────────────────────────────────
  const classVer = all.find((l) => /UnsupportedClassVersionError|class file version (\d+(\.\d+)?)/.test(l) && /class file version/.test(l));
  if (classVer) {
    const m = /class file version (\d+(?:\.\d+)?)[^\d]+?(?:up to|only recognizes class file versions up to) (\d+(?:\.\d+)?)/.exec(classVer);
    const need = m ? javaFromClassVersion(Number(m[1])) : null;
    const have = m ? javaFromClassVersion(Number(m[2])) : null;
    add(
      'java-version',
      'error',
      need ? `Needs Java ${need}${have ? `, but Java ${have} is running` : ''}` : 'Wrong Java version',
      `Something in this profile was built for a newer Java than the one that ran it.${ctx.customJava ? ' This profile uses the custom Java chosen in Settings; automatic Java picks the version each Minecraft release needs.' : ' A mod may simply need a newer Minecraft version.'}`,
      [classVer],
      [],
      ctx.customJava ? [{ kind: 'use-auto-java', label: 'Use automatic Java', description: 'Clears the custom Java path in Settings so the launcher uses the Java version Mojang specifies for each Minecraft release.' }] : [],
    );
  }
  const noJava = grep(/Could not start Java \(ENOENT\)|Could not find or load main class|java\.exe.*not found|That Java executable does not exist/i);
  if (noJava.length) {
    add('java-missing', 'error', "Java couldn't be started", ctx.customJava ? 'The custom Java chosen in Settings is missing or broken.' : 'The Java runtime could not be started; the download may be incomplete.', noJava, [], ctx.customJava ? [{ kind: 'use-auto-java', label: 'Use automatic Java', description: 'Clears the custom Java path in Settings so the launcher downloads and uses the right Java automatically.' }] : []);
  }

  // ── Memory ────────────────────────────────────────────────────────────────────
  const safeMax = Math.floor((ctx.totalMemoryMb * 0.75) / 512) * 512;
  const oom = grep(/java\.lang\.OutOfMemoryError|GC overhead limit exceeded/);
  if (oom.length) {
    const next = Math.min(safeMax, Math.max(ctx.memoryMb + 2048, 4096));
    add('memory', 'error', 'Minecraft ran out of memory', `The game used all of the ${(ctx.memoryMb / 1024).toFixed(1)} GB it was allowed. Large modpacks often need 6 to 8 GB.`, oom, [], next > ctx.memoryMb ? [{ kind: 'set-memory', label: `Give this profile ${(next / 1024).toFixed(1)} GB`, description: `Sets this profile's memory to ${(next / 1024).toFixed(1)} GB (your PC has ${(ctx.totalMemoryMb / 1024).toFixed(1)} GB). You can change it back in Profiles.`, memoryMb: next }] : []);
  }
  const heapFail = grep(/Could not reserve enough space for (object heap|.*heap)|Invalid maximum heap size|Error occurred during initialization of VM/i);
  if (heapFail.length) {
    const lower = Math.max(2048, Math.min(ctx.memoryMb - 2048, safeMax));
    add('memory', 'error', "Java couldn't reserve the memory it was given", `Windows couldn't give Java ${(ctx.memoryMb / 1024).toFixed(1)} GB at once. Lowering the allowance usually fixes this.`, heapFail, [], lower < ctx.memoryMb ? [{ kind: 'set-memory', label: `Lower this profile to ${(lower / 1024).toFixed(1)} GB`, description: `Sets this profile's memory to ${(lower / 1024).toFixed(1)} GB. You can change it back in Profiles.`, memoryMb: lower }] : []);
  }

  // ── A specific mod failed while starting ──────────────────────────────────────
  const modErrors: { mod: string; line: string }[] = [];
  for (const l of all) {
    const m =
      /Could not execute entrypoint stage '[\w-]+' due to errors, provided by '([\w.-]+)'/.exec(l) ??
      /Mixin apply for mod ([\w.-]+) failed/.exec(l) ??
      /Failed to create mod instance\. ModID: ([\w.-]+)/.exec(l) ??
      /Mod ([\w.-]+) (?:failed to load correctly|has failed to load correctly)/.exec(l) ??
      /from mod ([\w.-]+) failed injection check/.exec(l);
    if (m && !modErrors.some((e) => e.mod === m[1])) modErrors.push({ mod: m[1]!, line: l });
  }
  for (const { mod, line } of modErrors.slice(0, 3)) {
    const file = fileFor(ctx, mod);
    add('mod-error', 'error', `The mod "${mod}" crashed while starting`, `${mod} hit an error during startup. It may not support this Minecraft or loader version, or it may conflict with another mod. Disabling it is the quickest test.`, [line, ...extractStackTrace(text).slice(0, 3)], [mod], file ? [disableFix(file, 'it crashed during startup')] : [{ kind: 'search-mod', label: `Look up ${mod}`, description: `Opens the mod browser searching for "${mod}" to check for a compatible build.`, query: mod }]);
  }

  // ── Graphics driver ───────────────────────────────────────────────────────────
  const gfx = grep(/Pixel format not accelerated|GLFW error 65542|WGL: The driver does not appear to support OpenGL|No OpenGL context|GLFW error 65543/i);
  if (gfx.length) {
    add('graphics', 'error', "Your graphics driver couldn't start OpenGL", 'Minecraft needs OpenGL from your graphics card driver. Update the driver from your GPU maker (NVIDIA, AMD or Intel). On laptops, make sure Java uses the dedicated GPU.', gfx);
  }

  // ── Fallback: crashed, nothing recognised ─────────────────────────────────────
  const suspects = suspectedMods(text);
  if (findings.length === 0) {
    const stack = extractStackTrace(text);
    if (stack.length || suspects.length) {
      add('unknown', 'warning', suspects.length ? `Crash, possibly caused by ${suspects.join(', ')}` : "The game crashed with an error the launcher doesn't recognise", suspects.length ? 'The crash report names these mods as suspects. Try disabling them one at a time.' : 'The stack trace below is the most useful part to share when asking for help.', [...(suspects.length ? [`Suspected mods: ${suspects.join(', ')}`] : []), ...stack], suspects);
    }
  } else if (suspects.length) {
    findings.forEach((f) => (f.mods = [...new Set([...f.mods, ...suspects])].slice(0, 8)));
  }
  return findings;
}

/**
 * Makes text shareable: the Windows user folder, the player name, IPv4 addresses and server addresses
 * printed by Minecraft are replaced with placeholders. Session tokens are already removed upstream.
 */
export function redact(text: string, { home, player }: { home: string; player: string | null }): string {
  let out = text;
  if (home) {
    // Each path segment escaped literally; any run of / or \ between them (covers C:\Users\me, C:/Users/me, file:/C:/Users/me).
    const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = home.split(/[\\/]+/).filter(Boolean).map(escapeRe).join('[\\\\/]+');
    if (pattern) out = out.replace(new RegExp(pattern, 'gi'), '<home>');
  }
  if (player && player.length >= 3) out = out.replace(new RegExp(`\\b${player.replace(/[^\w]/g, '')}\\b`, 'g'), '<player>');
  out = out.replace(/Connecting to [^,\s]+, \d+/g, 'Connecting to <address>');
  out = out.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<address>');
  out = out.replace(/(--accessToken\s+)\S+/g, '$1<token>');
  return out;
}
