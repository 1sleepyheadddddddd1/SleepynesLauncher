import { useState } from 'react';
import type { InstallProfile, Loader, ModpackReview } from '@sleepynes/shared';
import type { AppContext } from '../App';
import { api, cleanError } from '../api';
import Avatar from '../components/Avatar';
import { AddAccountModal } from '../components/AccountMenu';
import { ModpackModal } from '../components/mods/ImportModals';
import Icon from '../components/Icon';
import Switch, { SettingRow } from '../components/Switch';
import { formatDate } from '../components/NewsModal';
import LoaderPicker, { isLoaderAvailable, loaderAvailability, useLoaderAvailability } from '../components/LoaderPicker';
import { LOADER_LABEL } from '../loaders';

const dashed = (hex: string) => hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

export default function ProfilesPage({ ctx }: { ctx: AppContext }) {
  const { settings, profile, accounts, setAccounts, info, applySettings, launch } = ctx;
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [modpack, setModpack] = useState<ModpackReview | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const current = accounts.accounts.find((a) => a.id === accounts.selected);

  return (
    <>
      <h1>Profiles</h1>

      <section className="player-card">
        <Avatar account={current} size={64} />
        {current ? (
          <div className="player-info">
            <div className="player-name">
              <b className="cut">{current.name}</b>
              <span className="tag">{current.type === 'msa' ? 'Microsoft' : 'Offline'}</span>
            </div>
            <div className="uuid-row">
              <code className="mono" title="Minecraft UUID">
                {dashed(current.id)}
              </code>
              <button className="link" onClick={() => navigator.clipboard.writeText(dashed(current.id))}>
                Copy UUID
              </button>
            </div>
            <p className="muted">
              {current.type === 'msa'
                ? 'Signed in with Microsoft. Works on online servers like Hypixel and on Realms.'
                : 'Offline account. Works in singleplayer and on offline-mode servers (like the ones you host here), not on online servers.'}
            </p>
          </div>
        ) : (
          <div className="player-info">
            <div className="player-name">
              <b>No account yet</b>
            </div>
            <p className="muted">Add a Microsoft or offline account to play.</p>
          </div>
        )}
        <button className="btn" onClick={() => setAdding(true)}>
          Add account
        </button>
      </section>

      <div className="profiles-head">
        <h2>Installation profiles</h2>
        <button
          className="btn"
          disabled={settings.profiles.length >= 50 || launch.state !== 'idle'}
          onClick={() =>
            api.pickModpack().then(
              (r) => r && setModpack(r),
              (e) => ctx.onError(cleanError(e)),
            )
          }
        >
          Import modpack (.mrpack)…
        </button>
        <button className="btn primary" onClick={() => setCreating(true)} disabled={settings.profiles.length >= 50}>
          New profile
        </button>
      </div>

      {creating && <NewProfileForm ctx={ctx} onDone={() => setCreating(false)} />}

      <div className="profiles-grid">
        <div className="profile-list">
          {settings.profiles.map((p) => (
            <div key={p.id} className={`profile-card item-row ${p.id === profile.id ? 'selected' : ''}`}>
              <button
                className="profile-pick"
                title={p.name}
                aria-current={p.id === profile.id ? 'true' : undefined}
                onClick={() => void applySettings(() => api.selectProfile(p.id))}
                disabled={launch.state !== 'idle'}
              >
                <span className="slot small">
                  <span>{LOADER_LABEL[p.loader].slice(0, p.loader === 'neoforge' ? 2 : 1)}</span>
                </span>
                <span>
                  <b className="cut">{p.name}</b>
                  <span className="muted cut">
                    {p.gameVersion ?? 'No version'}, {LOADER_LABEL[p.loader]}
                  </span>
                  <span className="muted cut">{p.lastPlayed ? `Played ${formatDate(new Date(p.lastPlayed).toISOString())}` : 'Never played'}</span>
                </span>
              </button>
              <button className="icon-btn" title="Duplicate profile" onClick={() => void applySettings(() => api.duplicateProfile(p.id))}>
                <Icon name="copy" />
              </button>
              {confirmDelete === p.id ? (
                <button className="btn danger small-btn" onClick={() => void applySettings(() => api.deleteProfile(p.id)).then(() => setConfirmDelete(null))}>
                  Delete?
                </button>
              ) : (
                <button className="icon-btn danger" title="Delete profile" disabled={settings.profiles.length === 1} onClick={() => setConfirmDelete(p.id)}>
                  <Icon name="close" />
                </button>
              )}
            </div>
          ))}
          <p className="muted">Deleting a profile never deletes worlds or mods on disk; they stay in its game folder. Duplicates copy settings and mod choices into a fresh folder.</p>
        </div>

        <ProfileEditor key={profile.id} ctx={ctx} profile={profile} />
      </div>

      {adding && <AddAccountModal accounts={accounts} setAccounts={setAccounts} msConfigured={info.msConfigured} onClose={() => setAdding(false)} />}
      {modpack && (
        <ModpackModal
          review={modpack}
          onClose={() => setModpack(null)}
          onDone={(s) => {
            setModpack(null);
            void applySettings(() => Promise.resolve(s));
          }}
        />
      )}
    </>
  );
}

