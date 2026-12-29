import { z } from 'zod';
import { Edition, GameVersionId, Gamertag, InstallProfileId, InstanceFolder, Loader, McName, ModrinthId, ModSlug, ServerAddress } from './primitives';

export const FavoriteMod = z.strictObject({
  id: ModrinthId,
  title: z.string().trim().min(1).max(128),
  icon: z.string().startsWith('https://cdn.modrinth.com/').max(512).nullable(),
});
export type FavoriteMod = z.infer<typeof FavoriteMod>;

export const SavedServer = z.strictObject({
  name: z.string().trim().min(1).max(64),
  address: ServerAddress,
});

export const HostedServerSettings = z.strictObject({
  port: z.number().int().min(1024).max(65535),
  memoryMb: z.number().int().min(512).max(32768),
  motd: z.string().max(128).regex(/^[^\r\n]*$/),
  friends: z.array(McName).max(100),
  eulaAccepted: z.boolean(),
  // Offline mode can't verify names, so whoever connects with the host's name would get these rights.
  // Off by default; the host still has full control through the launcher's server console.
  grantHostOp: z.boolean(),
  // Online mode: Mojang verifies every player's account, so names can't be impersonated. Requires
  // everyone (host included) to use a Microsoft account that owns Minecraft: Java Edition.
  onlineMode: z.boolean(),
});

/**
 * The official Bedrock Dedicated Server. It always runs with online-mode on (Xbox Live verifies every
 * player) plus an allowlist, so unlike the Java host there's no offline/impersonation trade-off to choose.
 */
export const BedrockHostSettings = z.strictObject({
  port: z.number().int().min(1024).max(65534),
  serverName: z.string().trim().min(1).max(64).regex(/^[^\r\n;]*$/, 'No semicolons or line breaks'),
  maxPlayers: z.number().int().min(1).max(30),
  gamemode: z.enum(['survival', 'creative', 'adventure']),
  difficulty: z.enum(['peaceful', 'easy', 'normal', 'hard']),
  allowCheats: z.boolean(),
  allowlist: z.array(Gamertag).max(100),
  eulaAccepted: z.boolean(),
});
export type BedrockHostSettings = z.infer<typeof BedrockHostSettings>;

const MemoryMb = z.number().int().min(1024).max(65536);

/** An installation profile: which Minecraft to run and with which per-profile settings. */
export const InstallProfile = z.strictObject({
  id: InstallProfileId,
  name: z.string().trim().min(1).max(32),
  gameVersion: GameVersionId.nullable(),
  loader: Loader,
  // slug -> enabled overrides on top of the launcher's mod pack defaults
  mods: z.record(ModSlug, z.boolean()),
  // null = use the global memory setting
  memoryMb: MemoryMb.nullable(),
  // 'performance' adds a fixed, well-known set of G1 garbage-collector flags; never free-form JVM arguments.
  jvmPreset: z.enum(['default', 'performance']),
  // Managed game folder: instances/<folder>. Profiles migrated from older versions keep "<loader>-<version>".
  folder: InstanceFolder,
  // Optional custom game folder (absolute). Set only by the main process from a folder dialog after validation.
  gameDir: z.string().max(1024).nullable(),
  createdAt: z.number().int().nonnegative(),
  lastPlayed: z.number().int().nonnegative().nullable(),
});
export type InstallProfile = z.infer<typeof InstallProfile>;

export const NewProfile = z.strictObject({ name: InstallProfile.shape.name, gameVersion: GameVersionId.nullable(), loader: Loader });
export type NewProfile = z.infer<typeof NewProfile>;
// folder and gameDir are deliberately absent: the renderer can never point a profile at a path.
export const ProfilePatch = InstallProfile.pick({ name: true, gameVersion: true, loader: true, mods: true, memoryMb: true, jvmPreset: true }).partial().strict();
export type ProfilePatch = z.infer<typeof ProfilePatch>;

