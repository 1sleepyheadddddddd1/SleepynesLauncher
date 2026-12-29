import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { neoforgePrefix, parseMc, pickForge, pickNeoforge } from '../../src/main/game/modloaders';
import { validateGameDir } from '../../src/main/security/game-dir';
import { applyHostOp } from '../../src/main/server/host';
import { dashed, offlineUuid } from '../../src/main/game/identity';

describe('Minecraft version parsing', () => {
  it('parses release ids and rejects snapshots', () => {
    expect(parseMc('1.21.1')).toEqual([1, 21, 1]);
    expect(parseMc('1.21')).toEqual([1, 21, 0]);
    expect(parseMc('26.3')).toEqual([26, 3, 0]);
    expect(parseMc('24w14a')).toBeNull();
    expect(parseMc('1.21.1-pre1')).toBeNull();
  });
});

describe('NeoForge version matching', () => {
  it('maps Minecraft versions to NeoForge prefixes', () => {
    expect(neoforgePrefix('1.21.1')).toBe('21.1.');
    expect(neoforgePrefix('1.21')).toBe('21.0.');
    expect(neoforgePrefix('1.20.4')).toBe('20.4.');
    expect(neoforgePrefix('26.3')).toBe('26.3.0.');
    expect(neoforgePrefix('26.1.2')).toBe('26.1.2.');
    expect(neoforgePrefix('1.20.1')).toBeNull(); // still Forge back then
    expect(neoforgePrefix('1.8.9')).toBeNull();
  });

  const versions = ['21.1.1', '21.1.9', '21.1.10', '21.1.265', '21.10.2-beta', '21.1.266-beta', '20.4.237', '26.3.0.98', '26.3.0.99', '26.3.1.1'];
  it('picks the newest stable build numerically, not lexically', () => {
    expect(pickNeoforge(versions, '1.21.1')).toBe('21.1.265');
    expect(pickNeoforge(versions, '26.3')).toBe('26.3.0.99');
    expect(pickNeoforge(versions, '1.20.4')).toBe('20.4.237');
  });
  it('falls back to a beta only when no stable build exists', () => {
    expect(pickNeoforge(['21.2.0-beta', '21.2.1-beta'], '1.21.2')).toBe('21.2.1-beta');
    expect(pickNeoforge(versions, '1.19.2')).toBeNull();
  });
  it('ignores versions with unexpected characters', () => {
    expect(pickNeoforge(['21.1.5', '21.1.9/../../x'], '1.21.1')).toBe('21.1.5');
  });
});

describe('Forge version matching', () => {
  const promos = { '1.21.1-recommended': '52.1.20', '1.21.1-latest': '52.1.30', '1.21.4-latest': '54.0.1', '1.16.5-recommended': '36.2.39', '1.21.5-latest': '../evil' };
  it('prefers recommended, then latest', () => {
    expect(pickForge(promos, '1.21.1')).toBe('52.1.20');
    expect(pickForge(promos, '1.21.4')).toBe('54.0.1');
  });
  it('only supports installer-era versions and safe build strings', () => {
    expect(pickForge(promos, '1.16.5')).toBeNull();
    expect(pickForge(promos, '1.21.5')).toBeNull();
    expect(pickForge(promos, '1.21.9')).toBeNull();
  });
});

describe('custom game folder validation', () => {
  const launcherRoot = path.join(os.tmpdir(), 'sleepynes-root-test');

  it('accepts a normal writable folder and leaves no trace', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-gamedir-'));
    expect(await validateGameDir(dir, launcherRoot)).toBe(path.resolve(dir));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['relative path', 'games\\mc'],
    ['drive root', path.parse(os.tmpdir()).root],
    ['Windows folder', process.env.SystemRoot ?? 'C:\\Windows'],
    ['inside Program Files', path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Something')],
    ["the launcher's shared libraries", path.join(launcherRoot, 'libraries')],
    ['inside the launcher runtime folder', path.join(launcherRoot, 'runtime', 'java')],
    ['a folder that does not exist', path.join(os.tmpdir(), 'sleepynes-missing-folder-xyz')],
  ])('rejects %s', async (_label, dir) => {
    await expect(validateGameDir(dir, launcherRoot)).rejects.toThrow();
  });
});

describe('host operator across offline/online mode', () => {
  const offline = dashed(offlineUuid('HostPlayer'));
  const real = '069a79f4-44e9-4726-a5be-fca90e38aaf5';
  it('uses the given UUID (online mode) and replaces the offline entry for the same name', () => {
    const ops = applyHostOp([{ uuid: offline, name: 'HostPlayer', level: 4, bypassesPlayerLimit: true }], 'HostPlayer', true, real);
    expect(ops).toEqual([{ uuid: real, name: 'HostPlayer', level: 4, bypassesPlayerLimit: true }]);
  });
  it('removes the host by name when switching modes with operator off', () => {
    expect(applyHostOp([{ uuid: real, name: 'hostplayer', level: 4, bypassesPlayerLimit: true }], 'HostPlayer', false)).toEqual([]);
  });
});
