import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { app } from 'electron';
import { parseStoredSettings, Settings, type InstallProfile, type NewProfile, type ProfilePatch, type SettingsPatch } from '@sleepynes/shared';
import { writeFileAtomic } from '../util/fs';

const file = () => path.join(app.getPath('userData'), 'settings.json');
let cache: Settings | undefined;
const listeners: ((s: Settings) => void)[] = [];

export function get(): Settings {
  if (!cache) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(fs.readFileSync(file(), 'utf8'));
    } catch {
      raw = null; // missing or corrupt file: defaults
    }
    cache = parseStoredSettings(raw);
  }
  return cache;
}

/** Side effects (window zoom, login item, renderer refresh) subscribe here. */
export function onChange(listener: (s: Settings) => void) {
  listeners.push(listener);
}

function persist(next: Settings): Settings {
  cache = Settings.parse(next); // re-validate the merged result, not just the patch
  writeFileAtomic(file(), JSON.stringify(cache, null, 2));
  for (const l of listeners) l(cache);
  return cache;
}

/** Applies an already-validated renderer patch. */
export function update(patch: SettingsPatch): Settings {
  return persist({ ...get(), ...patch });
}

/** Main-process-only setter for the Java path (set from a native file dialog after validation). */
export function setJavaPath(javaPath: string): Settings {
  return persist({ ...get(), javaPath });
}

// ── Installation profiles ─────────────────────────────────────────────────────

export function selectedProfile(s: Settings = get()): InstallProfile {
  return s.profiles.find((p) => p.id === s.selectedProfile) ?? s.profiles[0]!;
}

function requireProfile(id: string): InstallProfile {
  const profile = get().profiles.find((p) => p.id === id);
  if (!profile) throw new Error('That profile no longer exists');
  return profile;
}

const newId = () => crypto.randomBytes(8).toString('hex');

export function createProfile(input: NewProfile): Settings {
  const s = get();
  if (s.profiles.length >= 50) throw new Error('You can have at most 50 profiles');
  const id = newId();
  const profile: InstallProfile = { id, ...input, mods: {}, memoryMb: null, jvmPreset: 'default', folder: id, gameDir: null, createdAt: Date.now(), lastPlayed: null };
  return persist({ ...s, profiles: [...s.profiles, profile], selectedProfile: profile.id });
}

export function updateProfile(id: string, patch: ProfilePatch): Settings {
  const current = requireProfile(id);
  const s = get();
  return persist({ ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...current, ...patch } : p)) });
}

export function duplicateProfile(id: string): Settings {
  const source = requireProfile(id);
  const s = get();
  if (s.profiles.length >= 50) throw new Error('You can have at most 50 profiles');
  const name = `${source.name} copy`.slice(0, 32);
  // Settings and mod choices are copied; the copy gets its own fresh game folder (worlds aren't duplicated).
  const copyId = newId();
  const copy: InstallProfile = { ...source, id: copyId, name, folder: copyId, gameDir: null, createdAt: Date.now(), lastPlayed: null };
  return persist({ ...s, profiles: [...s.profiles, copy], selectedProfile: copy.id });
}

export function deleteProfile(id: string): Settings {
  requireProfile(id);
  const s = get();
  if (s.profiles.length === 1) throw new Error('You need at least one profile');
  const profiles = s.profiles.filter((p) => p.id !== id);
  return persist({ ...s, profiles, selectedProfile: s.selectedProfile === id ? profiles[0]!.id : s.selectedProfile });
}

export function selectProfile(id: string): Settings {
  requireProfile(id);
  return persist({ ...get(), selectedProfile: id });
}

/** Main-process-only: sets (validated) or clears a profile's custom game folder. */
export function setProfileGameDir(id: string, gameDir: string | null): Settings {
  requireProfile(id);
  const s = get();
  return persist({ ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, gameDir } : p)) });
}

export function touchProfile(id: string): Settings {
  const s = get();
  return persist({ ...s, profiles: s.profiles.map((p) => (p.id === id ? { ...p, lastPlayed: Date.now() } : p)) });
}
