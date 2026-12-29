import type { Loader } from './primitives';

// Response shapes returned by the main process. Type-only: these describe trusted output, they are not
// used for validation. Shared so the main handlers and the renderer can't drift apart.

export interface AppInfo {
  name: string;
  version: string;
  msConfigured: boolean;
  totalMemoryMb: number;
}

export interface PublicAccount {
  id: string;
  name: string;
  type: 'offline' | 'msa';
}
export interface AccountList {
  selected: string | null;
  accounts: PublicAccount[];
}

export interface Avatar {
  face: string;
  hat: string;
}

export interface DeviceCodeInfo {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
}

export interface VersionList {
  latest: string;
  versions: { id: string; fabric: boolean }[];
}

export interface PackModInfo {
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  locked?: boolean;
  /** Modrinth project id, when known (lets the browser recognise pack mods). */
  id?: string;
  icon?: string;
  downloads?: number;
}

export interface ServerStatus {
  latency: number;
  online: number;
  max: number;
  motd: string;
  version: string;
  favicon: string | null;
}

export type HostState = 'stopped' | 'preparing' | 'starting' | 'running';
export interface HostInfo {
  state: HostState;
  lanAddresses: string[];
}

/**
 * Launch phases the launcher can observe itself. Everything up to 'starting' is measured by the launcher;
 * 'initializing' covers the time between the Java process starting and the game reporting ready
 * (detected from Minecraft's own log); finer in-game progress needs the client mod (Stage 7).
 */
export type LaunchPhase = 'prepare' | 'download' | 'mods' | 'java' | 'starting' | 'initializing';

export interface Progress {
  stage: string;
  done: number;
  total: number;
  phase?: LaunchPhase;
}

// preparing: installing/downloading; starting: Java running, game still loading; running: game ready.
export type GameState = 'idle' | 'preparing' | 'starting' | 'running';

export interface LoaderAvailability {
  fabric: boolean;
  forge: string | null;
  neoforge: string | null;
}

export interface NewsItem {
  id: string;
  title: string;
  version: string;
  type: 'release' | 'snapshot';
  date: string;
  image: string | null;
}
export interface NewsBlock {
  kind: 'h' | 'p' | 'li';
  text: string;
}
export interface NewsArticle {
  id: string;
  title: string;
  version: string;
  date: string;
  image: string | null;
  blocks: NewsBlock[];
}

// ── Mod browser ──────────────────────────────────────────────────────────────

export interface ModSearchHit {
  id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  icon: string | null;
  downloads: number;
  follows: number;
  updated: string;
  categories: string[];
  /** Confirmed by the search filters: this project lists a build for the profile's loader and version. */
  compatible: true;
}
export interface ModSearchResult {
  hits: ModSearchHit[];
  total: number;
  offset: number;
  /** Why the browser can't search for this profile (vanilla, no version), if so. */
  unavailable: string | null;
}

export interface ModProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  icon: string | null;
  downloads: number;
  follows: number;
  updated: string;
  categories: string[];
  loaders: string[];
  gameVersions: string[];
  license: string | null;
  clientSide: string;
  serverSide: string;
  gallery: { url: string; title: string | null }[];
  body: NewsBlock[];
  links: { label: string; url: string }[];
}

export interface ModVersionInfo {
  id: string;
  name: string;
  versionNumber: string;
  type: 'release' | 'beta' | 'alpha';
  published: string;
  loaders: string[];
  gameVersions: string[];
  downloads: number;
  requiredDependencies: number;
}

export interface InstalledMod {
  projectId: string;
  versionId: string;
  title: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha';
  file: string;
  size: number;
  icon: string | null;
  enabled: boolean;
  /** Installed automatically because another mod requires it. */
  dependency: boolean;
  /** Titles of installed mods that require this one. */
  requiredBy: string[];
  installedAt: number;
}
export interface ManualMod {
  file: string;
  size: number;
  enabled: boolean;
}
export interface ModsState {
  profileName: string;
  loader: Loader;
  gameVersion: string | null;
  /** Null when this profile can use the browser; otherwise the reason it can't. */
  unavailable: string | null;
  installed: InstalledMod[];
  manual: ManualMod[];
  /** Jars installed by the performance pack (managed on the Pack tab). */
  pack: string[];
}

export interface ModPlanItem {
  projectId: string;
  title: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha';
  file: string;
  size: number;
  reason: 'requested' | 'dependency' | 'update';
  requiredBy: string | null;
  replaces: string | null;
}
export interface ModPlan {
  id: string;
  items: ModPlanItem[];
  totalSize: number;
  /** Things the user should know before confirming (pre-release builds, declared incompatibilities). */
  warnings: string[];
  /** Problems that prevent installing (no compatible build, file conflicts). */
  blockers: string[];
}

export interface ModUpdate {
  projectId: string;
  title: string;
  current: string;
  latest: string;
  latestType: 'release' | 'beta' | 'alpha';
}

/** Review of a jar the user picked from disk, before it is copied into the profile. */
export interface JarImportReview {
  id: string;
  file: string;
  size: number;
  meta: { loader: 'fabric' | 'quilt' | 'forge' | 'neoforge'; id: string; name: string; version: string } | null;
  /** Set when Modrinth recognises the exact file by its hash (the mod then gets update checks). */
  identified: { title: string; versionNumber: string } | null;
  warnings: string[];
  blockers: string[];
}

