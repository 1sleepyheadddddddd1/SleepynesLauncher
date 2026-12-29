import dgram from 'node:dgram';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import yazl from 'yazl';
import { BedrockHostSettings, DEFAULT_SETTINGS, Gamertag, parseStoredSettings } from '@sleepynes/shared';
import { decodePong, encodePing, pingBedrock, RAKNET_MAGIC } from '../../src/main/bedrock/ping';
import { joinUri } from '../../src/main/bedrock/game';
import { compareVersions, confirmImport, duplicateAction, exportWorld, IMPORT_LIMITS, listContent, packFromManifest, parseLenientJson, reviewImport, setBedrockDirs, translate } from '../../src/main/bedrock/content';
import { mergeAllowlist, parseBdsLink, writeConfig } from '../../src/main/bedrock/server';
import { readZipEntry } from '../../src/main/security/safe-extract';

let work: string;
beforeAll(async () => {
  work = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-bedrock-'));
});
afterAll(async () => {
  await fsp.rm(work, { recursive: true, force: true });
});

function pong(time: bigint, text: string, magic = RAKNET_MAGIC): Buffer {
  const body = Buffer.from(text, 'utf8');
  const buf = Buffer.alloc(35 + body.length);
  buf[0] = 0x1c;
  buf.writeBigInt64BE(time, 1);
  buf.writeBigInt64BE(42n, 9);
  magic.copy(buf, 17);
  buf.writeUInt16BE(body.length, 33);
  body.copy(buf, 35);
  return buf;
}
const MOTD = 'MCPE;§aMy §lServer;800;1.26.61;3;10;123456;Overworld;Survival;1;19132;19133;';

