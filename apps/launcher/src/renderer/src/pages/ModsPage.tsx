import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MOD_SORTS, type FavoriteMod, type JarImportReview, type ModHistoryEntry, type ModKey, type ModPlan, type ModSearchHit, type ModsState, type ModUpdate, type PackModInfo } from '@sleepynes/shared';
import type { AppContext } from '../App';
import { api, cleanError } from '../api';
import Switch from '../components/Switch';
import { LOADER_LABEL } from '../loaders';
import { PanelTabs } from '../components/FrameSlots';
import Icon from '../components/Icon';
import Notice from '../components/Notice';
import Picture from '../components/Picture';
import Tabs from '../components/Tabs';
import ModPlanModal, { formatBytes, formatCount } from '../components/mods/ModPlanModal';
import ProjectModal from '../components/mods/ProjectModal';
import { JarImportModal } from '../components/mods/ImportModals';

type View = 'browse' | 'installed' | 'updates' | 'pack' | 'history';
const SORT_LABEL: Record<(typeof MOD_SORTS)[number], string> = { relevance: 'Relevance', downloads: 'Downloads', follows: 'Follows', newest: 'Newest', updated: 'Recently updated' };

const categoryName = (c: string) => c.charAt(0).toUpperCase() + c.slice(1).replace(/-/g, ' ');

export default function ModsPage({ ctx }: { ctx: AppContext }) {
  const { profile, launch, onError } = ctx;
  const [view, setView] = useState<View>('browse');
  const [state, setState] = useState<ModsState | null>(null);
  const [updates, setUpdates] = useState<ModUpdate[] | null>(null);
  const [plan, setPlan] = useState<{ title: string; load: () => Promise<ModPlan> } | null>(null);
  const [details, setDetails] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.modsState().then(setState, (e) => onError(cleanError(e)));
  }, [onError]);
  useEffect(refresh, [refresh, profile.id, profile.loader, profile.gameVersion, profile.gameDir]);

  const checkUpdates = useCallback(() => {
    setUpdates(null);
    api.checkModUpdates().then(setUpdates, () => setUpdates([]));
  }, []);
  useEffect(() => {
    if (state && !state.unavailable) checkUpdates();
  }, [state?.installed.length, profile.id, checkUpdates]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = launch.state !== 'idle';
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      onError(cleanError(e));
    }
    refresh();
  };
  const [jarReview, setJarReview] = useState<JarImportReview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const startInstall = (projectId: string, title: string, versionId?: string) => {
    setDetails(null);
    setPlan({ title: `Install ${title}`, load: () => api.planMod(versionId ? { projectId, versionId } : { projectId }) });
  };
  const installedIds = new Set(state?.installed.map((m) => m.projectId));
  const packIds = new Set(profile.loader === 'fabric' ? ctx.mods.filter((m) => m.id && (m.locked || (profile.mods[m.slug] ?? m.enabled))).map((m) => m.id!) : []);

  const tabs: { id: View; label: string }[] = [
    { id: 'browse', label: 'Browse' },
    { id: 'installed', label: `Installed${state ? ` (${state.installed.length + state.manual.length})` : ''}` },
    { id: 'updates', label: `Updates${updates?.length ? ` (${updates.length})` : ''}` },
    ...(profile.loader === 'fabric' ? [{ id: 'pack' as const, label: 'Pack' }] : []),
    { id: 'history', label: 'History' },
  ];

  return (
    <div>
      <h1 className="visually-hidden">Mods</h1>
      <PanelTabs>
        <Tabs label="Mods" tabs={tabs} value={view} onChange={setView} />
      </PanelTabs>

      {state?.unavailable ? (
        <div className="empty">
          <h2>Mods aren't available for this profile</h2>
          <p>{state.unavailable}</p>
          <button className="btn primary" onClick={() => ctx.goTo('profiles')}>
            Open Profiles
          </button>
        </div>
      ) : (
        <>
          {busy && <Notice kind="warn">Close Minecraft before installing, removing or updating mods.</Notice>}
          {view !== 'browse' && (
            <p className="muted list-note">
              For the {profile.name} profile, {LOADER_LABEL[profile.loader]} {profile.gameVersion ?? ''}
            </p>
          )}
          {view === 'browse' && <Browse ctx={ctx} installedIds={installedIds} packIds={packIds} onOpen={setDetails} onInstall={startInstall} busy={busy} />}
          {view === 'installed' && state && (
            <>
              <div className="list-bar">
                <button className="btn" disabled={busy} onClick={() => api.pickJar().then((r) => r && setJarReview(r), (e) => onError(cleanError(e)))}>
                  Import jar…
                </button>
                <button className="btn" onClick={() => api.exportModList().then((name) => name && setNotice(`Saved ${name}`), (e) => onError(cleanError(e)))}>
                  Export mod list
                </button>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    api.pickModList().then(
                      (p) => p && setPlan({ title: 'Install from mod list', load: () => Promise.resolve(p) }),
                      (e) => onError(cleanError(e)),
                    )
                  }
                >
                  Import mod list…
                </button>
                <button className="btn" onClick={() => void api.openModsFolder()}>
                  Open mods folder
                </button>
              </div>
              {notice && (
                <Notice kind="ok" role="status" onClose={() => setNotice(null)}>
                  {notice}
                </Notice>
              )}
              <Installed state={state} busy={busy} run={run} />
            </>
          )}
          {view === 'updates' && (
            <Updates
              updates={updates}
              icons={new Map(state?.installed.map((m) => [m.projectId, m.icon]))}
              busy={busy}
              onCheck={checkUpdates}
              onUpdate={(ids, title) => setPlan({ title, load: () => api.planModUpdates(ids) })}
            />
          )}
          {view === 'pack' && <Pack ctx={ctx} />}
          {view === 'history' && <History busy={busy} profileId={profile.id} onUndone={refresh} onError={onError} />}
          <p className="muted source-note">
            Mods come from Modrinth's official API. CurseForge requires an API key that must stay on a server, so it arrives with the SleepynesLauncher backend.
          </p>
        </>
      )}

      {details && state && !state.unavailable && (
        <ProjectModal
          id={details}
          installed={installedIds.has(details)}
          inPack={packIds.has(details)}
          favorite={ctx.settings.favoriteMods.some((f) => f.id === details)}
          loaderName={LOADER_LABEL[profile.loader]}
          gameVersion={profile.gameVersion ?? ''}
          onToggleFavorite={(p) => toggleFavorite(ctx, p)}
          onInstall={(title, versionId) => startInstall(details, title, versionId)}
          onClose={() => setDetails(null)}
        />
      )}
      {jarReview && (
        <JarImportModal
          review={jarReview}
          profileName={profile.name}
          onClose={() => setJarReview(null)}
          onDone={() => {
            setJarReview(null);
            refresh();
            checkUpdates();
          }}
        />
      )}
      {plan && (
        <ModPlanModal
          title={plan.title}
          load={plan.load}
          profileName={profile.name}
          onClose={() => setPlan(null)}
          onDone={() => {
            setPlan(null);
            refresh();
            checkUpdates();
          }}
        />
      )}
    </div>
  );
}

