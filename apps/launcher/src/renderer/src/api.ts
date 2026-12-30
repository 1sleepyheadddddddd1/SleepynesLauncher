import type {
  AccountList,
  AppInfo,
  Avatar,
  BedrockContent,
  BedrockHostInfo,
  BedrockImportReview,
  BedrockServerStatus,
  BedrockStatus,
  DeviceCodeInfo,
  Diagnosis,
  LaunchRecordSummary,
  GameState,
  HostInfo,
  HostState,
  JarImportReview,
  LoaderAvailability,
  ModpackReview,
  ModHistoryEntry,
  ModKey,
  ModPlan,
  ModProject,
  ModSearchQuery,
  ModSearchResult,
  ModsState,
  ModUpdate,
  ModVersionInfo,
  NewProfile,
  NewsArticle,
  NewsItem,
  PackModInfo,
  ProfilePatch,
  Progress,
  SecurityStatus,
  ServerStatus,
  Settings,
  SettingsPatch,
  UpdateStatus,
  VersionList,
} from '@sleepynes/shared';

type Unsubscribe = () => void;

/** Typed view of the preload bridge (src/preload/index.ts). The main process validates every argument. */
export interface LauncherApi {
  info(): Promise<AppInfo>;
  minimize(): void;
  toggleMaximize(): void;
  close(): void;

  getSettings(): Promise<Settings>;
  setSettings(patch: SettingsPatch): Promise<Settings>;
  pickJava(): Promise<Settings>;
  clearJava(): Promise<Settings>;
  listVersions(): Promise<VersionList>;
  listMods(): Promise<PackModInfo[]>;
  pingServer(address: string): Promise<ServerStatus>;
  searchMods(query: ModSearchQuery): Promise<ModSearchResult>;
  modCategories(): Promise<string[]>;
  modProject(id: string): Promise<ModProject>;
  modVersions(id: string): Promise<ModVersionInfo[]>;
  modsState(): Promise<ModsState>;
  planMod(request: { projectId: string; versionId?: string }): Promise<ModPlan>;
  planModUpdates(projectIds: string[]): Promise<ModPlan>;
  applyModPlan(planId: string): Promise<void>;
  cancelModChange(): Promise<void>;
  removeMod(key: ModKey): Promise<void>;
  setModEnabled(key: ModKey, enabled: boolean): Promise<void>;
  checkModUpdates(): Promise<ModUpdate[]>;
  modHistory(): Promise<ModHistoryEntry[]>;
  undoModChange(id: string): Promise<void>;
  openModsFolder(): Promise<string>;
  /** Opens a native file dialog; null when cancelled. */
  pickJar(): Promise<JarImportReview | null>;
  confirmJar(reviewId: string): Promise<void>;
  /** Opens a native save dialog; the saved file name, or null when cancelled. */
  exportModList(): Promise<string | null>;
  pickModList(): Promise<ModPlan | null>;
  pickModpack(): Promise<ModpackReview | null>;
  installModpack(reviewId: string): Promise<Settings>;
  listNews(): Promise<NewsItem[]>;
  getNewsArticle(id: string): Promise<NewsArticle>;

  createProfile(input: NewProfile): Promise<Settings>;
  updateProfile(id: string, patch: ProfilePatch): Promise<Settings>;
  duplicateProfile(id: string): Promise<Settings>;
  deleteProfile(id: string): Promise<Settings>;
  selectProfile(id: string): Promise<Settings>;
  pickGameDir(id: string): Promise<Settings>;
  resetGameDir(id: string): Promise<Settings>;
  loaderAvailability(gameVersion: string): Promise<LoaderAvailability>;

  listAccounts(): Promise<AccountList>;
  selectAccount(id: string): Promise<AccountList>;
  removeAccount(id: string): Promise<AccountList>;
  addOffline(name: string): Promise<AccountList>;
  getAvatar(id: string): Promise<Avatar | null>;
  signOutMicrosoft(): Promise<AccountList>;
  loginMicrosoft(): Promise<AccountList>;
  cancelLogin(): Promise<void>;

