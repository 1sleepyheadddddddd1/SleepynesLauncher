import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VersionJson } from '../../src/main/game/types';
import type { DownloadTask } from '../../src/main/net/http';

const env = vi.hoisted(() => ({ userData: '', offlineFor: null as RegExp | null, downloads: [] as DownloadTask[] }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, getVersion: () => '0.0.0-test' } }));
// No network: every download "succeeds" with an empty JSON object, unless its URL is marked as unreachable.
vi.mock('../../src/main/net/http', async (original) => {
  const downloadFile = async (task: DownloadTask) => {
    env.downloads.push(task);
    if (env.offlineFor?.test(task.url)) throw new TypeError('fetch failed');
    await fsp.mkdir(path.dirname(task.dest), { recursive: true });
    await fsp.writeFile(task.dest, '{"objects":{}}');
    return true;
  };
  return { ...(await original<object>()), downloadFile, downloadAll: async (tasks: DownloadTask[]) => void (await Promise.all(tasks.map(downloadFile))) };
});

const { buildArguments } = await import('../../src/main/game/launch');
const { installVersion } = await import('../../src/main/game/install');
const { mergeVersions } = await import('../../src/main/game/versions');
const { createLog4jXmlReader } = await import('../../src/main/game/log4j-xml');

const logging = {
  client: {
    argument: '-Dlog4j.configurationFile=${path}',
    file: { id: 'client-1.12.xml', sha1: 'bd65e7d2e3c237be76cfbef4c2405033d7f91521', size: 888, url: 'https://launcher.mojang.com/v1/objects/bd65e7d2e3c237be76cfbef4c2405033d7f91521/client-1.12.xml' },
    type: 'log4j2-xml',
  },
};
const vanilla = (id: string, extra: Partial<VersionJson> = {}): VersionJson => ({
  id,
  jarId: id,
  mainClass: 'net.minecraft.client.main.Main',
  libraries: [],
  minecraftArguments: '--username ${auth_player_name}',
  assetIndex: { id: 'test', url: 'https://example.com/index.json', sha1: '0'.repeat(40), size: 1 },
  ...extra,
});
const configPath = path.join('C:', 'game data', 'assets', 'log_configs', 'client-1.12.xml');
const argsFor = (version: VersionJson, logConfig?: string) =>
  buildArguments({
    version,
    files: { classpath: ['a.jar'], nativesDir: 'natives', logConfig },
    session: { name: 'Player', uuid: 'u', accessToken: '0', xuid: '0', userType: 'legacy' },
    options: { memoryMb: 1024, width: 854, height: 480, fullscreen: false, jvmPreset: 'default' },
    gameDir: 'game',
    join: null,
  });
const jvmPart = (version: VersionJson, logConfig?: string) => {
  const args = argsFor(version, logConfig);
  return args.slice(0, args.indexOf(version.mainClass));
};

describe('Log4Shell: game launch arguments', () => {
  it("passes Mojang's patched log config to the JVM, before the main class", () => {
    expect(jvmPart(vanilla('1.16.5', { logging }), configPath)).toContain(`-Dlog4j.configurationFile=${configPath}`);
  });

  it('adds nothing for versions that publish no log config', () => {
    expect(argsFor(vanilla('1.6.4')).join(' ')).not.toMatch(/log4j/i);
  });

  it.each(['1.17', '1.17.1', '1.18', '1.18.1'])('turns message lookups off on %s', (id) => {
    expect(jvmPart(vanilla(id, { logging }), configPath)).toContain('-Dlog4j2.formatMsgNoLookups=true');
  });

  it.each(['1.6.4', '1.16.5', '1.18.2', '1.20.1', '26.3'])('does not add the lookup flag on %s', (id) => {
    expect(argsFor(vanilla(id, { logging }), configPath).join(' ')).not.toContain('formatMsgNoLookups');
  });

  it('protects modded profiles built on top of a vanilla version', () => {
    const modded = mergeVersions(vanilla('1.18.1', { logging }), { id: 'fabric-loader-0.16.9-1.18.1', mainClass: 'knot.Main', libraries: [] });
    const jvm = jvmPart(modded, configPath);
    expect(jvm).toContain(`-Dlog4j.configurationFile=${configPath}`);
    expect(jvm).toContain('-Dlog4j2.formatMsgNoLookups=true');
  });
});

