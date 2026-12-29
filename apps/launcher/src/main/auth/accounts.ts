import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { MS_CLIENT_ID } from '../config';
import { refreshLogin, type MinecraftLogin } from './microsoft';
import { offlineUuid } from '../game/identity';
import type { LaunchSession } from '../game/launch';
import { writeFileAtomic } from '../util/fs';

interface OfflineAccount {
  id: string;
  name: string;
  type: 'offline';
}
interface MicrosoftAccount {
  id: string;
  name: string;
  type: 'msa';
  refreshToken: string;
  mcToken: string;
  mcTokenExpires: number;
  xuid: string;
}
type Account = OfflineAccount | MicrosoftAccount;
interface Store {
  selected: string | null;
  accounts: Account[];
}

export interface PublicAccount {
  id: string;
  name: string;
  type: 'offline' | 'msa';
}

const ENCRYPTED_FILE = () => path.join(app.getPath('userData'), 'accounts.dat');
// Used only when the OS can't encrypt: holds offline accounts, which contain no secrets.
const PLAIN_FILE = () => path.join(app.getPath('userData'), 'accounts-offline.json');

let cache: Store | undefined;

// safeStorage uses DPAPI on Windows: the key belongs to the Windows user account and is never stored
// beside the data, so copying accounts.dat to another machine/user yields nothing usable.
const canEncrypt = () => safeStorage.isEncryptionAvailable();

function sanitize(raw: unknown): Store {
  const store: Store = { selected: null, accounts: [] };
  if (!raw || typeof raw !== 'object') return store;
  const r = raw as { selected?: unknown; accounts?: unknown };
  for (const a of Array.isArray(r.accounts) ? r.accounts : []) {
    if (!a || typeof a !== 'object' || typeof a.id !== 'string' || !/^[0-9a-f]{32}$/.test(a.id) || typeof a.name !== 'string') continue;
    if (a.type === 'offline') store.accounts.push({ id: a.id, name: a.name, type: 'offline' });
    else if (a.type === 'msa' && typeof a.refreshToken === 'string') {
      store.accounts.push({ id: a.id, name: a.name, type: 'msa', refreshToken: a.refreshToken, mcToken: String(a.mcToken ?? ''), mcTokenExpires: Number(a.mcTokenExpires) || 0, xuid: String(a.xuid ?? '0') });
    }
  }
  store.selected = store.accounts.some((a) => a.id === r.selected) ? (r.selected as string) : (store.accounts[0]?.id ?? null);
  return store;
}

function load(): Store {
  if (cache) return cache;
  let raw: unknown = null;
  try {
    if (canEncrypt() && fs.existsSync(ENCRYPTED_FILE())) {
      const bytes = fs.readFileSync(ENCRYPTED_FILE());
      try {
        raw = JSON.parse(safeStorage.decryptString(bytes));
      } catch {
        // Pre-hardening builds wrote plaintext when encryption was unavailable. Accept it once,
        // keep only what sanitize() allows, and re-save encrypted below.
        raw = JSON.parse(bytes.toString('utf8'));
      }
    } else if (fs.existsSync(PLAIN_FILE())) {
      raw = JSON.parse(fs.readFileSync(PLAIN_FILE(), 'utf8'));
    }
  } catch {
    raw = null;
  }
  cache = sanitize(raw);
  if (raw) save();
  return cache;
}

function save() {
  const store = cache!;
  if (canEncrypt()) {
    writeFileAtomic(ENCRYPTED_FILE(), safeStorage.encryptString(JSON.stringify(store)));
    fs.rmSync(PLAIN_FILE(), { force: true });
  } else {
    // Never write tokens in the clear: persist offline accounts only.
    const offlineOnly: Store = { selected: store.selected, accounts: store.accounts.filter((a) => a.type === 'offline') };
    writeFileAtomic(PLAIN_FILE(), JSON.stringify(offlineOnly));
  }
}

export function list(): { selected: string | null; accounts: PublicAccount[] } {
  const { selected, accounts } = load();
  // Tokens never cross into the renderer.
  return { selected, accounts: accounts.map(({ id, name, type }) => ({ id, name, type })) };
}

export function has(id: string): boolean {
  return load().accounts.some((a) => a.id === id);
}

function upsert(account: Account) {
  const data = load();
  data.accounts = data.accounts.filter((a) => a.id !== account.id).concat(account);
  data.selected = account.id;
  save();
  return list();
}

/**
 * Offline play is for people who own the game: it needs a Microsoft account on this PC, and one is only ever
 * stored after Minecraft confirmed it owns Java Edition. A build without a client ID can't sign anyone in, so
 * the rule would lock every player out there; it applies as soon as MS_CLIENT_ID is set.
 */
function requireOwner() {
  if (MS_CLIENT_ID && microsoftCount() === 0) throw new Error('Sign in with the Microsoft account that owns Minecraft first. Offline accounts work while it stays signed in');
}

export function addOffline(name: string) {
  requireOwner();
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) throw new Error('Names must be 3-16 characters: letters, numbers, underscore');
  return upsert({ id: offlineUuid(name), name, type: 'offline' });
}

export function addMicrosoft(login: MinecraftLogin) {
  if (!canEncrypt()) throw new Error('Windows could not provide secure storage for your login, so Microsoft accounts are unavailable on this PC');
  return upsert({ id: login.uuid, name: login.name, type: 'msa', refreshToken: login.refreshToken, mcToken: login.accessToken, mcTokenExpires: login.expiresAt, xuid: login.xuid });
}

export function select(id: string) {
  const data = load();
  if (!data.accounts.some((a) => a.id === id)) throw new Error('Unknown account');
  data.selected = id;
  save();
  return list();
}

// Disconnecting deletes the stored refresh/access tokens from disk immediately (the file is rewritten).
export function remove(id: string) {
  const data = load();
  data.accounts = data.accounts.filter((a) => a.id !== id);
  if (data.selected === id) data.selected = data.accounts[0]?.id ?? null;
  save();
  return list();
}

/** Removes every Microsoft account (and its stored tokens) in one step; offline accounts stay. */
export function removeAllMicrosoft() {
  const data = load();
  data.accounts = data.accounts.filter((a) => a.type !== 'msa');
  if (!data.accounts.some((a) => a.id === data.selected)) data.selected = data.accounts[0]?.id ?? null;
  save();
  return list();
}

export function microsoftCount(): number {
  return load().accounts.filter((a) => a.type === 'msa').length;
}

export const encryptionAvailable = canEncrypt;

export function selectedName(): string | null {
  const data = load();
  return data.accounts.find((a) => a.id === data.selected)?.name ?? null;
}

// Returns the identity handed to the game, refreshing the Minecraft token if it's about to expire.
export async function getLaunchSession(): Promise<LaunchSession> {
  const data = load();
  const account = data.accounts.find((a) => a.id === data.selected);
  if (!account) throw new Error('Add an account first');
  if (account.type === 'offline') {
    requireOwner();
    return { name: account.name, uuid: account.id, accessToken: '0', xuid: '0', userType: 'legacy' };
  }

  if (!account.mcToken || Date.now() > account.mcTokenExpires - 5 * 60_000) {
    const fresh = await refreshLogin(account.refreshToken);
    Object.assign(account, { name: fresh.name, refreshToken: fresh.refreshToken, mcToken: fresh.accessToken, mcTokenExpires: fresh.expiresAt, xuid: fresh.xuid });
    save();
  }
  return { name: account.name, uuid: account.id, accessToken: account.mcToken, xuid: account.xuid, userType: 'msa' };
}