describe('RakNet ping', () => {
  it('encodes an unconnected ping exactly', () => {
    const buf = encodePing(0x0102030405060708n, -1n);
    expect(buf.length).toBe(33);
    expect(buf[0]).toBe(0x01);
    expect(buf.readBigInt64BE(1)).toBe(0x0102030405060708n);
    expect(buf.subarray(9, 25).equals(RAKNET_MAGIC)).toBe(true);
    expect(buf.readBigInt64BE(25)).toBe(-1n);
  });

  it('decodes a pong and strips colour codes', () => {
    expect(decodePong(pong(7n, MOTD))).toMatchObject({ time: 7n, motd: 'My Server', protocol: 800, version: '1.26.61', online: 3, max: 10, subMotd: 'Overworld', gamemode: 'Survival' });
  });

  it('ignores packets that are not pongs', () => {
    expect(decodePong(pong(7n, MOTD, Buffer.alloc(16)))).toBeNull(); // wrong magic
    expect(decodePong(pong(7n, 'JAVA;x;1;2;3;4'))).toBeNull(); // wrong edition
    expect(decodePong(pong(7n, MOTD).subarray(0, 40))).toBeNull(); // truncated string
    expect(decodePong(Buffer.from([0x1c, 1, 2]))).toBeNull();
  });

  it('pings a real UDP server and only accepts the echoed timestamp', async () => {
    const server = dgram.createSocket('udp4');
    server.on('message', (msg, rinfo) => {
      const time = msg.readBigInt64BE(1);
      server.send(pong(time + 1n, MOTD), rinfo.port, rinfo.address); // stale/forged answer: ignored
      server.send(pong(time, MOTD), rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => server.bind(0, '127.0.0.1', r));
    try {
      const result = await pingBedrock(`127.0.0.1:${server.address().port}`, 2000);
      expect(result.motd).toBe('My Server');
      expect(result.latency).toBeGreaterThanOrEqual(0);
    } finally {
      server.close();
    }
  });

  it('times out when nothing answers', async () => {
    const silent = dgram.createSocket('udp4');
    await new Promise<void>((r) => silent.bind(0, '127.0.0.1', r));
    try {
      await expect(pingBedrock(`127.0.0.1:${silent.address().port}`, 600)).rejects.toThrow(/No answer/);
    } finally {
      silent.close();
    }
  });
});

describe('join links', () => {
  it('builds the game URI with the default Bedrock port and encodes the host', () => {
    expect(joinUri('play.example.com')).toBe('minecraft://connect/?serverUrl=play.example.com&serverPort=19132');
    expect(joinUri('[::1]:19140')).toBe('minecraft://connect/?serverUrl=%3A%3A1&serverPort=19140');
    expect(() => joinUri('evil host&x=1')).toThrow();
  });
});

describe('pack manifests', () => {
  it('parses Bedrock JSON with comments and trailing commas, leaving strings alone', () => {
    const text = '﻿{\n // comment\n "url": "https://a//b", /* block */ "list": [1, 2,],\n}';
    expect(parseLenientJson(text)).toEqual({ url: 'https://a//b', list: [1, 2] });
  });

  it('classifies packs by module type and flags scripts', () => {
    const header = { name: '§6Cool §rPack', description: 'd', uuid: 'AAAAAAAA-1111-2222-3333-444444444444', version: [1, 2, 3] };
    expect(packFromManifest({ header, modules: [{ type: 'resources' }] })).toMatchObject({ kind: 'resource', name: 'Cool Pack', version: '1.2.3', uuid: 'aaaaaaaa-1111-2222-3333-444444444444', scripts: false });
    expect(packFromManifest({ header, modules: [{ type: 'data' }, { type: 'script' }] })).toMatchObject({ kind: 'behavior', scripts: true });
    expect(packFromManifest({ header: { ...header, uuid: '../../x', version: '2.0.0' }, modules: [{ type: 'skin_pack' }] })).toMatchObject({ kind: 'skin', uuid: null, version: '2.0.0' });
    expect(packFromManifest({ header, modules: [{ type: 'unknown' }] })).toBeNull();
    expect(packFromManifest({ modules: [] })).toBeNull();
  });

  it('translates pack.name keys from the pack language file', () => {
    const lang = '## comment\npack.name=Vein Miner\npack.description=Mines veins  ## translator note\n';
    expect(translate('pack.name', lang)).toBe('Vein Miner');
    expect(translate('pack.description', lang)).toBe('Mines veins');
    expect(translate('pack.missing', lang)).toBe('pack.missing');
    expect(translate('Plain Name', lang)).toBe('Plain Name');
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.9', '1')).toBe(-1);
    expect(duplicateAction('1.0.0', '1.0.1')).toBe('replace');
    expect(duplicateAction('1.0.0', '1.0.0')).toBe('skip');
  });
});

// ── Import / export against a fake com.mojang tree ────────────────────────────

async function zipOf(entries: Record<string, string | Buffer>, name: string, rename?: [string, string]): Promise<string> {
  const zip = new yazl.ZipFile();
  for (const [entry, data] of Object.entries(entries)) zip.addBuffer(Buffer.isBuffer(data) ? data : Buffer.from(data), entry);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream) chunks.push(c as Buffer);
  const buf = Buffer.concat(chunks);
  if (rename) {
    const [from, to] = rename.map((s) => Buffer.from(s)) as [Buffer, Buffer];
    for (let i = buf.indexOf(from); i !== -1; i = buf.indexOf(from, i + 1)) to.copy(buf, i);
  }
  const file = path.join(work, name);
  await fsp.writeFile(file, buf);
  return file;
}
const manifest = (name: string, uuid: string, version: number[], type = 'resources') => JSON.stringify({ format_version: 2, header: { name, description: '', uuid, version }, modules: [{ type, uuid: '00000000-0000-0000-0000-000000000000', version }] });
const RP = '11111111-1111-1111-1111-111111111111';
const BP = '22222222-2222-2222-2222-222222222222';

let data: string;
const mojang = (user: string) => path.join(data, 'Users', user, 'games', 'com.mojang');

beforeEach(async () => {
  data = await fsp.mkdtemp(path.join(work, 'data-'));
  const staging = path.join(work, `staging-${path.basename(data)}`);
  setBedrockDirs(() => data, () => staging);
  await fsp.mkdir(path.join(mojang('7591898'), 'minecraftWorlds', 'abc'), { recursive: true });
  await fsp.writeFile(path.join(mojang('7591898'), 'minecraftWorlds', 'abc', 'level.dat'), 'level');
  await fsp.writeFile(path.join(mojang('7591898'), 'minecraftWorlds', 'abc', 'levelname.txt'), 'Home Base');
  await fsp.mkdir(path.join(mojang('7591898'), 'minecraftWorlds', 'abc', 'db'), { recursive: true });
  await fsp.writeFile(path.join(mojang('7591898'), 'minecraftWorlds', 'abc', 'db', 'CURRENT'), 'MANIFEST-1');
  await fsp.writeFile(path.join(mojang('7591898'), 'minecraftWorlds', 'abc', 'db', 'LOCK'), '');
  await fsp.mkdir(path.join(mojang('Shared'), 'resource_packs', 'Old RP'), { recursive: true });
  await fsp.writeFile(path.join(mojang('Shared'), 'resource_packs', 'Old RP', 'manifest.json'), manifest('Old RP', RP, [1, 0, 0]));
});

describe('Bedrock content', () => {
  it('lists worlds per profile and installed packs', async () => {
    const content = await listContent();
    expect(content.worlds).toMatchObject([{ name: 'Home Base', owner: 'Your worlds', icon: null }]);
    expect(content.resourcePacks).toMatchObject([{ name: 'Old RP', version: '1.0.0', kind: 'resource' }]);
    expect(content.behaviorPacks).toEqual([]);
  });

  it('imports an .mcaddon with a nested .mcpack, replacing an older pack and keeping a backup', async () => {
    const nested = await zipOf({ 'manifest.json': manifest('New RP', RP, [1, 1, 0]), 'textures/a.png': 'png' }, 'inner.mcpack');
    const addon = await zipOf({ 'RP.mcpack': await fsp.readFile(nested), 'BP/manifest.json': manifest('Scripted BP', BP, [1, 0, 0], 'script'), 'BP/scripts/main.js': '' }, 'pack.mcaddon');

    const review = await reviewImport(addon, false);
    expect(review.blockers).toEqual([]);
    expect(review.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'behavior', name: 'Scripted BP', scripts: true, existing: null }),
        expect.objectContaining({ kind: 'resource', name: 'New RP', existing: { version: '1.0.0', action: 'replace' } }),
      ]),
    );
    expect(review.warnings.join(' ')).toMatch(/scripts/);

    expect(await confirmImport(review.id, 0)).toEqual({ imported: 2, skipped: 0 });
    const content = await listContent();
    expect(content.resourcePacks.map((p) => p.version)).toEqual(['1.1.0']);
    expect(content.behaviorPacks.map((p) => p.name)).toEqual(['Scripted BP']);
    // The replaced pack was moved aside, not deleted.
    const backups = await fsp.readdir(path.join(work, `staging-${path.basename(data)}`, 'replaced'));
    expect(backups).toHaveLength(1);
    // A review can be confirmed once.
    await expect(confirmImport(review.id, 0)).rejects.toThrow(/expired/);
  });

  it('skips a pack that is already installed at the same version', async () => {
    const same = await zipOf({ 'manifest.json': manifest('Old RP', RP, [1, 0, 0]) }, 'same.mcpack');
    const review = await reviewImport(same, true);
    expect(review.items[0]!.existing).toEqual({ version: '1.0.0', action: 'skip' });
    expect(review.warnings.join(' ')).toMatch(/Minecraft is open/);
    expect(await confirmImport(review.id, 0)).toEqual({ imported: 0, skipped: 1 });
  });

  it('imports a .mcworld without treating its embedded packs as separate items', async () => {
    const world = await zipOf({ 'level.dat': 'x', 'levelname.txt': 'Gift World', 'behavior_packs/bp/manifest.json': manifest('Embedded', BP, [1, 0, 0], 'data') }, 'gift.mcworld');
    const review = await reviewImport(world, false);
    expect(review.items).toEqual([expect.objectContaining({ kind: 'world', name: 'Gift World' })]);
    await confirmImport(review.id, 0);
    expect((await listContent()).worlds.map((w) => w.name).sort()).toEqual(['Gift World', 'Home Base']);
  });

  it('blocks path traversal, wrong extensions and archives with no Bedrock content', async () => {
    const slip = await zipOf({ 'manifest.json': manifest('x', RP, [1]), 'aaaaaaaa.txt': 'pwned' }, 'slip.mcpack', ['aaaaaaaa.txt', '../../a.txt']);
    expect((await reviewImport(slip, false)).blockers[0]).toMatch(/couldn't be read safely/);
    await expect(fsp.stat(path.join(work, 'a.txt'))).rejects.toThrow();

    const plain = await zipOf({ 'readme.txt': 'hi' }, 'plain.mcpack');
    expect((await reviewImport(plain, false)).blockers[0]).toMatch(/No worlds or packs/);
    const exe = await zipOf({ 'manifest.json': '{}' }, 'thing.exe');
    expect((await reviewImport(exe, false)).blockers[0]).toMatch(/Only \.mcpack/);
    await expect(confirmImport((await reviewImport(exe, false)).id, 0)).rejects.toThrow();
  });

  it('shares one size budget across nested archives, so nested bombs cannot multiply it', async () => {
    const saved = { ...IMPORT_LIMITS };
    IMPORT_LIMITS.bytes = 100_000;
    try {
      // Each inner pack (~40 KB unpacked, a few hundred bytes zipped) fits on its own; three of them don't.
      const inner = (n: number) => zipOf({ 'manifest.json': manifest(`P${n}`, `3333333${n}-3333-3333-3333-333333333333`, [1, 0, 0]), 'pad.bin': Buffer.alloc(40_000) }, `inner${n}.mcpack`);
      const packs = await Promise.all([1, 2, 3].map(async (n) => [`p${n}.mcpack`, await fsp.readFile(await inner(n))] as const));
      const addon = await zipOf(Object.fromEntries(packs), 'bomb.mcaddon');
      expect((await fsp.stat(addon)).size).toBeLessThan(10_000);

      const review = await reviewImport(addon, false);
      expect(review.blockers[0]).toMatch(/couldn't be read safely/);
      expect(review.items).toEqual([]);
      // The staged files are removed when the import is blocked.
      await expect(fsp.stat(path.join(work, `staging-${path.basename(data)}`, review.id))).rejects.toThrow();

      // Two of them fit in the same budget.
      const small = await zipOf(Object.fromEntries(packs.slice(0, 2)), 'ok.mcaddon');
      expect((await reviewImport(small, false)).items).toHaveLength(2);
    } finally {
      Object.assign(IMPORT_LIMITS, saved);
    }
  });

  it('exports a world as an .mcworld without the LevelDB lock file', async () => {
    const [world] = (await listContent()).worlds;
    const out = path.join(work, 'export.mcworld');
    await exportWorld(world!.id, out);
    expect((await readZipEntry(out, 'levelname.txt'))?.toString()).toBe('Home Base');
    expect((await readZipEntry(out, 'db/CURRENT'))?.toString()).toBe('MANIFEST-1');
    expect(await readZipEntry(out, 'db/LOCK')).toBeNull();
    await expect(exportWorld('0123456789abcdef', out)).rejects.toThrow(/no longer listed/);
  });
});