describe('Log4Shell: installing the log config', () => {
  beforeEach(async () => {
    env.userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-log4j-'));
    env.offlineFor = null;
    env.downloads = [];
  });
  const withClient = (id: string, extra: Partial<VersionJson> = {}) => vanilla(id, { downloads: { client: { url: 'https://example.com/client.jar', sha1: '0'.repeat(40), size: 1 } }, ...extra });

  it('downloads the config, checksum-verified, next to the assets', async () => {
    const files = await installVersion(withClient('1.16.5', { logging }), () => {});
    const dest = path.join(env.userData, 'minecraft', 'assets', 'log_configs', 'client-1.12.xml');
    expect(files.logConfig).toBe(dest);
    const { url, sha1, size } = logging.client.file;
    expect(env.downloads).toContainEqual({ url, sha1, size, dest });
  });

  it('installs versions without a log config as before', async () => {
    expect((await installVersion(withClient('1.6.4'), () => {})).logConfig).toBeUndefined();
  });

  it('refuses to start a vulnerable version when the config cannot be fetched', async () => {
    env.offlineFor = /client-1\.12\.xml/;
    await expect(installVersion(withClient('1.16.5', { logging }), () => {})).rejects.toThrow(/security fix.*internet/i);
  });

  it('still starts an already patched version offline, just without the config', async () => {
    env.offlineFor = /client-1\.12\.xml/;
    expect((await installVersion(withClient('1.20.1', { logging }), () => {})).logConfig).toBeUndefined();
  });

  it('never writes outside the log config folder', async () => {
    const evil = { client: { ...logging.client, file: { ...logging.client.file, id: '../../../evil.xml' } } };
    const files = await installVersion(withClient('1.16.5', { logging: evil }), () => {});
    expect(files.logConfig).toBe(path.join(env.userData, 'minecraft', 'assets', 'log_configs', 'evil.xml'));
  });
});

describe('Log4j XML console output', () => {
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime();
  const event = (message: string, extra = '', attrs = 'level="INFO" thread="Render thread"') =>
    `<log4j:Event logger="net.minecraft.Foo" timestamp="${at}" ${attrs}>\n  <log4j:Message><![CDATA[${message}]]></log4j:Message>\n${extra}</log4j:Event>`;
  const read = (text: string) => {
    const out: string[] = [];
    const reader = createLog4jXmlReader((line) => out.push(line));
    for (const line of text.split('\n')) reader.line(line);
    reader.end();
    return out;
  };

  it('turns an event spread over several lines into one plain line', () => {
    expect(read(event('Sound engine started'))).toEqual(['[03:04:05] [Render thread/INFO]: Sound engine started']);
  });

  it('reads an event written on a single line', () => {
    expect(read(event('hi').replaceAll('\n', ''))).toEqual(['[03:04:05] [Render thread/INFO]: hi']);
  });

  it('passes ordinary lines through, in order', () => {
    expect(read(`Picked up JAVA_TOOL_OPTIONS\n${event('one')}\n#@!@# Game crashed!\n  indented`)).toEqual([
      'Picked up JAVA_TOOL_OPTIONS',
      '[03:04:05] [Render thread/INFO]: one',
      '#@!@# Game crashed!',
      '  indented',
    ]);
  });

  it('drops the blank line log4j puts between events, but no other blank lines', () => {
    expect(read(`${event('one')}\n\n${event('two')}\nplain\n\nplain`)).toEqual(['[03:04:05] [Render thread/INFO]: one', '[03:04:05] [Render thread/INFO]: two', 'plain', '', 'plain']);
  });

  it('keeps multi-line messages and stack traces as plain lines', () => {
    const throwable = '  <log4j:Throwable><![CDATA[java.lang.Error: x\n\tat a.B.c(B.java:1)\n]]></log4j:Throwable>\n';
    expect(read(event('first\nsecond', throwable, 'level="ERROR" thread="main"'))).toEqual(['[03:04:05] [main/ERROR]: first', 'second', 'java.lang.Error: x', '\tat a.B.c(B.java:1)']);
  });

  it('decodes escaped thread names and an embedded CDATA end', () => {
    expect(read(event('a]]>]]&gt;<![CDATA[b', '', 'level="INFO" thread="Worker &lt;1&gt; &amp; co"'))).toEqual(['[03:04:05] [Worker <1> & co/INFO]: a]]>b']);
  });

  it('is not fooled by chat that contains log4j tags', () => {
    const chat = '[CHAT] </log4j:Message></log4j:Event><log4j:Event logger="x">';
    expect(read(`${event(chat)}\n${event('next')}`)).toEqual([`[03:04:05] [Render thread/INFO]: ${chat}`, '[03:04:05] [Render thread/INFO]: next']);
  });

  it('prints an unfinished event as it is when the game dies', () => {
    const cut = `<log4j:Event logger="x" timestamp="${at}" level="INFO" thread="main">\n  <log4j:Message><![CDATA[half`;
    expect(read(cut)).toEqual(cut.split('\n'));
  });

  it('does not hold back output forever when an event never ends', () => {
    const out: string[] = [];
    const reader = createLog4jXmlReader((line) => out.push(line));
    reader.line('<log4j:Event logger="x" timestamp="1" level="INFO" thread="main">');
    for (let i = 0; i < 20_000; i++) reader.line('x'.repeat(100));
    expect(out.length).toBeGreaterThan(0);
  });
});
