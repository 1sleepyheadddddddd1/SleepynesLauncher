import { contextBridge, ipcRenderer } from 'electron';
import type { IpcEventChannel, IpcInvokeChannel, IpcSendChannel } from '@sleepynes/shared';

// Type-only imports above: this file must stay a self-contained bundle (sandboxed preloads can only
// require 'electron'). All validation happens in the main process; this is just a narrow, named surface.
const invoke =
  (channel: IpcInvokeChannel) =>
  (...args: unknown[]) =>
    ipcRenderer.invoke(channel, ...args);
const send = (channel: IpcSendChannel) => () => ipcRenderer.send(channel);
const subscribe = (channel: IpcEventChannel) => (callback: (payload: unknown) => void) => {
  const handler = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
};

contextBridge.exposeInMainWorld('launcher', {
  info: invoke('app:info'),
  minimize: send('window:minimize'),
  toggleMaximize: send('window:toggleMaximize'),
  close: send('window:close'),

  getSettings: invoke('settings:get'),
  setSettings: invoke('settings:set'),
  pickJava: invoke('java:pick'),
  clearJava: invoke('java:clear'),
  listVersions: invoke('versions:list'),
  listMods: invoke('mods:list'),
  pingServer: invoke('servers:ping'),
  searchMods: invoke('modrinth:search'),
  modCategories: invoke('modrinth:categories'),
  modProject: invoke('modrinth:project'),
  modVersions: invoke('modrinth:versions'),
  modsState: invoke('mods:state'),
  planMod: invoke('mods:plan'),
  planModUpdates: invoke('mods:planUpdates'),
  applyModPlan: invoke('mods:apply'),
  cancelModChange: invoke('mods:cancel'),
  removeMod: invoke('mods:remove'),
  setModEnabled: invoke('mods:setEnabled'),
  checkModUpdates: invoke('mods:checkUpdates'),
  modHistory: invoke('mods:history'),
  undoModChange: invoke('mods:undo'),
  openModsFolder: invoke('mods:openFolder'),
  pickJar: invoke('mods:pickJar'),
  confirmJar: invoke('mods:confirmJar'),
  exportModList: invoke('mods:exportList'),
  pickModList: invoke('mods:pickList'),
  pickModpack: invoke('modpacks:pick'),
  installModpack: invoke('modpacks:install'),
  listNews: invoke('news:list'),
  getNewsArticle: invoke('news:article'),

  createProfile: invoke('profiles:create'),
  updateProfile: invoke('profiles:update'),
  duplicateProfile: invoke('profiles:duplicate'),
  deleteProfile: invoke('profiles:delete'),
  selectProfile: invoke('profiles:select'),
  pickGameDir: invoke('profiles:pickGameDir'),
  resetGameDir: invoke('profiles:resetGameDir'),
  loaderAvailability: invoke('loaders:availability'),

  listAccounts: invoke('accounts:list'),
  selectAccount: invoke('accounts:select'),
  removeAccount: invoke('accounts:remove'),
  addOffline: invoke('accounts:addOffline'),
  getAvatar: invoke('accounts:avatar'),
  signOutMicrosoft: invoke('accounts:signOutMicrosoft'),
  loginMicrosoft: invoke('auth:microsoft'),
  cancelLogin: invoke('auth:cancel'),

  launch: invoke('game:launch'),
  kill: invoke('game:kill'),
  cancelLaunch: invoke('game:cancel'),
  openGameFolder: invoke('folder:open'),

  diagnosticsSummary: invoke('diagnostics:summary'),
  analyzeLastCrash: invoke('diagnostics:analyzeLast'),
  checkProfile: invoke('diagnostics:checkProfile'),
  applyDiagnosticFix: invoke('diagnostics:applyFix'),
  saveDiagnosticReport: invoke('diagnostics:saveReport'),
  launchHistory: invoke('diagnostics:launchHistory'),
  openLogs: invoke('diagnostics:openLogs'),
  clearSkinCache: invoke('privacy:clearSkinCache'),
  openDataFolder: invoke('privacy:openDataFolder'),
  securityStatus: invoke('security:status'),

  serverInfo: invoke('server:info'),
  startServer: invoke('server:start'),
  stopServer: invoke('server:stop'),
  serverCommand: invoke('server:command'),
  syncWhitelist: invoke('server:syncWhitelist'),
  openServerFolder: invoke('server:openFolder'),

  bedrockStatus: invoke('bedrock:status'),
  playBedrock: invoke('bedrock:play'),
  openBedrockStore: invoke('bedrock:openStore'),
  bedrockContent: invoke('bedrock:content'),
  openBedrockFolder: invoke('bedrock:openFolder'),
  pickBedrockImport: invoke('bedrock:pickImport'),
  confirmBedrockImport: invoke('bedrock:confirmImport'),
  exportBedrockWorld: invoke('bedrock:exportWorld'),
  pingBedrock: invoke('bedrock:ping'),
  joinBedrock: invoke('bedrock:join'),
  bedrockHostInfo: invoke('bedrock:hostInfo'),
  startBedrockHost: invoke('bedrock:hostStart'),
  stopBedrockHost: invoke('bedrock:hostStop'),
  bedrockHostCommand: invoke('bedrock:hostCommand'),
  syncBedrockAllowlist: invoke('bedrock:hostSyncAllowlist'),
  openBedrockHostFolder: invoke('bedrock:hostOpenFolder'),

  updateStatus: invoke('updates:status'),
  checkForUpdates: invoke('updates:check'),
  downloadUpdate: invoke('updates:download'),
  installUpdate: invoke('updates:install'),
  openUpdatePage: invoke('updates:openPage'),

  onMaximized: subscribe('window:maximized'),
  onAuthCode: subscribe('auth:code'),
  onProgress: subscribe('game:progress'),
  onLog: subscribe('game:log'),
  onState: subscribe('game:state'),
  onExited: subscribe('game:exited'),
  onServerState: subscribe('server:state'),
  onServerLog: subscribe('server:log'),
  onServerProgress: subscribe('server:progress'),
  onSettingsChanged: subscribe('settings:changed'),
  onModsProgress: subscribe('mods:progress'),
  onBedrockHostState: subscribe('bedrock:hostState'),
  onBedrockHostLog: subscribe('bedrock:hostLog'),
  onBedrockHostProgress: subscribe('bedrock:hostProgress'),
  onUpdateStatus: subscribe('updates:status'),
});