/** Review of a Modrinth modpack (.mrpack) before it is installed as a new profile. */
export interface ModpackReview {
  id: string;
  name: string;
  summary: string;
  gameVersion: string;
  loader: Loader;
  loaderVersion: string | null;
  files: number;
  downloadSize: number;
  overrides: number;
  skipped: number;
  warnings: string[];
  blockers: string[];
}

// ── Diagnostics ──────────────────────────────────────────────────────────────

export type FindingCategory =
  | 'missing-dependency'
  | 'incompatible-version'
  | 'wrong-loader'
  | 'duplicate-mod'
  | 'invalid-mod-file'
  | 'mod-error'
  | 'java-version'
  | 'java-missing'
  | 'memory'
  | 'graphics'
  | 'launch-failure'
  | 'unknown';

export interface FixActionInfo {
  index: number;
  label: string;
  /** Exactly what applying it changes, shown before the user confirms. */
  description: string;
  kind: 'disable-mod' | 'set-memory' | 'use-auto-java' | 'disable-recent' | 'search-mod';
  /** For search-mod: what to search for in the mod browser (handled by the UI, changes nothing). */
  query?: string;
}

export interface Finding {
  id: string;
  severity: 'error' | 'warning' | 'info';
  category: FindingCategory;
  title: string;
  explanation: string;
  /** Matching log lines (already redacted). */
  evidence: string[];
  /** Mods involved, by name or file. */
  mods: string[];
  actions: FixActionInfo[];
}

export interface Diagnosis {
  id: string;
  kind: 'crash' | 'check';
  createdAt: number;
  profileName: string;
  gameVersion: string | null;
  loader: Loader;
  exitCode: number | null;
  findings: Finding[];
  /** Mods added/removed since the last launch of this profile that reached the game. */
  sinceLastWorking: { lastWorkingAt: number; added: string[]; removed: string[] } | null;
  /** Consecutive failed launches of this profile, including this one. */
  consecutiveFailures: number;
  /** Shareable report with local paths, the player name and server addresses replaced. */
  report: string;
}

export interface LaunchRecordSummary {
  at: number;
  profileName: string;
  gameVersion: string | null;
  loader: Loader;
  outcome: 'worked' | 'crashed' | 'failed-to-start' | 'closed-by-user';
  exitCode: number | null;
  fixesApplied: string[];
}

export interface ModHistoryEntry {
  id: string;
  at: number;
  label: string;
}

export interface SecurityStatus {
  encryptionAvailable: boolean;
  packaged: boolean;
  sandbox: boolean;
  contextIsolation: boolean;
  csp: 'strict' | 'development';
  microsoftAccounts: number;
  electron: string;
  chrome: string;
}

// ── Bedrock ──────────────────────────────────────────────────────────────────

export interface BedrockStatus {
  /** The Store package, when installed. Preview is the separate "Minecraft Preview" package. */
  installed: { version: string; preview: boolean } | null;
  /** Bedrock's own data folder was found, so worlds and packs can be managed. */
  dataFound: boolean;
  running: boolean;
}

export interface BedrockWorld {
  /** Opaque id for this listing; the main process maps it back to the folder. */
  id: string;
  name: string;
  /** "Shared" or a short label for the Xbox user folder the world belongs to. */
  owner: string;
  lastPlayed: number | null;
  /** world_icon.jpeg as a data: URL, when present and small. */
  icon: string | null;
}

export type BedrockPackKind = 'resource' | 'behavior' | 'skin' | 'world_template';

export interface BedrockPack {
  name: string;
  description: string;
  version: string;
  uuid: string | null;
  kind: BedrockPackKind;
  /** Behaviour packs with script modules run JavaScript inside the game's sandboxed Script API. */
  scripts: boolean;
}

export interface BedrockContent {
  worlds: BedrockWorld[];
  resourcePacks: BedrockPack[];
  behaviorPacks: BedrockPack[];
}

export interface BedrockImportItem {
  kind: 'world' | BedrockPackKind;
  name: string;
  version: string;
  uuid: string | null;
  scripts: boolean;
  /** Same uuid already installed: its version, and what the launcher will do about it. */
  existing: null | { version: string; action: 'replace' | 'skip' | 'keep-both' };
}

export interface BedrockImportReview {
  id: string;
  file: string;
  items: BedrockImportItem[];
  /** Xbox user folders a world can go to; the renderer picks one by index. */
  worldTargets: string[];
  warnings: string[];
  blockers: string[];
}

export interface BedrockServerStatus {
  latency: number;
  motd: string;
  subMotd: string;
  version: string;
  protocol: number;
  online: number;
  max: number;
  gamemode: string;
}

export interface BedrockHostInfo {
  state: HostState;
  lanAddresses: string[];
  /** Installed Bedrock Dedicated Server version, if any. */
  version: string | null;
}

// ── Updates ──────────────────────────────────────────────────────────────────

export type UpdateState = 'disabled' | 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';

export interface UpdateStatus {
  state: UpdateState;
  current: string;
  /** The newer version from the signed feed, once one is found. */
  latest: { version: string; notes: string; releasedAt: string; size: number } | null;
  /** The portable .exe can't replace itself; it links to the download page instead. */
  portable: boolean;
  /** Whether a download page is known (portable builds and manual installs open it). */
  hasDownloadPage: boolean;
  lastChecked: number | null;
  error: string | null;
}
