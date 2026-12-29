import { describe, expect, it } from 'vitest';
import { applyHostOp } from '../../src/main/server/host';
import { dashed, offlineUuid } from '../../src/main/game/identity';

const hostUuid = dashed(offlineUuid('HostPlayer'));
const friendOp = { uuid: dashed(offlineUuid('Mod_Friend')), name: 'Mod_Friend', level: 2, bypassesPlayerLimit: false };

describe('host operator entry', () => {
  it('does not grant operator by default', () => {
    expect(applyHostOp([], 'HostPlayer', false)).toEqual([]);
  });

  it('grants level 4 only when opted in', () => {
    expect(applyHostOp([], 'HostPlayer', true)).toEqual([{ uuid: hostUuid, name: 'HostPlayer', level: 4, bypassesPlayerLimit: true }]);
  });

  it('removes the auto-granted entry written by older builds but keeps ops added by hand', () => {
    const legacy = [{ uuid: hostUuid, name: 'HostPlayer', level: 4, bypassesPlayerLimit: true }, friendOp];
    expect(applyHostOp(legacy, 'HostPlayer', false)).toEqual([friendOp]);
  });

  it('does not duplicate the host when granting twice', () => {
    const once = applyHostOp([friendOp], 'HostPlayer', true);
    expect(applyHostOp(once, 'HostPlayer', true)).toEqual(once);
    expect(once).toHaveLength(2);
  });

  it('tolerates a corrupted ops.json and invalid host names', () => {
    expect(applyHostOp('garbage', 'HostPlayer', false)).toEqual([]);
    expect(applyHostOp([null, 5, { name: 'x' }, friendOp], null, true)).toEqual([friendOp]);
    expect(applyHostOp([friendOp], 'bad name!', true)).toEqual([friendOp]);
  });
});