export const ACCENTS = ['violet', 'blue', 'teal', 'rose', 'amber'] as const;
export const STARTUP_TABS = ['home', 'profiles', 'multiplayer', 'mods'] as const;
export const UI_SCALES = [0.9, 1, 1.1, 1.25] as const;

const SettingsBase = z.strictObject({
  schemaVersion: z.literal(3),

  // Which game the launcher shows: Java (installed and launched by us) or the Microsoft Store Bedrock.
  edition: Edition,

  // General
  startupTab: z.enum(STARTUP_TABS),
  startOnLogin: z.boolean(),
  hideOnLaunch: z.boolean(),
  newsSnapshots: z.boolean(),

  // Appearance
  accent: z.enum(ACCENTS),
  background: z.enum(['animated', 'static', 'off']),
  reduceMotion: z.boolean(),
  uiScale: z.union([z.literal(0.9), z.literal(1), z.literal(1.1), z.literal(1.25)]),

  // Minecraft
  width: z.number().int().min(320).max(7680),
  height: z.number().int().min(240).max(4320),
  fullscreen: z.boolean(),
  // Absolute path to a validated java executable, or '' for the auto-downloaded runtime.
  // Only the main process writes this (via a native file dialog), never the renderer.
  javaPath: z.string().max(1024),

  // Mods
  allowPrereleaseMods: z.boolean(),
  updateModsOnLaunch: z.boolean(),
  favoriteMods: z.array(FavoriteMod).max(200),

  // Performance
  memoryMb: MemoryMb,
  downloadConcurrency: z.number().int().min(2).max(32),

  // Privacy
  loadSkins: z.boolean(),

  // Updates: download signed updates in the background (installing always waits for the player).
  autoUpdate: z.boolean(),

  // Diagnostics
  consoleLines: z.number().int().min(500).max(20000),

  // Profiles
  profiles: z.array(InstallProfile).min(1).max(50),
  selectedProfile: InstallProfileId,

  // Multiplayer
  lastServer: z.union([ServerAddress, z.literal('')]),
  servers: z.array(SavedServer).max(100),
  server: HostedServerSettings,

  // Bedrock
  bedrockServers: z.array(SavedServer).max(100),
  bedrockHost: BedrockHostSettings,
});

/** The folder a migrated profile already used, so its worlds and options stay where they are. */
export const legacyFolder = (loader: string, gameVersion: string | null, id: string) =>
  gameVersion && /^[0-9A-Za-z][0-9A-Za-z._\- ]{0,63}$/.test(gameVersion) ? `${loader}-${gameVersion}` : id;

export const Settings = SettingsBase.superRefine((s, ctx) => {
  if (!s.profiles.some((p) => p.id === s.selectedProfile)) ctx.addIssue({ code: 'custom', message: 'Selected profile does not exist', path: ['selectedProfile'] });
  if (new Set(s.profiles.map((p) => p.id)).size !== s.profiles.length) ctx.addIssue({ code: 'custom', message: 'Duplicate profile id', path: ['profiles'] });
});
export type Settings = z.infer<typeof Settings>;

export const DEFAULT_PROFILE_ID = 'default0';

export const DEFAULT_SETTINGS: Settings = {
  schemaVersion: 3,
  edition: 'java',
  startupTab: 'home',
  startOnLogin: false,
  hideOnLaunch: true,
  newsSnapshots: false,
  accent: 'violet',
  background: 'animated',
  reduceMotion: false,
  uiScale: 1,
  width: 1280,
  height: 720,
  fullscreen: false,
  javaPath: '',
  allowPrereleaseMods: false,
  updateModsOnLaunch: true,
  favoriteMods: [],
  memoryMb: 4096,
  downloadConcurrency: 16,
  loadSkins: true,
  autoUpdate: true,
  consoleLines: 3000,
  profiles: [{ id: DEFAULT_PROFILE_ID, name: 'Default', gameVersion: null, loader: 'fabric', mods: {}, memoryMb: null, jvmPreset: 'default', folder: DEFAULT_PROFILE_ID, gameDir: null, createdAt: 0, lastPlayed: null }],
  selectedProfile: DEFAULT_PROFILE_ID,
  lastServer: '',
  servers: [],
  server: { port: 25565, memoryMb: 2048, motd: 'Private SleepynesLauncher server', friends: [], eulaAccepted: false, grantHostOp: false, onlineMode: false },
  bedrockServers: [],
  bedrockHost: { port: 19132, serverName: 'SleepynesLauncher Bedrock server', maxPlayers: 10, gamemode: 'survival', difficulty: 'normal', allowCheats: false, allowlist: [], eulaAccepted: false },
};