function NewProfileForm({ ctx, onDone }: { ctx: AppContext; onDone: () => void }) {
  const { versions, applySettings } = ctx;
  const [name, setName] = useState('');
  const [gameVersion, setGameVersion] = useState(versions?.latest ?? '');
  const [loader, setLoader] = useState<Loader>('fabric');
  const availability = useLoaderAvailability(gameVersion || null);
  const effectiveLoader = isLoaderAvailable(availability, loader) ? loader : 'vanilla';

  return (
    <form
      className="new-profile"
      onSubmit={(e) => {
        e.preventDefault();
        void applySettings(() => api.createProfile({ name: name.trim(), gameVersion: gameVersion || null, loader: effectiveLoader })).then(onDone);
      }}
    >
      <label className="field grow">
        <span>Name</span>
        <input className="field-input" autoFocus maxLength={32} placeholder="e.g. PvP 1.21" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>Version</span>
        <select className="field-input" value={gameVersion} onChange={(e) => setGameVersion(e.target.value)}>
          {versions?.versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.id}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span>Loader</span>
        <LoaderPicker gameVersion={gameVersion || null} value={effectiveLoader} onChange={setLoader} />
      </div>
      <div className="row">
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!name.trim() || !gameVersion}>
          Create
        </button>
      </div>
    </form>
  );
}

function ProfileEditor({ ctx, profile }: { ctx: AppContext; profile: InstallProfile }) {
  const { settings, versions, mods, info, updateProfile, applySettings, goTo } = ctx;
  const [name, setName] = useState(profile.name);
  const maxMemory = Math.max(2048, Math.floor((info.totalMemoryMb * 0.75) / 512) * 512);
  const enabled = mods.filter((m) => m.locked || (profile.mods[m.slug] ?? m.enabled)).length;
  const saveName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== profile.name) void updateProfile({ name: trimmed });
    else setName(profile.name);
  };

  return (
    <section className="profile-editor" aria-label="Profile settings">
      <h3>Profile settings</h3>
      <label className="field">
        <span>Name</span>
        <input
          className="field-input"
          value={name}
          maxLength={32}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </label>
      <label className="field">
        <span>Minecraft version</span>
        <select
          className="field-input"
          value={profile.gameVersion ?? ''}
          onChange={async (e) => {
            const id = e.target.value;
            const keep = profile.loader === 'vanilla' || isLoaderAvailable(await loaderAvailability(id).catch(() => null), profile.loader);
            void updateProfile({ gameVersion: id, loader: keep ? profile.loader : 'vanilla' });
          }}
        >
          {versions?.versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.id}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <span>Loader</span>
        <LoaderPicker gameVersion={profile.gameVersion} value={profile.loader} onChange={(loader) => void updateProfile({ loader })} />
      </div>
      {(profile.loader === 'forge' || profile.loader === 'neoforge') && (
        <p className="muted">{LOADER_LABEL[profile.loader]} is installed with its official installer the first time you launch (about a minute). The performance pack is Fabric-only.</p>
      )}

      <div className="setting-block">
        <div className="setting-text">
          <span>Game folder</span>
          <small className="muted">Worlds, resource packs, options and this profile's mods live here.</small>
        </div>
        <div className="path-box" title={profile.gameDir ?? undefined}>
          {profile.gameDir ?? `Managed by the launcher (instances\\${profile.folder})`}
        </div>
        <div className="row wrap">
          <button className="btn" onClick={() => void applySettings(() => api.pickGameDir(profile.id))}>
            Choose folder…
          </button>
          {profile.gameDir && (
            <button className="btn" onClick={() => void applySettings(() => api.resetGameDir(profile.id))}>
              Use managed folder
            </button>
          )}
          <button className="btn" onClick={() => void api.openGameFolder()}>
            Open
          </button>
        </div>
      </div>

      <SettingRow title="JVM tuning" hint="Performance uses a well-known G1 garbage-collector preset that can reduce stutter on big modpacks. Results vary by PC.">
        <select className="field-input" aria-label="JVM tuning" value={profile.jvmPreset} onChange={(e) => void updateProfile({ jvmPreset: e.target.value as InstallProfile['jvmPreset'] })}>
          <option value="default">Default</option>
          <option value="performance">Performance (G1)</option>
        </select>
      </SettingRow>
      <SettingRow title="Custom memory for this profile" hint={`Off uses the global setting (${(settings.memoryMb / 1024).toFixed(1)} GB)`}>
        <Switch label="Custom memory for this profile" checked={profile.memoryMb != null} onChange={(on) => void updateProfile({ memoryMb: on ? settings.memoryMb : null })} />
      </SettingRow>
      {profile.memoryMb != null && (
        <div className="setting-block">
          <div className="setting-slider">
            <input
              aria-label="Profile memory"
              type="range"
              min={1024}
              max={maxMemory}
              step={512}
              value={Math.min(profile.memoryMb, maxMemory)}
              onChange={(e) => void updateProfile({ memoryMb: Number(e.target.value) })}
            />
            <strong>{(profile.memoryMb / 1024).toFixed(1)} GB</strong>
          </div>
        </div>
      )}
      <SettingRow title="Mods" hint={profile.loader === 'fabric' ? `${enabled} of ${mods.length} pack mods enabled` : 'Vanilla profiles run without mods'}>
        <button className="btn" disabled={profile.loader !== 'fabric'} onClick={() => goTo('mods')}>
          Edit mods
        </button>
      </SettingRow>
      <p className="muted">
        Created {profile.createdAt ? formatDate(new Date(profile.createdAt).toISOString()) : 'with the first launcher start'}
        {profile.lastPlayed ? `, last played ${formatDate(new Date(profile.lastPlayed).toISOString())}` : ''}
      </p>
    </section>
  );
}
