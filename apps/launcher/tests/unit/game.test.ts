import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowed, OS_NAME } from '../../src/main/game/rules';
import { offlineUuid, dashed, parseAddress } from '../../src/main/game/identity';
import { mergeVersions, libKey } from '../../src/main/game/versions';
import { collectLibraries, mavenPath } from '../../src/main/game/install';
import { readVarint, varint } from '../../src/main/net/ping';
import type { VersionJson } from '../../src/main/game/types';

describe('Mojang rules', () => {
  it('allows when there are no rules', () => expect(isAllowed(undefined)).toBe(true));
  it('uses the last matching rule', () => {
    const rules = [{ action: 'allow' as const }, { action: 'disallow' as const, os: { name: OS_NAME } }];
    expect(isAllowed(rules)).toBe(false);
  });
  it('matches feature flags', () => {
    const rules = [{ action: 'allow' as const, features: { has_custom_resolution: true } }];
    expect(isAllowed(rules, { has_custom_resolution: true })).toBe(true);
    expect(isAllowed(rules, {})).toBe(false);
  });
});

describe('identity', () => {
  it('matches Java UUID.nameUUIDFromBytes("OfflinePlayer:Notch")', () => {
    expect(dashed(offlineUuid('Notch'))).toBe('b50ad385-829d-3141-a216-7e7d7539ba7f');
  });
  it('parses addresses', () => {
    expect(parseAddress('play.example.com')).toEqual({ host: 'play.example.com', port: 25565, explicitPort: false });
    expect(parseAddress('192.168.1.20:25570')).toEqual({ host: '192.168.1.20', port: 25570, explicitPort: true });
    expect(parseAddress('[::1]:25565')).toEqual({ host: '::1', port: 25565, explicitPort: true });
    expect(parseAddress('')).toBeNull();
    expect(() => parseAddress('host:99999')).toThrow(/out of range/);
    expect(() => parseAddress('a b')).toThrow();
  });
});

describe('version merging', () => {
  const parent = {
    id: '1.21.1',
    jarId: '1.21.1',
    mainClass: 'net.minecraft.client.main.Main',
    libraries: [{ name: 'org.ow2.asm:asm:9.6' }, { name: 'org.lwjgl:lwjgl:3.3.3' }, { name: 'org.lwjgl:lwjgl:3.3.3:natives-windows' }],
    arguments: { game: ['--username'], jvm: ['-cp'] },
    assetIndex: { id: '17', url: 'https://x', sha1: 'a'.repeat(40), size: 1 },
  } satisfies VersionJson;

  it('lets the child replace same-artifact libraries but keeps natives classifiers', () => {
    const merged = mergeVersions(parent, { id: 'fabric-loader-0.16-1.21.1', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient', libraries: [{ name: 'org.ow2.asm:asm:9.7' }], arguments: { jvm: ['-DFabricMcEmu=x'] } });
    expect(merged.libraries.map((l) => l.name)).toEqual(['org.ow2.asm:asm:9.7', 'org.lwjgl:lwjgl:3.3.3', 'org.lwjgl:lwjgl:3.3.3:natives-windows']);
    expect(merged.mainClass).toContain('Knot');
    expect(merged.jarId).toBe('1.21.1');
    expect(merged.arguments?.jvm).toEqual(['-cp', '-DFabricMcEmu=x']);
  });
  it('keys libraries without version', () => expect(libKey({ name: 'a:b:1.0:natives' })).toBe('a:b:natives'));
});

describe('library paths', () => {
  const root = path.resolve('libs-root');
  it('builds maven paths', () => {
    expect(mavenPath('net.fabricmc:fabric-loader:0.16.9')).toBe('net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar');
    expect(mavenPath('a.b:c:1:natives@zip')).toBe('a/b/c/1/c-1-natives.zip');
    expect(() => mavenPath('broken')).toThrow();
  });

  it('refuses Mojang artifact paths that escape the libraries folder', () => {
    const version = { libraries: [{ name: 'x:y:1', downloads: { artifact: { path: '../../evil.jar', url: 'https://x/evil.jar' } } }] } as unknown as VersionJson;
    expect(() => collectLibraries(version, root)).toThrow(/escapes/);
  });

  it('refuses maven coordinates that traverse', () => {
    const version = { libraries: [{ name: '..:..:..', url: 'https://maven.example/' }] } as unknown as VersionJson;
    expect(() => collectLibraries(version, root)).toThrow();
  });
});

describe('server list ping VarInt', () => {
  it.each([0, 1, 127, 128, 255, 25565, 2097151, 2147483647])('round-trips %i', (n) => {
    expect(readVarint(varint(n), 0)).toEqual({ value: n, size: varint(n).length });
  });
  it('asks for more data on a truncated VarInt', () => expect(readVarint(Buffer.from([0x80]), 0)).toBeNull());
  it('rejects a VarInt longer than 5 bytes', () => expect(() => readVarint(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0x01]), 0)).toThrow());
});
