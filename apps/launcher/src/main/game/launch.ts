import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import type { InstallProfile, Settings } from '@sleepynes/shared';
import { APP_NAME, MOD_PACK } from '../config';
import { paths } from '../paths';
import { isAllowed } from './rules';
import { loadVanillaJson, mergeVersions, resolveVersion } from './versions';
import { installForgeLike } from './modloaders';
import { browserProjectIds } from '../mods/manager';
import { installVersion } from './install';
import { ensureJava, validateJavaExecutable } from './java';
import { noLookupsFlag } from './log4j';
import { createLog4jXmlReader } from './log4j-xml';
import { syncMods } from '../mods/modpack';
import { parseAddress, type ParsedAddress } from './identity';
import type { Argument, LogFn, ProgressFn, VersionJson } from './types';

export interface LaunchSession {
  name: string;
  uuid: string;
  accessToken: string;
  xuid: string;
  userType: 'msa' | 'legacy';
}

// Version JSON arguments are a mix of plain strings and { rules, value } objects.
function expand(args: Argument[], features: Record<string, boolean>): string[] {
  const out: string[] = [];
  for (const arg of args) {
    if (typeof arg === 'string') out.push(arg);
    else if (isAllowed(arg.rules, features)) out.push(...([] as string[]).concat(arg.value));
  }
  return out;
}

// Never hand the JVM more than ~85% of physical memory, whatever the stored setting says.
export const safeMemoryMb = (requested: number) => Math.max(1024, Math.min(requested, Math.floor((os.totalmem() / 1024 / 1024) * 0.85)));

export interface GameWindowOptions {
  memoryMb: number;
  width: number;
  height: number;
  fullscreen: boolean;
  jvmPreset: 'default' | 'performance';
}

// A fixed, widely used G1 tuning set (lower GC pauses on large heaps). Never user-supplied text, so it
// can't smuggle in -javaagent or similar. Effects vary by machine; no FPS gain is promised.
export const PERFORMANCE_JVM_FLAGS = [
  '-XX:+UseG1GC',
  '-XX:+ParallelRefProcEnabled',
  '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions',
  '-XX:+DisableExplicitGC',
  '-XX:G1NewSizePercent=30',
  '-XX:G1MaxNewSizePercent=40',
  '-XX:G1HeapRegionSize=8M',
  '-XX:G1ReservePercent=20',
  '-XX:G1HeapWastePercent=5',
  '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15',
  '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem',
  '-XX:MaxTenuringThreshold=1',
];

export function buildArguments({ version, files, session, options, gameDir, join }: { version: VersionJson; files: { classpath: string[]; nativesDir: string; logConfig?: string }; session: LaunchSession; options: GameWindowOptions; gameDir: string; join: ParsedAddress | null }): string[] {
  // 1.20+ declares a Quick Play argument; older versions take the legacy --server/--port pair instead.
  const hasQuickPlay = JSON.stringify(version.arguments?.game ?? []).includes('is_quick_play_multiplayer');
  const features = {
    has_custom_resolution: !options.fullscreen && Boolean(options.width && options.height),
    is_quick_play_multiplayer: Boolean(join && hasQuickPlay),
  };
  const vars: Record<string, string> = {
    auth_player_name: session.name,
    auth_uuid: session.uuid,
    auth_access_token: session.accessToken,
    auth_session: session.accessToken,
    auth_xuid: session.xuid,
    user_type: session.userType,
    user_properties: '{}',
    clientid: '',
    version_name: version.id,
    version_type: APP_NAME,
    game_directory: gameDir,
    assets_root: paths.assets(),
    game_assets: paths.assets(),
    assets_index_name: version.assetIndex.id,
    natives_directory: files.nativesDir,
    library_directory: paths.libraries(),
    classpath_separator: path.delimiter,
    classpath: files.classpath.join(path.delimiter),
    launcher_name: APP_NAME,
    launcher_version: app.getVersion(),
    resolution_width: String(options.width),
    resolution_height: String(options.height),
    quickPlayMultiplayer: join ? `${join.host}:${join.port}` : '',
  };
  const fill = (arg: string) => arg.replace(/\$\{(\w+)\}/g, (match, key: string) => vars[key] ?? match);

  // 1.13+ uses structured "arguments"; older versions have a single minecraftArguments string.
  const jvm = version.arguments?.jvm ? expand(version.arguments.jvm, features) : ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'];
  const game = version.arguments?.game ? expand(version.arguments.game, features) : (version.minecraftArguments ?? '').split(' ').filter(Boolean);
  if (!version.arguments?.game && features.has_custom_resolution) game.push('--width', '${resolution_width}', '--height', '${resolution_height}');
  if (join && !hasQuickPlay) game.push('--server', join.host, '--port', String(join.port));
  if (options.fullscreen) game.push('--fullscreen');

  const memory = safeMemoryMb(options.memoryMb);
  const performance = options.jvmPreset === 'performance';
  // The performance preset also pins -Xms to -Xmx so the heap never has to grow mid-game.
  const heap = [`-Xmx${memory}M`, `-Xms${performance ? memory : Math.min(1024, memory)}M`];
  // ${path} is specific to this argument, so it is filled in here rather than through vars.
  const logArgument = files.logConfig && version.logging?.client?.argument.replace('${path}', () => files.logConfig!);
  const log4j = [...(logArgument ? [logArgument] : []), ...noLookupsFlag(version.jarId)];
  return [...heap, ...(performance ? PERFORMANCE_JVM_FLAGS : []), ...log4j, ...jvm.map(fill), version.mainClass, ...game.map(fill)];
}