describe('Bedrock Dedicated Server', () => {
  it('accepts only minecraft.net Windows server zips', () => {
    expect(parseBdsLink('https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip')).toEqual({ url: 'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip', version: '1.26.61.1' });
    for (const bad of [
      'http://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip',
      'https://evil.example/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip',
      'https://www.minecraft.net.evil.example/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip',
      'https://www.minecraft.net/bedrockdedicatedserver/bin-linux/bedrock-server-1.26.61.1.zip',
      'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.exe',
      'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-1.26.61.1.zip?x=1',
    ]) {
      expect(() => parseBdsLink(bad)).toThrow();
    }
  });

  it('rebuilds the allowlist, keeping xuids BDS recorded and dropping removed players', () => {
    const current = [{ name: 'Alex', xuid: '2535400000000001', ignoresPlayerLimit: false }, { name: 'Gone', ignoresPlayerLimit: false }, 'junk'];
    expect(mergeAllowlist(current, ['alex', 'Steve Two', 'Steve Two'])).toEqual([
      { name: 'alex', ignoresPlayerLimit: false, xuid: '2535400000000001' },
      { name: 'Steve Two', ignoresPlayerLimit: false },
    ]);
  });

  it('writes server.properties with online mode and the allowlist always on', async () => {
    const dir = await fsp.mkdtemp(path.join(work, 'bds-'));
    await fsp.writeFile(path.join(dir, 'server.properties'), 'level-name=Bedrock level\nonline-mode=false\n');
    const cfg = BedrockHostSettings.parse({ ...DEFAULT_SETTINGS.bedrockHost, port: 19200, allowlist: ['Alex'] });
    await writeConfig(dir, cfg);
    const props = await fsp.readFile(path.join(dir, 'server.properties'), 'utf8');
    expect(props).toContain('level-name=Bedrock level');
    expect(props).toContain('online-mode=true');
    expect(props).toContain('allow-list=true');
    expect(props).toContain('server-port=19200');
    expect(props).toContain('server-portv6=19201');
    expect(JSON.parse(await fsp.readFile(path.join(dir, 'allowlist.json'), 'utf8'))).toEqual([{ name: 'Alex', ignoresPlayerLimit: false }]);
  });

  it('refuses server names that could break the ping string or the properties file', () => {
    expect(BedrockHostSettings.shape.serverName.safeParse('A;B').success).toBe(false);
    expect(BedrockHostSettings.shape.serverName.safeParse('A\nmotd=x').success).toBe(false);
  });
});

describe('Bedrock settings', () => {
  it('migrates older settings files to the Java edition with Bedrock defaults', () => {
    const s = parseStoredSettings({ schemaVersion: 3, accent: 'teal' });
    expect(s.edition).toBe('java');
    expect(s.accent).toBe('teal');
    expect(s.bedrockHost).toEqual(DEFAULT_SETTINGS.bedrockHost);
    expect(parseStoredSettings({ edition: 'bedrock', bedrockHost: { port: 19150 } }).bedrockHost.port).toBe(19150);
    expect(parseStoredSettings({ edition: 'console' }).edition).toBe('java');
  });

  it('validates gamertags', () => {
    for (const ok of ['Alex', 'Steve Two', 'Player#1234']) expect(Gamertag.safeParse(ok).success).toBe(true);
    expect(Gamertag.parse('  Alex ')).toBe('Alex');
    for (const bad of ['', '1abc', 'two  spaces', 'semi;colon', 'a"quote', 'x'.repeat(21)]) expect(Gamertag.safeParse(bad).success).toBe(false);
  });
});
