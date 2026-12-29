import os from 'node:os';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import type { z } from 'zod';
import { IpcInvoke, IpcSend, type IpcEventChannel, type IpcInvokeChannel, type SecurityStatus } from '@sleepynes/shared';
import { APP_NAME, MOD_PACK, MS_CLIENT_ID } from '../config';
import { paths } from '../paths';
import * as settings from '../settings/store';
import * as accounts from '../auth/accounts';
import { startDeviceLogin } from '../auth/microsoft';
import { getAvatar } from '../auth/skins';
import { listPlayableVersions } from '../game/versions';
import { enabledModSlugs, launchGame } from '../game/launch';
import { validateJavaExecutable } from '../game/java';
import { projectInfo } from '../mods/modpack';
import { loaderVersions } from '../game/modloaders';
import * as mods from '../mods/manager';
import * as imports from '../mods/imports';
import * as diagnostics from '../diagnostics';
import { getProject, modCategories, projectVersionsFor, searchMods, toVersionInfo } from '../mods/modrinth';
import { validateGameDir } from '../security/game-dir';
import { pingServer } from '../net/ping';
import { getArticle, listNews } from '../net/news';
import * as host from '../server/host';
import { isTrustedUrl, parseArgs, toUserMessage } from './validate';
import { registerBedrockIpc } from './bedrock';
import { registerUpdateIpc } from './updates';

type Args<C extends IpcInvokeChannel> = z.infer<(typeof IpcInvoke)[C]>;

// A server that doesn't answer is a normal result here (its card says "offline"), not something for the Console tab.
const QUIET_CHANNELS = new Set<IpcInvokeChannel>(['servers:ping', 'bedrock:ping']);

