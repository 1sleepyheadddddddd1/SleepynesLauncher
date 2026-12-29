import path from 'node:path';
import os from 'node:os';
import { describe, expect, it } from 'vitest';
import { safeFileName, safeJoin, UnsafePathError } from '../../src/main/security/safe-path';

const root = path.join(os.tmpdir(), 'sleepynes-root');

describe('safeJoin', () => {
  it('joins ordinary relative segments inside the root', () => {
    expect(safeJoin(root, 'libraries', 'org/lwjgl/lwjgl.jar')).toBe(path.join(root, 'libraries', 'org', 'lwjgl', 'lwjgl.jar'));
  });

  it.each([
    ['parent escape', ['..', 'evil.txt']],
    ['nested escape', ['a/../../evil.txt']],
    ['backslash escape', ['a\\..\\..\\evil.txt']],
    ['absolute posix', ['/etc/passwd']],
    ['absolute windows', ['C:\\Windows\\system32\\evil.dll']],
    ['drive-relative', ['C:evil.txt']],
    ['UNC path', ['\\\\server\\share\\x']],
    ['NUL byte', ['ok\0.jar']],
  ])('rejects %s', (_label, segments) => {
    expect(() => safeJoin(root, ...segments)).toThrow(UnsafePathError);
  });

  it('allows names that merely start with two dots', () => {
    expect(safeJoin(root, '..cache')).toBe(path.join(root, '..cache'));
  });
});

describe('safeFileName', () => {
  it('keeps a normal jar name', () => {
    expect(safeFileName('sodium-fabric-0.6.0.jar')).toBe('sodium-fabric-0.6.0.jar');
  });
  it('strips directories from remote names', () => {
    expect(safeFileName('../../mods/x.jar')).toBe('x.jar');
    expect(safeFileName('a\\b\\x.jar')).toBe('x.jar');
  });
  it.each(['..', '.', '', 'con.jar', 'NUL', 'bad|name.jar', 'trailing.', 'x'.repeat(256)])('rejects %j', (name) => {
    expect(() => safeFileName(name)).toThrow(UnsafePathError);
  });
});
