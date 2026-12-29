import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@sleepynes/shared';

// The real IPC handlers behind a stand-in for Electron: `call` is what the launcher's page does.
const env = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  sent: [] as [string, unknown][],
  quits: 0,
  /** What the hosted Java server runs instead of a real one; null = the Java that prepareServer names. */
  serverScript: null as string | null,
}));
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, getVersion: () => '0.0.0-test', isPackaged: false, quit: () => env.quits++ },
  ipcMain: { handle: (channel: string, fn: never) => env.handlers.set(channel, fn), on: () => {} },
  dialog: {},
  shell: {},
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock('../../src/main/server/host', async (original) => {
  const real = await original<typeof import('../../src/main/server/host')>();
  return {
    ...real,
    prepareServer: async () => ({ dir: env.userData, jarPath: 'server.jar', java: path.join(env.userData, 'missing', 'javaw.exe'), jvmArgs: [] }),
    startServer: (options: Parameters<typeof real.startServer>[0]) => (env.serverScript ? spawn(process.execPath, ['-e', env.serverScript]) : real.startServer(options)),
  };
});
vi.mock('../../src/main/bedrock/server', async (original) => ({
  ...(await original<typeof import('../../src/main/bedrock/server')>()),
  // Leaves the folder without a bedrock_server.exe, as antivirus can.
  ensureBds: async (dir: string) => {
    await fsp.mkdir(dir, { recursive: true });
    return '1.0.0';
  },
}));

const { registerIpc } = await import('../../src/main/ipc/handlers');
const settings = await import('../../src/main/settings/store');

let ipc: ReturnType<typeof registerIpc>;
const call = (channel: string, ...args: unknown[]) => env.handlers.get(channel)!({ senderFrame: { url: 'app://launcher/index.html' } }, ...args);
const events = (channel: string) => env.sent.filter(([c]) => c === channel).map(([, payload]) => payload);
const lastState = (channel: string) => events(channel).at(-1);
// A server that runs until it is told to stop, like the real one.
const RUNS_UNTIL_STOPPED = "process.stdin.on('data', (d) => /stop/.test(d) && process.exit(0))";

beforeAll(async () => {
  env.userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-ipc-'));
  const window = { webContents: { send: (channel: string, payload: unknown) => env.sent.push([channel, payload]) } };
  ipc = registerIpc({ getWindow: () => window as never, dev: false });
  settings.update({ server: { ...DEFAULT_SETTINGS.server, eulaAccepted: true }, bedrockHost: { ...DEFAULT_SETTINGS.bedrockHost, eulaAccepted: true } } as never);
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  env.sent = [];
  env.quits = 0;
  env.serverScript = null;
  settings.updateProfile(settings.selectedProfile().id, { gameVersion: '1.20.1' });
});

describe('errors', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));

  it('explain the problem and put the details in the Console tab', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND piston-meta.mojang.com'), { code: 'ENOTFOUND' }) });
    });
    await expect(call('versions:list')).rejects.toThrow("No internet connection, or the server can't be reached");
    expect(events('game:log').join('\n')).toContain('getaddrinfo ENOTFOUND piston-meta.mojang.com');
  });

  it('of a server that is simply offline stay out of the Console tab', async () => {
    await expect(call('servers:ping', '127.0.0.1:1')).rejects.toThrow();
    expect(events('game:log')).toEqual([]);
  });
});

describe('friends list of a hosted server', () => {
  // Also when a check failed, so no server outlives its test.
  afterEach(async () => {
    await call('server:stop');
    await vi.waitFor(() => expect(lastState('server:state')).toBe('stopped'));
  });

  it("goes to the running server's version, not the selected profile's", async () => {
    env.serverScript = RUNS_UNTIL_STOPPED;
    const whitelist = (version: string) => path.join(env.userData, 'minecraft', 'servers', version, 'whitelist.json');
    await call('server:start');
    settings.updateProfile(settings.selectedProfile().id, { gameVersion: '1.21.1' });

    await call('server:syncWhitelist');
    expect([fs.existsSync(whitelist('1.20.1')), fs.existsSync(whitelist('1.21.1'))]).toEqual([true, false]);

    await call('server:stop');
    await vi.waitFor(() => expect(lastState('server:state')).toBe('stopped'));
    // With no server running, the list belongs to the version that would be hosted next.
    await call('server:syncWhitelist');
    expect(fs.existsSync(whitelist('1.21.1'))).toBe(true);
  });
});

describe.each([
  { name: 'Java', start: 'server:start', stop: 'server:stop', state: 'server:state', log: 'server:log' },
  { name: 'Bedrock', start: 'bedrock:hostStart', stop: 'bedrock:hostStop', state: 'bedrock:hostState', log: 'bedrock:hostLog' },
])('a hosted $name server whose program cannot start', ({ start, stop, state, log }) => {
  it('goes back to "stopped", says why, and can be stopped and started again', async () => {
    await call(start);
    await vi.waitFor(() => expect(lastState(state)).toBe('stopped'));
    expect(events(log).join('\n')).toMatch(/failed to start: .*ENOENT/);
    await call(stop);
    await call(start); // refused with "already running" when the dead server is still remembered
    await vi.waitFor(() => expect(lastState(state)).toBe('stopped'));
  });

  it("doesn't keep the closed launcher running", async () => {
    await call(start);
    const mayQuit = ipc.onAllWindowsClosed();
    // Either it may quit at once, or it quits by itself when the server turns out to be dead.
    if (!mayQuit) await vi.waitFor(() => expect(env.quits).toBe(1));
  });
});