function toggleFavorite(ctx: AppContext, p: { id: string; title: string; icon: string | null }) {
  const favs = ctx.settings.favoriteMods;
  const next: FavoriteMod[] = favs.some((f) => f.id === p.id) ? favs.filter((f) => f.id !== p.id) : [...favs, { id: p.id, title: p.title.slice(0, 128), icon: p.icon }].slice(-200);
  void ctx.updateSettings({ favoriteMods: next });
}

function Browse({ ctx, installedIds, packIds, onOpen, onInstall, busy }: { ctx: AppContext; installedIds: Set<string>; packIds: Set<string>; onOpen: (id: string) => void; onInstall: (id: string, title: string) => void; busy: boolean }) {
  const { profile, settings } = ctx;
  // A search requested elsewhere (e.g. "Find <missing dependency>" in a diagnosis) prefills the box once.
  const [query, setQuery] = useState(ctx.pendingModSearch ?? '');
  const [debounced, setDebounced] = useState(ctx.pendingModSearch ?? '');
  const { pendingModSearch, consumeModSearch } = ctx;
  useEffect(() => {
    if (pendingModSearch) consumeModSearch();
  }, [pendingModSearch, consumeModSearch]);
  const [sort, setSort] = useState<(typeof MOD_SORTS)[number]>('relevance');
  const [category, setCategory] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [hits, setHits] = useState<ModSearchHit[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  useEffect(() => {
    void api.modCategories().then(setCategories, () => setCategories([]));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const search = useCallback(
    async (offset: number) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.searchMods({ query: debounced, categories: category ? [category] : [], sort, offset });
        setTotal(res.total);
        setHits((prev) => (offset === 0 ? res.hits : [...prev, ...res.hits]));
      } catch (e) {
        setError(cleanError(e));
      } finally {
        setLoading(false);
      }
    },
    [debounced, category, sort],
  );
  useEffect(() => {
    if (!favoritesOnly) void search(0);
  }, [search, favoritesOnly, profile.id, profile.loader, profile.gameVersion]);

  const favIds = useMemo(() => new Set(settings.favoriteMods.map((f) => f.id)), [settings.favoriteMods]);

  return (
    <>
      <div className="list-bar">
        <input
          className="field-input"
          type="search"
          aria-label="Search mods"
          placeholder={`Search ${LOADER_LABEL[profile.loader]} mods for ${profile.gameVersion}`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={favoritesOnly}
        />
        <select className="field-input" aria-label="Category" value={category ?? ''} onChange={(e) => setCategory(e.target.value || null)} disabled={favoritesOnly}>
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {categoryName(c)}
            </option>
          ))}
        </select>
        <select className="field-input" aria-label="Sort mods" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} disabled={favoritesOnly}>
          {MOD_SORTS.map((s) => (
            <option key={s} value={s}>
              {SORT_LABEL[s]}
            </option>
          ))}
        </select>
        <button className={`btn ${favoritesOnly ? 'primary' : ''}`} aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly((v) => !v)}>
          {settings.favoriteMods.length ? `Favorites (${settings.favoriteMods.length})` : 'Favorites'}
        </button>
      </div>
      {error && !favoritesOnly && (
        <Notice kind="error">
          Search failed: {error}
          <div className="failure-actions">
            <button className="btn small-btn" onClick={() => void search(0)}>
              Retry
            </button>
          </div>
        </Notice>
      )}

      {favoritesOnly ? (
        <div>
          {settings.favoriteMods.length === 0 && <p className="empty">No favorites yet. Open a mod and choose Favorite to keep it here.</p>}
          {settings.favoriteMods.map((f) => (
            <ModCard key={f.id} name={f.title} icon={f.icon} onOpen={() => onOpen(f.id)}>
              <div className="item-main">
                <div className="mod-name">
                  <b>{f.title}</b>
                </div>
                <div className="muted">Open to check compatibility with {profile.gameVersion}</div>
              </div>
              <button className="icon-btn" title="Remove from favorites" aria-label={`Remove ${f.title} from favorites`} onClick={(e) => (e.stopPropagation(), toggleFavorite(ctx, f))}>
                <Icon name="star" />
              </button>
            </ModCard>
          ))}
        </div>
      ) : (
        <>
          <p className="muted list-note" role="status">
            {loading && hits.length === 0
              ? 'Searching…'
              : error
                ? ''
                : `${total.toLocaleString()} mod${total === 1 ? '' : 's'} with a ${LOADER_LABEL[profile.loader]} build for ${profile.gameVersion}, for the ${profile.name} profile`}
          </p>
          {!loading && !error && hits.length === 0 && <p className="empty">No mods found. Try another word or category.</p>}
          <div>
            {hits.map((h) => {
              const state = installedIds.has(h.id) ? 'Installed' : packIds.has(h.id) ? 'In your pack' : null;
              return (
                <ModCard key={h.id} name={h.title} icon={h.icon} onOpen={() => onOpen(h.id)}>
                  <div className="item-main">
                    <div className="mod-name">
                      <b>{h.title}</b> <span className="muted">by {h.author}</span>
                      {favIds.has(h.id) && (
                        <span className="fav-mark" title="Favorite">
                          <Icon name="star" size={14} />
                        </span>
                      )}
                    </div>
                    <div title={h.description}>{h.description}</div>
                    <div className="muted">{[...h.categories.slice(0, 2).map(categoryName), `${formatCount(h.downloads)} downloads`].join(', ')}</div>
                  </div>
                  {state ? (
                    <span className="item-state">{state}</span>
                  ) : (
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={(e) => {
                        e.stopPropagation();
                        onInstall(h.id, h.title);
                      }}
                    >
                      Install
                    </button>
                  )}
                </ModCard>
              );
            })}
          </div>
          {hits.length < total && hits.length > 0 && (
            <button className="btn wide load-more" disabled={loading} onClick={() => void search(hits.length)}>
              {loading ? 'Loading…' : 'Load more'}
            </button>
          )}
        </>
      )}
    </>
  );
}