export function registerIpc({ getWindow, dev }: { getWindow: () => BrowserWindow | null; dev: boolean }) {
  let game: ChildProcess | null = null;
  let launchAbort: AbortController | null = null;
  let login: ReturnType<typeof startDeviceLogin> | null = null;
  let serverProc: ChildProcess | null = null;
  /** The Minecraft version of the server being prepared or running; the selected profile can change meanwhile. */
  let serverVersion: string | null = null;
  let serverState: 'stopped' | 'preparing' | 'starting' | 'running' = 'stopped';
  let quitting = false;

  const send = (channel: IpcEventChannel, payload: unknown) => getWindow()?.webContents.send(channel, payload);

  function handle<C extends IpcInvokeChannel>(channel: C, fn: (...args: Args<C>) => unknown) {
    ipcMain.handle(channel, async (event, ...raw: unknown[]) => {
      if (!isTrustedUrl(event.senderFrame?.url, dev)) throw new Error('Untrusted sender');
      const args = parseArgs(IpcInvoke[channel], raw) as Args<C>;
      try {
        return await fn(...args);
      } catch (err) {
        throw new Error(toUserMessage(err, QUIET_CHANNELS.has(channel) ? undefined : (line) => send('game:log', line)));
      }
    });
  }

  for (const channel of IpcSend) {
    ipcMain.on(channel, (event) => {
      if (!isTrustedUrl(event.senderFrame?.url, dev)) return;
      const win = getWindow();
      if (channel === 'window:minimize') win?.minimize();
      else if (channel === 'window:toggleMaximize') win?.isMaximized() ? win.unmaximize() : win?.maximize();
      else if (channel === 'window:close') win?.close();
    });
  }

  const currentGameVersion = () => settings.selectedProfile().gameVersion;
  const bedrock = registerBedrockIpc({ handle, send, getWindow, javaServerRunning: () => !!serverProc });
  registerUpdateIpc({
    handle,
    send,
    getWindow,
    // Installing replaces the launcher's files, so it waits until nothing it started is still running.
    busyReason: () =>
      game || launchAbort ? 'Close Minecraft before updating' : serverProc || bedrock.running() ? 'Stop your hosted server before updating' : null,
  });

  handle('app:info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    msConfigured: Boolean(MS_CLIENT_ID),
    totalMemoryMb: Math.floor(os.totalmem() / 1024 / 1024),
  }));

  // ── Settings & profiles ─────────────────────────────────────────────────────
  handle('settings:get', () => settings.get());
  handle('settings:set', (patch) => settings.update(patch));
  handle('java:pick', async () => {
    const win = getWindow();
    const options = { title: 'Choose a Java executable', properties: ['openFile' as const], filters: [{ name: 'Java', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const file = result.filePaths[0];
    if (result.canceled || !file) return settings.get();
    return settings.setJavaPath(await validateJavaExecutable(file, true));
  });
  handle('java:clear', () => settings.setJavaPath(''));

  handle('profiles:create', (input) => settings.createProfile(input));
  handle('profiles:update', (id, patch) => settings.updateProfile(id, patch));
  handle('profiles:duplicate', (id) => settings.duplicateProfile(id));
  handle('profiles:delete', (id) => settings.deleteProfile(id));
  handle('profiles:select', (id) => settings.selectProfile(id));
  // Custom game folders come only from the native folder dialog, then pass validateGameDir.
  handle('profiles:pickGameDir', async (id) => {
    const win = getWindow();
    const options = { title: 'Choose a game folder for this profile', properties: ['openDirectory' as const, 'createDirectory' as const] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const dir = result.filePaths[0];
    if (result.canceled || !dir) return settings.get();
    return settings.setProfileGameDir(id, await validateGameDir(dir, paths.root()));
  });
  handle('profiles:resetGameDir', (id) => settings.setProfileGameDir(id, null));
  handle('loaders:availability', async (gameVersion) => {
    const [fabric, others] = await Promise.all([
      listPlayableVersions().then((l) => l.versions.find((v) => v.id === gameVersion)?.fabric ?? false, () => false),
      loaderVersions(gameVersion),
    ]);
    return { fabric, ...others };
  });

  // ── Content ─────────────────────────────────────────────────────────────────
  handle('versions:list', () => listPlayableVersions());
  handle('mods:list', async () => {
    const info = await projectInfo(MOD_PACK.map((m) => m.slug));
    return MOD_PACK.map((m) => ({ ...m, ...info[m.slug] }));
  });
  handle('servers:ping', (address) => pingServer(address));
  // ── Mod browser & manager ───────────────────────────────────────────────────
  // Mod files can't be swapped while Minecraft has them open.
  const requireIdle = () => {
    if (game || launchAbort) throw new Error('Close Minecraft before changing mods');
  };
  let modsAbort: AbortController | null = null;
  handle('modrinth:search', async (query) => {
    const profile = settings.selectedProfile();
    const unavailable = mods.unavailableReason(profile);
    if (unavailable) return { hits: [], total: 0, offset: query.offset, unavailable };
    const ctx = mods.contextFor(profile);
    return { ...(await searchMods(query, ctx.loader, ctx.gameVersion)), offset: query.offset, unavailable: null };
  });
  handle('modrinth:categories', () => modCategories());
  handle('modrinth:project', (id) => getProject(id));
  handle('modrinth:versions', async (id) => {
    const ctx = mods.contextFor(settings.selectedProfile());
    return (await projectVersionsFor(id, ctx.loader, ctx.gameVersion)).slice(0, 50).map(toVersionInfo);
  });
  handle('mods:state', () => mods.modsState(settings.selectedProfile()));
  handle('mods:plan', ({ projectId, versionId }) =>
    mods.createPlan(settings.get(), settings.selectedProfile(), [{ projectId, versionId, reason: 'requested', requiredBy: null, replaces: null }]),
  );
  handle('mods:planUpdates', (ids) => mods.planUpdates(settings.get(), settings.selectedProfile(), ids));
  handle('mods:apply', async (planId) => {
    requireIdle();
    if (modsAbort) throw new Error('Another mod change is in progress');
    const abort = new AbortController();
    modsAbort = abort;
    try {
      await mods.applyPlan(settings.selectedProfile(), planId, { signal: abort.signal, onProgress: (p) => send('mods:progress', p) });
    } finally {
      modsAbort = null;
    }
  });
  handle('mods:cancel', () => modsAbort?.abort(new Error('Cancelled')));
  handle('mods:remove', (key) => {
    requireIdle();
    return mods.removeMod(settings.selectedProfile(), key);
  });
  handle('mods:setEnabled', (key, enabled) => {
    requireIdle();
    return mods.setModEnabled(settings.selectedProfile(), key, enabled);
  });
  handle('mods:checkUpdates', () => mods.checkUpdates(settings.get(), settings.selectedProfile()));
  handle('mods:history', () => mods.modHistory(settings.selectedProfile()));
  handle('mods:undo', (id) => {
    requireIdle();
    return mods.undoLast(settings.selectedProfile(), id);
  });
  // ── Stage 6: own jars, mod lists, modpacks ──────────────────────────────────
  const pickFile = async (title: string, filters: Electron.FileFilter[]) => {
    const win = getWindow();
    const options = { title, properties: ['openFile' as const], filters };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  };
  handle('mods:pickJar', async () => {
    const file = await pickFile('Import a mod (.jar)', [{ name: 'Minecraft mods', extensions: ['jar'] }]);
    return file ? imports.reviewJar(settings.selectedProfile(), file) : null;
  });
  handle('mods:confirmJar', (id) => {
    requireIdle();
    return imports.confirmJar(settings.selectedProfile(), id);
  });
  handle('mods:exportList', async () => {
    const profile = settings.selectedProfile();
    const state = await mods.modsState(profile);
    const list = await imports.buildModList(profile, state.manual.map((m) => m.file));
    const win = getWindow();
    const options = { title: 'Export mod list', defaultPath: `${profile.name.replace(/[^\w .-]/g, '_')}.sleepynes-mods.json`, filters: [{ name: 'SleepynesLauncher mod list', extensions: ['json'] }] };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await fsp.writeFile(result.filePath, JSON.stringify(list, null, 2));
    return path.basename(result.filePath);
  });
  handle('mods:pickList', async () => {
    const file = await pickFile('Import a mod list', [{ name: 'SleepynesLauncher mod list', extensions: ['json'] }]);
    if (!file) return null;
    if ((await fsp.stat(file)).size > 1024 * 1024) throw new Error('That file is too large to be a mod list');
    const profile = settings.selectedProfile();
    return imports.planFromModList(settings.get(), profile, await fsp.readFile(file, 'utf8'), (pack) => {
      // Through the same validated path as the UI's own pack toggles.
      settings.updateProfile(profile.id, { mods: { ...settings.selectedProfile().mods, ...pack } });
    });
  });
  handle('modpacks:pick', async () => {
    const file = await pickFile('Install a Modrinth modpack (.mrpack)', [{ name: 'Modrinth modpack', extensions: ['mrpack'] }]);
    return file ? imports.reviewMrpack(file) : null;
  });
  handle('modpacks:install', async (id) => {
    if (modsAbort) throw new Error('Another mod change is in progress');
    const abort = new AbortController();
    modsAbort = abort;
    try {
      const profile = await imports.installMrpack({
        reviewId: id,
        signal: abort.signal,
        onProgress: (p) => send('mods:progress', p),
        createProfile: (name, gameVersion, loader) => {
          const s = settings.createProfile({ name, gameVersion, loader });
          const created = settings.selectedProfile(s);
          // A modpack brings its own mods: switch the performance pack off for this profile.
          settings.updateProfile(created.id, { mods: Object.fromEntries(MOD_PACK.filter((m) => !m.locked).map((m) => [m.slug, false])) });
          return settings.selectedProfile();
        },
        removeProfile: (pid) => {
          if (settings.get().profiles.length > 1) settings.deleteProfile(pid);
        },
      });
      return settings.selectProfile(profile.id);
    } finally {
      modsAbort = null;
    }
  });

  handle('mods:openFolder', async () => {
    const dir = path.join(paths.profileDir(settings.selectedProfile()), 'mods');
    await fsp.mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });

  handle('news:list', () => listNews({ includeSnapshots: settings.get().newsSnapshots }));
  handle('news:article', (id) => getArticle(id));

  // ── Accounts ────────────────────────────────────────────────────────────────
  handle('accounts:list', () => accounts.list());
  handle('accounts:select', (id) => accounts.select(id));
  handle('accounts:remove', (id) => accounts.remove(id));
  handle('accounts:addOffline', (name) => accounts.addOffline(name));
  handle('accounts:avatar', (id) => (settings.get().loadSkins && accounts.has(id) ? getAvatar(id) : null));
  handle('accounts:signOutMicrosoft', () => accounts.removeAllMicrosoft());

  handle('auth:microsoft', async () => {
    login?.cancel();
    const current = startDeviceLogin({ onCode: (info) => send('auth:code', info) });
    login = current;
    try {
      return accounts.addMicrosoft(await current.promise);
    } finally {
      if (login === current) login = null;
    }
  });
  handle('auth:cancel', () => login?.cancel());

  // ── Game ────────────────────────────────────────────────────────────────────
  handle('game:launch', async (...args) => {
    const options = args[0];
    if (game || launchAbort) throw new Error('Minecraft is already starting or running');
    const current = settings.get();
    const profile = settings.selectedProfile(current);
    const abort = new AbortController();
    launchAbort = abort;
    send('game:state', 'preparing');
    // Everything this launch prints is kept (locally, bounded) so a crash can be diagnosed afterwards.
    await diagnostics.startCapture(current, profile);
    const log = (line: string) => {
      diagnostics.captureLine(line);
      send('game:log', line);
    };
    try {
      const session = await accounts.getLaunchSession();
      game = await launchGame({
        settings: current,
        profile,
        session,
        joinAddress: options?.join,
        signal: abort.signal,
        onProgress: (p) => send('game:progress', p),
        onLog: log,
        onReady: () => {
          diagnostics.markReady();
          send('game:state', 'running');
          // Hide only once the game window is actually up, not the moment Java starts.
          if (current.hideOnLaunch) getWindow()?.hide();
        },
      });
    } catch (err) {
      const cancelled = abort.signal.aborted;
      const message = cancelled ? 'Launch cancelled' : toUserMessage(err);
      log(`[launcher] ${message}`);
      if (cancelled) diagnostics.markClosedByUser();
      await diagnostics.finishCapture({ exitCode: null, error: cancelled ? undefined : message });
      send('game:state', 'idle');
      throw cancelled ? new Error('Launch cancelled') : err;
    } finally {
      launchAbort = null;
    }

    settings.touchProfile(profile.id);
    send('game:state', 'starting');
    game.on('exit', (code) => {
      game = null;
      log(`[launcher] Minecraft exited with code ${code}`);
      void diagnostics.finishCapture({ exitCode: code }).then((outcome) => send('game:exited', { code, outcome }));
      send('game:state', 'idle');
      const win = getWindow();
      if (win) {
        if (!win.isVisible()) win.show();
      } else if (!serverProc && !bedrock.running()) {
        // The window was closed while playing; the app only stayed open for the game, so it ends with it.
        app.quit();
      }
    });
  });
  // Cancels a launch that is still installing; once Java runs, cancelling closes the game.
  handle('game:cancel', () => {
    if (launchAbort) launchAbort.abort(new Error('Launch cancelled'));
    else if (game) {
      diagnostics.markClosedByUser();
      game.kill();
    }
  });
  handle('game:kill', () => {
    if (!game) return;
    diagnostics.markClosedByUser(); // the user's decision, not a crash
    game.kill();
  });

  // ── Diagnostics ─────────────────────────────────────────────────────────────
  diagnostics.setRecordsDirFor(path.join(app.getPath('userData'), 'diagnostics'));
  handle('diagnostics:analyzeLast', () => diagnostics.analyzeLastCrash({ appVersion: app.getVersion(), player: accounts.selectedName() }));
  handle('diagnostics:checkProfile', () => diagnostics.checkProfile({ settings: settings.get(), profile: settings.selectedProfile(), player: accounts.selectedName(), appVersion: app.getVersion() }));
  handle('diagnostics:applyFix', (id, index) => {
    requireIdle();
    const profile = settings.selectedProfile();
    return diagnostics.applyFix(id, index, {
      profile,
      setProfileMemory: (mb) => settings.updateProfile(profile.id, { memoryMb: mb }),
      useAutoJava: () => settings.setJavaPath(''),
    });
  });
  handle('diagnostics:saveReport', async (id) => {
    const stored = diagnostics.getDiagnosis(id);
    if (!stored) throw new Error('That diagnosis is no longer available; run it again');
    const win = getWindow();
    const options = { title: 'Save diagnostic report', defaultPath: `sleepynes-report-${new Date().toISOString().slice(0, 10)}.txt`, filters: [{ name: 'Text', extensions: ['txt'] }] };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await fsp.writeFile(result.filePath, stored.diagnosis.report);
    return path.basename(result.filePath);
  });
  handle('diagnostics:launchHistory', async () => (await diagnostics.launchHistory()).slice(-20).reverse());

  const instanceDir = () => paths.profileDir(settings.selectedProfile());
  handle('folder:open', async () => {
    const dir = instanceDir();
    await fsp.mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // ── Diagnostics, privacy, security ──────────────────────────────────────────
  // A support summary with no names, account ids, tokens or local paths in it.
  handle('diagnostics:summary', () => {
    const s = settings.get();
    const profile = settings.selectedProfile(s);
    const accts = accounts.list().accounts;
    return [
      `${APP_NAME} ${app.getVersion()} (${app.isPackaged ? 'installed' : 'development'})`,
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
      `Windows ${os.release()} ${process.arch} · RAM ${Math.round(os.totalmem() / 1024 ** 3)} GB · ${os.cpus().length} threads`,
      `Profile: ${profile.loader} ${profile.gameVersion ?? '(no version)'} · memory ${profile.memoryMb ?? s.memoryMb} MB · mods ${profile.loader === 'fabric' ? enabledModSlugs(profile).join(', ') : 'none'}`,
      `Java: ${s.javaPath ? 'custom executable' : 'automatic (Mojang runtime)'}`,
      `Window: ${s.fullscreen ? 'fullscreen' : `${s.width}x${s.height}`} · downloads ×${s.downloadConcurrency} · pre-release mods ${s.allowPrereleaseMods ? 'on' : 'off'}`,
      `Accounts: ${accts.filter((a) => a.type === 'msa').length} Microsoft, ${accts.filter((a) => a.type === 'offline').length} offline`,
      `Secure storage: ${accounts.encryptionAvailable() ? 'available' : 'UNAVAILABLE'}`,
    ].join('\n');
  });
  handle('diagnostics:openLogs', async () => {
    const logs = path.join(instanceDir(), 'logs');
    const exists = await fsp.stat(logs).then((st) => st.isDirectory(), () => false);
    if (!exists) throw new Error('No game logs yet. Launch this profile once first.');
    return shell.openPath(logs);
  });
  handle('privacy:clearSkinCache', async () => {
    await fsp.rm(path.join(paths.cache(), 'skins'), { recursive: true, force: true });
  });
  handle('privacy:openDataFolder', () => shell.openPath(app.getPath('userData')));
  handle(
    'security:status',
    (): SecurityStatus => ({
      encryptionAvailable: accounts.encryptionAvailable(),
      packaged: app.isPackaged,
      sandbox: true,
      contextIsolation: true,
      csp: dev ? 'development' : 'strict',
      microsoftAccounts: accounts.microsoftCount(),
      electron: process.versions.electron ?? '',
      chrome: process.versions.chrome ?? '',
    }),
  );

  // ── Hosted server ───────────────────────────────────────────────────────────
  const setServerState = (state: typeof serverState) => {
    serverState = state;
    send('server:state', state);
  };
  const serverEnded = () => {
    serverProc = null;
    serverVersion = null;
    setServerState('stopped');
    if (quitting && !bedrock.running()) app.quit();
  };

  handle('server:info', () => ({ state: serverState, lanAddresses: host.lanAddresses() }));
  handle('server:start', async () => {
    if (serverState !== 'stopped') throw new Error('The server is already running');
    const { server: cfg } = settings.get();
    const gameVersion = currentGameVersion();
    if (!gameVersion) throw new Error('Pick a Minecraft version for the selected profile first');
    if (!cfg.eulaAccepted) throw new Error('You need to accept the Minecraft EULA to run a server');

    setServerState('preparing');
    serverVersion = gameVersion;
    let proc: ChildProcess;
    try {
      const prepared = await host.prepareServer({
        gameVersion,
        port: cfg.port,
        motd: cfg.motd,
        host: accounts.selectedName(),
        friends: cfg.friends,
        eulaAccepted: cfg.eulaAccepted,
        grantHostOp: cfg.grantHostOp,
        onlineMode: cfg.onlineMode,
        onProgress: (p) => send('server:progress', p),
      });
      setServerState('starting');
      proc = host.startServer({
        ...prepared,
        memoryMb: cfg.memoryMb,
        onLog: (line) => {
          send('server:log', line);
          if (serverState === 'starting' && /Done \([\d.,]+s\)!/.test(line)) setServerState('running');
        },
      });
    } catch (err) {
      serverVersion = null;
      setServerState('stopped');
      throw err;
    }
    serverProc = proc;
    proc.on('error', (err) => {
      send('server:log', `[launcher] Server failed to start: ${err.message}`);
      // Without a pid it never ran, so no 'exit' will follow.
      if (proc.pid === undefined) serverEnded();
    });
    proc.on('exit', (code) => {
      send('server:log', `[launcher] Server stopped (exit code ${code})`);
      serverEnded();
    });
  });
  // "stop" lets the server save the world first, unlike killing the process.
  handle('server:stop', () => {
    serverProc?.stdin?.write('stop\n');
  });
  handle('server:command', (command) => {
    const line = command.replace(/[\r\n]/g, '').replace(/^\//, '');
    if (serverProc && line) serverProc.stdin?.write(`${line}\n`);
  });
  handle('server:syncWhitelist', async () => {
    const { server: cfg } = settings.get();
    const gameVersion = serverVersion ?? currentGameVersion();
    if (gameVersion) await host.syncWhitelist(serverProc, { gameVersion, host: accounts.selectedName(), friends: cfg.friends, grantHostOp: cfg.grantHostOp, onlineMode: cfg.onlineMode });
  });
  handle('server:openFolder', async () => {
    const gameVersion = currentGameVersion();
    const dir = gameVersion ? paths.serverDir(gameVersion) : paths.root();
    await fsp.mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });

  // Keep the renderer in sync when settings change from the main side (profile timestamps, Java picker, ...).
  settings.onChange((s) => send('settings:changed', s));

  // Called when the last window closes. Returns true if the app may quit now.
  return {
    onAllWindowsClosed(): boolean {
      const bedrockStopped = bedrock.onAllWindowsClosed();
      if (serverProc) {
        // Save the world before exiting; the server's exit handler calls app.quit().
        quitting = true;
        const stopping = serverProc;
        stopping.stdin?.write('stop\n');
        // A server that ignores "stop" (e.g. still starting) must not keep the app open forever.
        setTimeout(() => stopping.exitCode === null && stopping.kill(), 60_000).unref();
        return false;
      }
      // Keep running while the game is open with the launcher hidden.
      return bedrockStopped && !game;
    },
  };
}
