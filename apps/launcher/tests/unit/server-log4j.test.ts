import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../src/main/net/http';

const env = vi.hoisted(() => ({ userData: '', offline: false, downloads: [] as DownloadTask[], spawned: [] as { file: string; args: string[]; cwd?: string }[] }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData } }));
vi.mock('node:child_process', () => ({
  spawn: (file: string, args: string[], options: { cwd?: string }) => {
    env.spawned.push({ file, args, cwd: options.cwd });
    return { stdout: null, stderr: null };
  },
}));
vi.mock('../../src/main/game/java', () => ({ ensureJava: async () => 'java.exe' }));
vi.mock('../../src/main/game/versions', () => ({
  loadVanillaJson: async (id: string) => ({ id, downloads: { server: { url: 'https://example.com/server.jar', sha1: '0'.repeat(40), size: 1 } } }),
}));
vi.mock('../../src/main/net/http', () => ({
  USER_AGENT: 'test',
  downloadFile: async (task: DownloadTask) => {
    if (env.offline && task.url.endsWith('.xml')) throw new TypeError('fetch failed');
    env.downloads.push(task);
    return true;
  },
}));

const { serverLog4jFix } = await import('../../src/main/game/log4j');
const { prepareServer, startServer } = await import('../../src/main/server/host');

const OLD = 'log4j2_17-111.xml';
const MID = 'log4j2_112-116.xml';
const FLAG = '-Dlog4j2.formatMsgNoLookups=true';

describe("Log4Shell: Mojang's server fix per version", () => {
  it.each(['1.7', '1.7.2', '1.7.10', '1.8.9', '1.11.2'])('%s uses the 1.7 – 1.11.2 config', (v) => {
    expect(serverLog4jFix(v)).toEqual({
      jvmArgs: [`-Dlog4j.configurationFile=${OLD}`],
      config: { name: OLD, url: `https://launcher.mojang.com/v1/objects/4bb89a97a66f350bc9f73b3ca8509632682aea2e/${OLD}`, sha1: '4bb89a97a66f350bc9f73b3ca8509632682aea2e', size: 1219 },
    });
  });
  it.each(['1.12', '1.12.2', '1.16.5'])('%s uses the 1.12 – 1.16.5 config', (v) => {
    expect(serverLog4jFix(v)).toEqual({
      jvmArgs: [`-Dlog4j.configurationFile=${MID}`],
      config: { name: MID, url: `https://launcher.mojang.com/v1/objects/02937d122c86ce73319ef9975b58896fc1b491d1/${MID}`, sha1: '02937d122c86ce73319ef9975b58896fc1b491d1', size: 1131 },
    });
  });
  it.each(['1.17', '1.17.1', '1.18', '1.18.1'])('%s uses the no-lookups flag', (v) => {
    expect(serverLog4jFix(v)).toEqual({ jvmArgs: [FLAG] });
  });
  it.each(['1.6.4', '1.18.2', '1.19', '1.21.1', '26.3', '26.4.1'])('%s needs nothing', (v) => {
    expect(serverLog4jFix(v)).toEqual({ jvmArgs: [] });
  });
});

describe('Log4Shell: hosting a server', () => {
  beforeEach(async () => {
    env.userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-server-'));
    env.offline = false;
    env.downloads = [];
    env.spawned = [];
  });
  const prepare = (gameVersion: string) =>
    prepareServer({ gameVersion, port: 25565, motd: '', host: 'HostPlayer', friends: [], eulaAccepted: false, grantHostOp: false, onlineMode: false, onProgress: () => {} });
  const argvFor = async (gameVersion: string) => {
    startServer({ ...(await prepare(gameVersion)), memoryMb: 2048, onLog: () => {} });
    return env.spawned[0]!;
  };

  it('starts a 1.16.5 server with the patched config from its own folder', async () => {
    const { args, cwd } = await argvFor('1.16.5');
    const dir = path.join(env.userData, 'minecraft', 'servers', '1.16.5');
    expect(cwd).toBe(dir);
    expect(env.downloads.map((d) => d.dest)).toContain(path.join(dir, MID));
    expect(args).toEqual(['-Xmx2048M', '-Xms1024M', `-Dlog4j.configurationFile=${MID}`, '-jar', path.join(dir, 'server.jar'), 'nogui']);
  });

  it('starts a 1.17.1 server with the flag before -jar', async () => {
    const { args } = await argvFor('1.17.1');
    expect(args.slice(2, 4)).toEqual([FLAG, '-jar']);
  });

  it('starts patched versions exactly as before', async () => {
    const { args } = await argvFor('1.21.1');
    expect(args.slice(0, 3)).toEqual(['-Xmx2048M', '-Xms1024M', '-jar']);
    expect(env.downloads).toHaveLength(1);
  });

  it('refuses to host a vulnerable version when the config cannot be fetched', async () => {
    env.offline = true;
    await expect(prepare('1.16.5')).rejects.toThrow(/security fix.*internet/i);
  });
});