/** A mod in the browser. The whole row opens its details; the button at its end does its own thing. */
function ModCard({ name, icon, onOpen, children }: { name: string; icon: string | null; onOpen: () => void; children: ReactNode }) {
  return (
    <div className="mod-card item-row" role="button" tabIndex={0} aria-label={name} onClick={onOpen} onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onOpen()}>
      <span className="slot">
        <Picture src={icon} name={name} />
      </span>
      {children}
    </div>
  );
}

function Installed({ state, busy, run }: { state: ModsState; busy: boolean; run: (a: () => Promise<void>) => Promise<void> }) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const key = (k: ModKey) => (k.kind === 'modrinth' ? k.projectId : k.file);
  const remove = (k: ModKey) => {
    setConfirm(null);
    void run(() => api.removeMod(k));
  };

  return (
    <div>
      <p>Disabled mods stay in the folder with a .disabled ending, so Minecraft skips them. Every change can be undone from History.</p>
      {state.installed.length === 0 && state.manual.length === 0 && <p className="empty">No mods installed yet. Find some in Browse, or import a jar.</p>}
      {state.installed.map((m) => {
        const k: ModKey = { kind: 'modrinth', projectId: m.projectId };
        return (
          <div key={m.projectId} className={`installed-row item-row ${m.enabled ? '' : 'disabled'}`}>
            <span className="slot small">
              <Picture src={m.icon} name={m.title} />
            </span>
            <div className="item-main">
              <div className="mod-name">
                <b>{m.title}</b> <span className="muted">{m.versionNumber}</span>
                {m.versionType !== 'release' && <span className="tag tag-warn">{m.versionType}</span>}
                {m.dependency && <span className="tag">dependency</span>}
                {!m.enabled && <span className="tag">off</span>}
              </div>
              <div className="muted" title={m.file}>
                {[formatBytes(m.size), m.requiredBy.length > 0 && `required by ${m.requiredBy.join(', ')}`, m.file].filter(Boolean).join(', ')}
              </div>
            </div>
            <Switch label={`${m.enabled ? 'Disable' : 'Enable'} ${m.title}`} checked={m.enabled} disabled={busy} onChange={(on) => void run(() => api.setModEnabled(k, on))} />
            {confirm === key(k) ? (
              <button className="btn danger small-btn" onClick={() => remove(k)}>
                {m.requiredBy.length ? `Remove anyway?` : 'Remove?'}
              </button>
            ) : (
              <button className="icon-btn danger" title={m.requiredBy.length ? `Required by ${m.requiredBy.join(', ')}` : 'Remove'} aria-label={`Remove ${m.title}`} disabled={busy} onClick={() => setConfirm(key(k))}>
                <Icon name="close" />
              </button>
            )}
          </div>
        );
      })}

      {state.manual.length > 0 && <h2 className="section-title">Added by hand</h2>}
      {state.manual.map((m) => {
        const k: ModKey = { kind: 'manual', file: m.file };
        return (
          <div key={m.file} className={`installed-row item-row ${m.enabled ? '' : 'disabled'}`}>
            <span className="slot small">
              <Picture src={null} name={m.file} />
            </span>
            <div className="item-main">
              <div className="mod-name">
                <b>{m.file}</b>
                {!m.enabled && <span className="tag">off</span>}
              </div>
              <div className="muted">{formatBytes(m.size)}, not from the browser, no update checks</div>
            </div>
            <Switch label={`${m.enabled ? 'Disable' : 'Enable'} ${m.file}`} checked={m.enabled} disabled={busy} onChange={(on) => void run(() => api.setModEnabled(k, on))} />
            {confirm === key(k) ? (
              <button className="btn danger small-btn" onClick={() => remove(k)}>
                Remove?
              </button>
            ) : (
              <button className="icon-btn danger" title="Remove" aria-label={`Remove ${m.file}`} disabled={busy} onClick={() => setConfirm(key(k))}>
                <Icon name="close" />
              </button>
            )}
          </div>
        );
      })}
      {state.pack.length > 0 && <p className="muted">Plus {state.pack.length} performance pack jars, managed on the Pack tab.</p>}
    </div>
  );
}