export function enabledModSlugs(profile: Pick<InstallProfile, 'mods'>): string[] {
  return MOD_PACK.filter((m) => m.locked || (profile.mods[m.slug] ?? m.enabled)).map((m) => m.slug);
}

export interface LaunchCallbacks {
  onProgress: ProgressFn;
  onLog: LogFn;
  /** Called once Minecraft itself reports it is ready (main menu loading finished). */
  onReady?: () => void;
}

// Lines Minecraft prints once its main menu is about to appear (all supported versions print the
// sound line; 1.13+ also logs the atlas creation). Used to hide the launcher at the right moment.
const READY_PATTERNS = [/Sound engine started/, /Created: \d+x\d+x\d+ minecraft:textures\/atlas\/blocks/];
const READY_FALLBACK_MS = 3 * 60_000;

export async function launchGame({ settings, profile, session, onProgress, onLog, onReady, joinAddress, signal }: { settings: Settings; profile: InstallProfile; session: LaunchSession; joinAddress?: string; signal?: AbortSignal } & LaunchCallbacks): Promise<ChildProcess> {
  const join = parseAddress(joinAddress);
  const { gameVersion, loader } = profile;
  if (!gameVersion) throw new Error(`Pick a Minecraft version for the "${profile.name}" profile first`);
  const concurrency = settings.downloadConcurrency;
  const step = () => signal?.throwIfAborted();

  onProgress({ stage: 'Resolving version', done: 0, total: 0, phase: 'prepare' });
  let version: VersionJson;
  let java: string | undefined;
  if (loader === 'forge' || loader === 'neoforge') {
    // The official installer needs the vanilla files and a Java runtime before it can run.
    const vanilla = await loadVanillaJson(gameVersion);
    await installVersion(vanilla, onProgress, signal, concurrency);
    step();
    java = await resolveJava(settings, vanilla, onProgress, signal, concurrency);
    step();
    const loaderJson = await installForgeLike({ loader, gameVersion, java, onProgress, onLog, signal });
    version = { ...mergeVersions(vanilla, loaderJson), copyJar: true };
  } else {
    version = await resolveVersion({ gameVersion, loader });
  }
  step();
  const files = await installVersion(version, onProgress, signal, concurrency);
  step();

  const gameDir = paths.profileDir(profile);
  await fsp.mkdir(gameDir, { recursive: true });
  if (loader === 'fabric') {
    await syncMods({
      gameVersion,
      modsDir: path.join(gameDir, 'mods'),
      slugs: enabledModSlugs(profile),
      allowPrerelease: settings.allowPrereleaseMods,
      checkForUpdates: settings.updateModsOnLaunch,
      // Mods installed from the browser are managed there; the pack must not add a second copy.
      excludeProjects: await browserProjectIds(profile),
      onProgress,
      onLog,
      signal,
    });
  } else if (loader !== 'vanilla') {
    onLog('[mods] The performance pack is Fabric-only; this profile launches with its installed mods');
  }
  step();

  java ??= await resolveJava(settings, version, onProgress, signal, concurrency);
  step();
  const options: GameWindowOptions = { memoryMb: profile.memoryMb ?? settings.memoryMb, width: settings.width, height: settings.height, fullscreen: settings.fullscreen, jvmPreset: profile.jvmPreset };
  const args = buildArguments({ version, files, session, options, gameDir, join });

  onProgress({ stage: 'Starting Java', done: 0, total: 0, phase: 'starting' });
  onLog(`[launcher] Launching ${version.id} with ${java}${join ? `, joining ${join.host}:${join.port}` : ''}`);
  // argv array, no shell: nothing in the arguments can be interpreted as a command.
  const child = spawn(java, args, { cwd: gameDir, windowsHide: false });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', (err: NodeJS.ErrnoException) => reject(new Error(`Could not start Java (${err.code}): ${java}`)));
  });
  onProgress({ stage: 'Minecraft is loading', done: 0, total: 0, phase: 'initializing' });

  let ready = false;
  const markReady = () => {
    if (ready) return;
    ready = true;
    clearTimeout(fallback);
    onReady?.();
  };
  // If no ready line ever appears (unusual mods, very old versions), stop waiting after a while.
  const fallback = setTimeout(markReady, READY_FALLBACK_MS);
  child.once('exit', () => clearTimeout(fallback));

  // Never echo the session token into the console view.
  const redact = (line: string) => (session.accessToken.length > 8 ? line.split(session.accessToken).join('<token>') : line);
  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) continue;
    const reader = createLog4jXmlReader((line) => {
      onLog(redact(line));
      if (!ready && READY_PATTERNS.some((re) => re.test(line))) markReady();
    });
    readline.createInterface({ input: stream }).on('line', reader.line).on('close', reader.end);
  }
  return child;
}

// A stored custom path was validated when chosen; re-check it still points at a java executable.
async function resolveJava(settings: Settings, version: VersionJson, onProgress: ProgressFn, signal: AbortSignal | undefined, concurrency: number) {
  return settings.javaPath
    ? validateJavaExecutable(settings.javaPath, false)
    : ensureJava(version.javaVersion?.component ?? 'jre-legacy', onProgress, signal, concurrency);
}