// What the renderer may change through settings:set. Profiles have their own validated channels, and
// javaPath / schemaVersion are main-process-only.
export const SettingsPatch = SettingsBase.omit({ javaPath: true, schemaVersion: true, profiles: true, selectedProfile: true }).partial().strict();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Rebuilds settings from untrusted JSON on disk: every top-level key is validated on its own, so one
 * corrupted or hand-edited value falls back to its default instead of wiping all preferences.
 * Also migrates schema v1 (gameVersion/loader/mods at the top level) into a "Default" profile.
 */
export function parseStoredSettings(raw: unknown): Settings {
  // Deep copy of plain JSON data (the package targets bare ES2023, without DOM/Node globals).
  const result: Record<string, unknown> = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  if (!isPlainObject(raw)) return Settings.parse(result);

  const shape = SettingsBase.shape as Record<string, z.ZodType>;
  for (const [key, schema] of Object.entries(shape)) {
    if (key === 'profiles') continue;
    let value = raw[key];
    if (value === undefined) continue;
    // Nested objects gain fields over time (e.g. server.grantHostOp): fill new fields from defaults so an
    // older file keeps its values (friends list, port, ...) instead of failing the strict schema wholesale.
    const fallback = (DEFAULT_SETTINGS as Record<string, unknown>)[key];
    if (isPlainObject(fallback) && isPlainObject(value)) value = { ...fallback, ...value };
    const parsed = schema.safeParse(value);
    if (parsed.success) result[key] = parsed.data;
  }

  // Profiles are validated one by one so a single damaged profile doesn't take the others with it.
  // v2 profiles lack folder/gameDir/jvmPreset: they keep using their old "<loader>-<version>" folder.
  const profiles = (Array.isArray(raw.profiles) ? raw.profiles : [])
    .map((p) => (isPlainObject(p) ? { jvmPreset: 'default', gameDir: null, folder: legacyFolder(String(p.loader), (p.gameVersion as string | null) ?? null, String(p.id)), ...p } : p))
    .map((p) => InstallProfile.safeParse(p))
    .filter((r) => r.success)
    .map((r) => r.data)
    .filter((p, i, all) => all.findIndex((q) => q.id === p.id) === i)
    .slice(0, 50);
  if (profiles.length === 0) {
    // v1 -> v2: the old global version/loader/mods become the Default profile.
    const gameVersion = GameVersionId.safeParse(raw.gameVersion);
    const loader = Loader.safeParse(raw.loader);
    const mods = InstallProfile.shape.mods.safeParse(raw.mods);
    const v1Version = gameVersion.success ? gameVersion.data : null;
    const v1Loader = loader.success ? loader.data : 'fabric';
    profiles.push({
      ...DEFAULT_SETTINGS.profiles[0]!,
      gameVersion: v1Version,
      loader: v1Loader,
      mods: mods.success ? mods.data : {},
      folder: legacyFolder(v1Loader, v1Version, DEFAULT_PROFILE_ID),
    });
  }
  result.profiles = profiles;
  if (!profiles.some((p) => p.id === result.selectedProfile)) result.selectedProfile = profiles[0]!.id;
  return Settings.parse(result);
}