function Updates({ updates, icons, busy, onCheck, onUpdate }: { updates: ModUpdate[] | null; icons: Map<string, string | null>; busy: boolean; onCheck: () => void; onUpdate: (ids: string[], title: string) => void }) {
  return (
    <div>
      <p>Checked against Modrinth for this profile's loader and Minecraft version, following your pre-release setting.</p>
      <div className="list-bar">
        <button className="btn" onClick={onCheck} disabled={updates === null}>
          {updates === null ? 'Checking…' : 'Check again'}
        </button>
        {updates && updates.length > 1 && (
          <button className="btn primary" disabled={busy} onClick={() => onUpdate(updates.map((u) => u.projectId), `Update ${updates.length} mods`)}>
            Update all
          </button>
        )}
      </div>
      {updates?.length === 0 && <p className="empty">All mods installed from the browser are up to date.</p>}
      {updates?.map((u) => (
        <div key={u.projectId} className="installed-row item-row">
          <span className="slot small">
            <Picture src={icons.get(u.projectId)} name={u.title} />
          </span>
          <div className="item-main">
            <div className="mod-name">
              <b>{u.title}</b>
              {u.latestType !== 'release' && <span className="tag tag-warn">{u.latestType}</span>}
            </div>
            <div className="muted">
              {u.current} to <b>{u.latest}</b>
            </div>
          </div>
          <button className="btn primary" disabled={busy} onClick={() => onUpdate([u.projectId], `Update ${u.title}`)}>
            Update
          </button>
        </div>
      ))}
    </div>
  );
}