  launch(options?: { join?: string }): Promise<void>;
  kill(): Promise<void>;
  cancelLaunch(): Promise<void>;
  openGameFolder(): Promise<string>;

  diagnosticsSummary(): Promise<string>;
  /** Diagnosis of the most recent launch, or null if nothing was launched yet. */
  analyzeLastCrash(): Promise<Diagnosis | null>;
  checkProfile(): Promise<Diagnosis>;
  /** Applies one reviewed fix; resolves to the fix's label. */
  applyDiagnosticFix(diagnosisId: string, index: number): Promise<string>;
  saveDiagnosticReport(diagnosisId: string): Promise<string | null>;
  launchHistory(): Promise<LaunchRecordSummary[]>;
  openLogs(): Promise<string>;
  clearSkinCache(): Promise<void>;
  openDataFolder(): Promise<string>;
  securityStatus(): Promise<SecurityStatus>;

  serverInfo(): Promise<HostInfo>;
  startServer(): Promise<void>;
  stopServer(): Promise<void>;
  serverCommand(command: string): Promise<void>;
  syncWhitelist(): Promise<void>;
  openServerFolder(): Promise<string>;

  bedrockStatus(): Promise<BedrockStatus>;
  playBedrock(): Promise<void>;
  openBedrockStore(): Promise<void>;
  bedrockContent(): Promise<BedrockContent>;
  openBedrockFolder(which: 'worlds' | 'resource_packs' | 'behavior_packs' | 'root'): Promise<string>;
  /** Opens a native file dialog; null when cancelled. */
  pickBedrockImport(): Promise<BedrockImportReview | null>;
  confirmBedrockImport(reviewId: string, worldTarget: number): Promise<{ imported: number; skipped: number }>;
  /** Opens a native save dialog; the saved file name, or null when cancelled. */
  exportBedrockWorld(worldId: string): Promise<string | null>;
  pingBedrock(address: string): Promise<BedrockServerStatus>;
  joinBedrock(address: string): Promise<void>;
  bedrockHostInfo(): Promise<BedrockHostInfo>;
  startBedrockHost(): Promise<void>;
  stopBedrockHost(): Promise<void>;
  bedrockHostCommand(command: string): Promise<void>;
  syncBedrockAllowlist(): Promise<void>;
  openBedrockHostFolder(): Promise<string>;

  updateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  /** Starts the verified installer; the launcher then quits and reopens updated. */
  installUpdate(): Promise<void>;
  openUpdatePage(): Promise<void>;

  onMaximized(cb: (maximized: boolean) => void): Unsubscribe;
  onAuthCode(cb: (info: DeviceCodeInfo) => void): Unsubscribe;
  onProgress(cb: (p: Progress) => void): Unsubscribe;
  onLog(cb: (line: string) => void): Unsubscribe;
  onState(cb: (state: GameState) => void): Unsubscribe;
  onExited(cb: (e: { code: number | null; outcome?: LaunchRecordSummary['outcome'] | null }) => void): Unsubscribe;
  onServerState(cb: (state: HostState) => void): Unsubscribe;
  onBedrockHostState(cb: (state: HostState) => void): Unsubscribe;
  onBedrockHostLog(cb: (line: string) => void): Unsubscribe;
  onBedrockHostProgress(cb: (p: Progress) => void): Unsubscribe;
  onUpdateStatus(cb: (s: UpdateStatus) => void): Unsubscribe;
  onServerLog(cb: (line: string) => void): Unsubscribe;
  onServerProgress(cb: (p: Progress) => void): Unsubscribe;
  onSettingsChanged(cb: (s: Settings) => void): Unsubscribe;
  onModsProgress(cb: (p: Progress) => void): Unsubscribe;
}

export const api = (window as unknown as { launcher: LauncherApi }).launcher;

// ipcRenderer.invoke wraps main-process errors as "Error invoking remote method 'x': Error: msg".
export const cleanError = (err: unknown): string =>
  String((err as { message?: unknown })?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
