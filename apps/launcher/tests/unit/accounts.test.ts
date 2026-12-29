import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MinecraftLogin } from '../../src/main/auth/microsoft';
import { HttpError } from '../../src/main/net/http';

const env = vi.hoisted(() => ({ userData: '', clientId: '', profile: null as unknown }));
vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}));
vi.mock('../../src/main/config', async (original) => ({
  ...(await original<object>()),
  get MS_CLIENT_ID() {
    return env.clientId;
  },
}));
// Microsoft, Xbox and Minecraft answer every sign-in; only the Minecraft profile (= owning the game) varies.
vi.mock('../../src/main/net/http', async (original) => ({
  ...(await original<object>()),
  fetchJson: async (url: string) => {
    if (url.endsWith('/devicecode')) return { user_code: 'ABCD', device_code: 'd', verification_uri: 'https://microsoft.com/link', expires_in: 60, interval: 0 };
    if (url.includes('/user/authenticate')) return { Token: 'xbl', DisplayClaims: { xui: [{ uhs: 'hash' }] } };
    if (url.includes('/xsts/')) return { Token: 'xsts', DisplayClaims: { xui: [{ xid: '1' }] } };
    if (url.endsWith('/login_with_xbox')) return { access_token: 'mc', expires_in: 86400 };
    if (env.profile instanceof Error) throw env.profile;
    return env.profile;
  },
}));

const owner: MinecraftLogin = { uuid: 'a'.repeat(32), name: 'Owner', accessToken: 'token', expiresAt: Date.now() + 86_400_000, refreshToken: 'refresh', xuid: '1' };
const LOCKED = /sign in with the Microsoft account that owns Minecraft/i;
// A fresh copy of the module is a restarted launcher: it reads the accounts back from disk.
const restart = async () => {
  vi.resetModules();
  return import('../../src/main/auth/accounts');
};

beforeEach(async () => {
  env.userData = await fsp.mkdtemp(path.join(os.tmpdir(), 'sleepynes-accounts-'));
  env.clientId = 'client-id';
});

describe('offline accounts need a signed-in Minecraft owner', () => {
  it('cannot be added before a Microsoft sign-in', async () => {
    const accounts = await restart();
    expect(() => accounts.addOffline('Steve')).toThrow(LOCKED);
    expect(accounts.list().accounts).toEqual([]);
  });

  it('can be added and played after one, also after a restart', async () => {
    (await restart()).addMicrosoft(owner);
    const accounts = await restart();
    accounts.addOffline('Steve');
    expect(await accounts.getLaunchSession()).toMatchObject({ name: 'Steve', userType: 'legacy' });
  });

  it('from an older launcher cannot start the game until the player signs in, and are not lost', async () => {
    env.clientId = '';
    (await restart()).addOffline('Steve');
    env.clientId = 'client-id';
    const accounts = await restart();
    await expect(accounts.getLaunchSession()).rejects.toThrow(LOCKED);
    accounts.addMicrosoft(owner);
    accounts.select(accounts.list().accounts.find((a) => a.name === 'Steve')!.id);
    expect((await accounts.getLaunchSession()).name).toBe('Steve');
  });

  it.each(['remove', 'sign out everywhere'])('stop working when the owner is signed out (%s)', async (how) => {
    const accounts = await restart();
    accounts.addMicrosoft(owner);
    accounts.addOffline('Steve');
    if (how === 'remove') accounts.remove(owner.uuid);
    else accounts.removeAllMicrosoft();
    await expect(accounts.getLaunchSession()).rejects.toThrow(LOCKED);
  });

  it('stay available in a build without Microsoft sign-in, where nobody could unlock them', async () => {
    env.clientId = '';
    const accounts = await restart();
    accounts.addOffline('Steve');
    expect((await accounts.getLaunchSession()).name).toBe('Steve');
  });
});

describe('Microsoft sign-in checks ownership', () => {
  const signIn = async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ access_token: 'ms', refresh_token: 'refresh' })));
    try {
      return await (await import('../../src/main/auth/microsoft')).startDeviceLogin({ onCode: () => {} }).promise;
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it('accepts an account with a Minecraft profile', async () => {
    env.profile = { id: owner.uuid, name: 'Owner' };
    expect(await signIn()).toMatchObject({ uuid: owner.uuid, name: 'Owner', refreshToken: 'refresh' });
  });

  it('refuses an account that does not own the game', async () => {
    env.profile = new HttpError('not found', 404, '');
    await expect(signIn()).rejects.toThrow("doesn't own Minecraft: Java Edition");
  });
});
