import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { IpcInvoke } from '@sleepynes/shared';
import { isTrustedUrl, parseArgs, toUserMessage, IpcValidationError } from '../../src/main/ipc/validate';

describe('IPC sender check', () => {
  it.each([
    ['app://launcher/index.html', false, true],
    ['app://launcher/', false, true],
    ['http://127.0.0.1:5173/', true, true],
    ['http://127.0.0.1:5173/', false, false], // dev server is never trusted in production
    ['app://evil/index.html', false, false],
    ['https://launcher.example.com/', false, false],
    ['file:///C:/app/index.html', false, false],
    ['', false, false],
    ['not a url', false, false],
  ])('%s (dev=%s) -> %s', (url, dev, expected) => {
    expect(isTrustedUrl(url, dev)).toBe(expected);
  });
});

describe('IPC argument validation', () => {
  it('accepts well-formed payloads', () => {
    expect(parseArgs(IpcInvoke['settings:set'], [{ memoryMb: 4096, accent: 'teal' }])).toEqual([{ memoryMb: 4096, accent: 'teal' }]);
    expect(parseArgs(IpcInvoke['profiles:update'], ['abcdef12', { loader: 'fabric', gameVersion: '1.21.1' }])).toEqual(['abcdef12', { loader: 'fabric', gameVersion: '1.21.1' }]);
    expect(parseArgs(IpcInvoke['news:article'], ['26-4-snapshot-6'])).toEqual(['26-4-snapshot-6']);
    expect(parseArgs(IpcInvoke['game:launch'], [])).toEqual([]);
    expect(parseArgs(IpcInvoke['game:launch'], [{ join: 'play.example.com:25565' }])).toEqual([{ join: 'play.example.com:25565' }]);
    expect(parseArgs(IpcInvoke['accounts:addOffline'], ['Steve_01'])).toEqual(['Steve_01']);
  });

  it('never lets the renderer set the Java executable (F1)', () => {
    expect(() => parseArgs(IpcInvoke['settings:set'], [{ javaPath: 'C:\\evil.exe' }])).toThrow(IpcValidationError);
  });

  it.each([
    ['unknown settings key', 'settings:set', [{ shell: 'cmd.exe' }]],
    ['memory out of range', 'settings:set', [{ memoryMb: -1 }]],
    ['memory not a number', 'settings:set', [{ memoryMb: '4096' }]],
    ['traversal in version id', 'profiles:update', ['abcdef12', { gameVersion: '../../evil' }]],
    ['profile list via settings', 'settings:set', [{ profiles: [] }]],
    ['traversal in profile id', 'profiles:select', ['../../evil']],
    ['news path instead of id', 'news:article', ['../javaPatchNotes/x.json']],
    ['prototype pollution key', 'settings:set', [JSON.parse('{"__proto__":{"polluted":true}}')]],
    ['mod slug with path', 'profiles:update', ['abcdef12', { mods: { '../x': true } }]],
    ['bad offline name', 'accounts:addOffline', ['../../x']],
    ['non-hex account id', 'accounts:select', ['not-an-id']],
    ['extra argument', 'accounts:select', ['a'.repeat(32), 'extra']],
    ['address with spaces', 'servers:ping', ['evil host']],
    ['address too long', 'servers:ping', ['a'.repeat(300)]],
    ['unknown launch option', 'game:launch', [{ join: 'a.b', javaArgs: '-Xmx' }]],
    ['oversized server command', 'server:command', ['x'.repeat(300)]],
    ['args to a no-arg channel', 'server:start', ['now']],
  ] as const)('rejects %s', (_label, channel, args) => {
    expect(() => parseArgs(IpcInvoke[channel], [...args])).toThrow(IpcValidationError);
  });

  it('rejects random garbage on every channel', () => {
    const garbage: unknown[] = [null, 42, 'x'.repeat(10_000), { constructor: 1 }, [[[]]], -0, Number.NaN, () => 1, Symbol('s')];
    for (const [channel, schema] of Object.entries(IpcInvoke)) {
      for (const g of garbage) {
        const result = schema.safeParse([g]);
        // Only channels that take a single string/object could ever accept one of these; none accepts these shapes.
        expect(result.success, `${channel} accepted ${String(g).slice(0, 20)}`).toBe(false);
      }
    }
  });
});