function Pack({ ctx }: { ctx: AppContext }) {
  const { profile, mods, updateProfile } = ctx;
  const isOn = (mod: PackModInfo) => Boolean(mod.locked || (profile.mods[mod.slug] ?? mod.enabled));
  const toggle = (mod: PackModInfo) => void updateProfile({ mods: { ...profile.mods, [mod.slug]: !isOn(mod) } });
  return (
    <>
      <p>
        The performance pack is synced from Modrinth every time you launch, with dependencies added automatically. {mods.filter(isOn).length} of {mods.length} enabled.
      </p>
      <div>
        {mods.map((mod) => (
          <div key={mod.slug} className={`installed-row item-row ${isOn(mod) ? '' : 'disabled'}`}>
            <span className="slot">
              <Picture src={mod.icon} name={mod.name} />
            </span>
            <div className="item-main">
              <div className="mod-name">
                <b>{mod.name}</b>
                {mod.locked && <span className="tag">Required</span>}
              </div>
              <div title={mod.description}>{mod.description}</div>
              <div className="muted">
                {mod.downloads != null && `${formatCount(mod.downloads)} downloads, `}
                <a href={`https://modrinth.com/mod/${mod.slug}`} target="_blank" rel="noreferrer">
                  Modrinth
                </a>
              </div>
            </div>
            <Switch label={`Toggle ${mod.name}`} checked={isOn(mod)} disabled={mod.locked} onChange={() => toggle(mod)} />
          </div>
        ))}
      </div>
    </>
  );
}

function History({ busy, profileId, onUndone, onError }: { busy: boolean; profileId: string; onUndone: () => void; onError: (m: string) => void }) {
  const [entries, setEntries] = useState<ModHistoryEntry[] | null>(null);
  const load = useCallback(() => {
    api.modHistory().then(setEntries, () => setEntries([]));
  }, []);
  useEffect(load, [load, profileId]);

  return (
    <div>
      <p>The last 20 mod changes for this profile. The most recent one can be undone exactly: added files are removed and removed or replaced files come back.</p>
      {entries?.length === 0 && <p className="empty">No changes yet. Mods you install, remove or switch off show up here.</p>}
      {entries?.map((e, i) => (
        <div key={e.id} className="installed-row item-row">
          <div className="item-main">
            <div className="mod-name">
              <b>{e.label}</b>
            </div>
            <div className="muted">{new Date(e.at).toLocaleString()}</div>
          </div>
          {i === 0 && (
            <button
              className="btn small-btn"
              disabled={busy}
              onClick={() =>
                api.undoModChange(e.id).then(
                  () => {
                    load();
                    onUndone();
                  },
                  (err) => onError(cleanError(err)),
                )
              }
            >
              Undo
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

