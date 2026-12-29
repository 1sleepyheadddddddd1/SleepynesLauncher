import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { app, dialog, shell, type BrowserWindow } from 'electron';
import type { z } from 'zod';
import type { HostState, IpcEventChannel, IpcInvoke, IpcInvokeChannel } from '@sleepynes/shared';
import { paths } from '../paths';
import * as settings from '../settings/store';
import { lanAddresses } from '../server/host';
import { safeJoin } from '../security/safe-path';
import * as game from '../bedrock/game';
import * as content from '../bedrock/content';
import * as bds from '../bedrock/server';
import { pingBedrock } from '../bedrock/ping';

type Args<C extends IpcInvokeChannel> = z.infer<(typeof IpcInvoke)[C]>;
type Handle = <C extends IpcInvokeChannel>(channel: C, fn: (...args: Args<C>) => unknown) => void;

export function registerBedrockIpc({ handle, send, getWindow, javaServerRunning }: { handle: Handle; send: (channel: IpcEventChannel, payload: unknown) => void; getWindow: () => BrowserWindow | null; javaServerRunning: () => boolean }) {
  content.setBedrockDirs(game.bedrockDataRoot, () => path.join(paths.cache(), 'bedrock-import'));
  const serverDir = () => safeJoin(paths.root(), 'bedrock-server');
  let proc: ChildProcess | null = null;
  let state: HostState = 'stopped';
  let quitting = false;

  const setState = (next: HostState) => {
    state = next;
    send('bedrock:hostState', next);
  };
  const log = (line: string) => send('bedrock:hostLog', line);
  const serverEnded = () => {
    proc = null;
    setState('stopped');
    // With both servers running, the app quits once the last one has saved and exited.
    if (quitting && !javaServerRunning()) app.quit();
  };
  const showOpen = (options: Electron.OpenDialogOptions) => {
    const win = getWindow();
    return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
  };

  // ── The game ────────────────────────────────────────────────────────────────
  handle('bedrock:status', () => game.bedrockStatus());
  handle('bedrock:play', () => game.playBedrock());
  handle('bedrock:openStore', () => {
    game.forgetInstallCache();
    return game.openStore();
  });

  // ── Worlds & packs ──────────────────────────────────────────────────────────
  handle('bedrock:content', () => content.listContent());
  handle('bedrock:openFolder', async (which) => {
    const dir = content.folderFor(which, (await content.userFolders())[0]);
    if (!(await fsp.stat(dir).then((s) => s.isDirectory(), () => false))) throw new Error('That folder does not exist yet. Start Minecraft for Windows once first.');
    return shell.openPath(dir);
  });
  handle('bedrock:pickImport', async () => {
    const result = await showOpen({ title: 'Import a Bedrock world or add-on', properties: ['openFile'], filters: [{ name: 'Bedrock content', extensions: ['mcpack', 'mcaddon', 'mcworld', 'mctemplate'] }] });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    return content.reviewImport(file, await game.isGameRunning());
  });
  handle('bedrock:confirmImport', (id, target) => content.confirmImport(id, target));
  handle('bedrock:exportWorld', async (id) => {
    const dir = content.worldDir(id);
    // LevelDB keeps the world open while it's being played; a copy taken then can be inconsistent.
    if (await game.isGameRunning()) throw new Error('Close Minecraft before exporting a world, so the copy is complete.');
    const name = (await fsp.readFile(path.join(dir, 'levelname.txt'), 'utf8').catch(() => 'world')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim().slice(0, 64) || 'world';
    const win = getWindow();
    const options = { title: 'Export world', defaultPath: path.join(app.getPath('documents'), `${name}.mcworld`), filters: [{ name: 'Bedrock world', extensions: ['mcworld'] }] };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await content.exportWorld(id, result.filePath);
    return path.basename(result.filePath);
  });

  // ── Servers ─────────────────────────────────────────────────────────────────
  handle('bedrock:ping', async (address) => {
    const pong = await pingBedrock(address);
    return { latency: pong.latency, motd: pong.motd, subMotd: pong.subMotd, version: pong.version, protocol: pong.protocol, online: pong.online, max: pong.max, gamemode: pong.gamemode };
  });
  handle('bedrock:join', (address) => game.joinBedrockServer(address));

  // ── Hosted Bedrock Dedicated Server ─────────────────────────────────────────
  handle('bedrock:hostInfo', async () => ({ state, lanAddresses: lanAddresses(), version: await bds.installedBdsVersion(serverDir()) }));
  handle('bedrock:hostStart', async () => {
    if (state !== 'stopped') throw new Error('The Bedrock server is already running');
    const { bedrockHost: cfg } = settings.get();
    // Downloading BDS means agreeing to the Minecraft EULA and Privacy Policy; only the player can do that.
    if (!cfg.eulaAccepted) throw new Error('You need to accept the Minecraft EULA and Privacy Policy to run a Bedrock server');
    setState('preparing');
    let child: ChildProcess;
    try {
      const dir = serverDir();
      await bds.ensureBds(dir, paths.cache(), (p) => send('bedrock:hostProgress', p), log);
      await bds.writeConfig(dir, cfg);
      setState('starting');
      child = bds.startBds(dir, (line) => {
        log(line);
        if (state === 'starting' && /Server started\./.test(line)) setState('running');
      });
    } catch (err) {
      setState('stopped');
      throw err;
    }
    proc = child;
    child.on('error', (err) => {
      log(`[launcher] Bedrock server failed to start: ${err.message}`);
      // Without a pid it never ran, so no 'exit' will follow.
      if (child.pid === undefined) serverEnded();
    });
    child.on('exit', (code) => {
      log(`[launcher] Bedrock server stopped (exit code ${code})`);
      serverEnded();
    });
  });
  // "stop" saves the world first, unlike killing the process.
  handle('bedrock:hostStop', () => {
    proc?.stdin?.write('stop\n');
  });
  handle('bedrock:hostCommand', (command) => {
    const line = command.replace(/[\r\n]/g, '').replace(/^\//, '');
    if (proc && line) proc.stdin?.write(`${line}\n`);
  });
  handle('bedrock:hostSyncAllowlist', async () => {
    const dir = serverDir();
    if (!(await bds.installedBdsVersion(dir))) return;
    await bds.writeConfig(dir, settings.get().bedrockHost);
    proc?.stdin?.write('allowlist reload\n');
  });
  handle('bedrock:hostOpenFolder', async () => {
    const dir = serverDir();
    await fsp.mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });

  return {
    running: () => !!proc,
    /** Same contract as the Java server: returns false while the server saves and exits. */
    onAllWindowsClosed(): boolean {
      void content.discardPending();
      if (!proc) return true;
      quitting = true;
      const stopping = proc;
      stopping.stdin?.write('stop\n');
      // A server that ignores "stop" (e.g. still starting) must not keep the app open forever.
      setTimeout(() => stopping.exitCode === null && stopping.kill(), 60_000).unref();
      return false;
    },
  };
}