describe('error messages returned to the UI', () => {
  it('passes friendly errors through', () => expect(toUserMessage(new Error('Add an account first'))).toBe('Add an account first'));
  it('hides system errors that may contain paths', () => {
    const err = Object.assign(new Error("ENOENT: no such file, open 'C:\\Users\\me\\secret'"), { code: 'ENOENT' });
    expect(toUserMessage(err)).not.toContain('C:\\Users');
  });
  it('hides unexpected error types', () => expect(toUserMessage(new TypeError('x is undefined'))).not.toContain('undefined'));

  const systemError = (code: string, message = `${code}: failed`) => Object.assign(new Error(message), { code });
  const OFFLINE = "No internet connection, or the server can't be reached";
  const TIMEOUT = 'The download timed out. Try again';
  const BLOCKED = 'Windows blocked access to a game file. Close Minecraft and try again';

  it.each([
    ['ENOTFOUND', OFFLINE],
    ['EAI_AGAIN', OFFLINE],
    ['ECONNREFUSED', OFFLINE],
    ['ECONNRESET', OFFLINE],
    ['ENETUNREACH', OFFLINE],
    ['ETIMEDOUT', TIMEOUT],
    ['UND_ERR_CONNECT_TIMEOUT', TIMEOUT],
  ])('explains %s, also as the cause of "fetch failed"', (code, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(toUserMessage(systemError(code))).toBe(message);
    expect(toUserMessage(new TypeError('fetch failed', { cause: systemError(code) }))).toBe(message);
  });

  it.each([
    ['ENOSPC', 'Your disk is full'],
    ['EACCES', BLOCKED],
    ['EPERM', BLOCKED],
    ['EBUSY', BLOCKED],
  ])('explains the file error %s', (code, message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(toUserMessage(systemError(code))).toBe(message);
  });

  it('blames the network, not a file, when a firewall refuses the connection', () => {
    const err = Object.assign(systemError('EACCES', 'connect EACCES 1.2.3.4:443'), { syscall: 'connect' });
    expect(toUserMessage(new TypeError('fetch failed', { cause: err }))).toBe(OFFLINE);
  });

  it('explains real fetch failures: a refused connection and a server that never answers', async () => {
    const server = net.createServer((s) => s.on('error', () => {}).resume());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    expect(toUserMessage(await fetch(url, { signal: AbortSignal.timeout(100) }).catch((e: unknown) => e))).toBe(TIMEOUT);
    await new Promise((r) => server.close(r));
    expect(toUserMessage(await fetch(url).catch((e: unknown) => e))).toBe(OFFLINE);
  });

  describe('details for the Console tab', () => {
    const report = (err: unknown) => {
      const lines: string[] = [];
      toUserMessage(err, (line) => lines.push(line));
      return lines;
    };

    it('include the error, its code and its cause, one line each', () => {
      const lines = report(new TypeError('fetch failed', { cause: systemError('ENOTFOUND', 'getaddrinfo ENOTFOUND api.modrinth.com') }));
      expect(lines[0]).toMatch(/^\[launcher\] TypeError: fetch failed/);
      expect(lines.join('\n')).toMatch(/Caused by: Error: getaddrinfo ENOTFOUND api\.modrinth\.com/);
      expect(lines.filter((l) => l.includes('\n'))).toEqual([]);
    });

    it("leave out the player's Windows user folder, also in its short 8.3 form", () => {
      const file = path.join(os.homedir(), 'AppData', 'Roaming', 'x.jar');
      const text = report(systemError('EBUSY', `EBUSY: locked, rename '${file}' -> 'C:\\Users\\SOMEON~1\\AppData\\y.jar'`)).join('\n');
      expect(text).toContain('x.jar');
      expect(text).not.toContain(os.homedir());
      expect(text).not.toContain('SOMEON~1');
    });

    it('are sent for the cause behind a friendly message, but not for a friendly message alone', () => {
      expect(report(new Error('Add an account first'))).toEqual([]);
      const wrapped = new Error("Forge isn't installed yet", { cause: systemError('ENOTFOUND') });
      expect(report(wrapped).join('\n')).toContain('ENOTFOUND');
      expect(toUserMessage(wrapped)).toBe("Forge isn't installed yet");
    });
  });
});
