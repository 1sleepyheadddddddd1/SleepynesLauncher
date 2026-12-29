import { useCallback, useEffect, useState } from 'react';
import type { BedrockContent, BedrockImportReview, BedrockPack } from '@sleepynes/shared';
import type { AppContext } from '../../App';
import { api, cleanError } from '../../api';
import Dialog from '../../components/Dialog';
import { PanelTabs } from '../../components/FrameSlots';
import { PlanNotes } from '../../components/mods/ModPlanModal';
import { formatDate } from '../../components/NewsModal';
import Notice from '../../components/Notice';
import Picture from '../../components/Picture';
import Tabs from '../../components/Tabs';

const KIND_LABEL = { world: 'World', resource: 'Resource pack', behavior: 'Behaviour pack', skin: 'Skin pack', world_template: 'World template' } as const;
const ACTION_LABEL = { replace: 'replaces the installed version', skip: 'already installed, skipped', 'keep-both': 'installed next to the existing version' } as const;

export default function BedrockWorldsPage({ ctx }: { ctx: AppContext }) {
  const { onError } = ctx;
  const [content, setContent] = useState<BedrockContent | null>(null);
  const [view, setView] = useState<'worlds' | 'resource' | 'behavior'>('worlds');
  const [review, setReview] = useState<BedrockImportReview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    api.bedrockContent().then(setContent, (e) => onError(cleanError(e)));
  }, [onError]);
  useEffect(refresh, [refresh]);

  async function pick() {
    setNotice(null);
    try {
      const r = await api.pickBedrockImport();
      if (r) setReview(r);
    } catch (e) {
      onError(cleanError(e));
    }
  }

  async function exportWorld(id: string) {
    try {
      const saved = await api.exportBedrockWorld(id);
      if (saved) setNotice(`Saved ${saved}`);
    } catch (e) {
      onError(cleanError(e));
    }
  }

  const packs = view === 'resource' ? content?.resourcePacks : content?.behaviorPacks;
  const count = (list: unknown[] | undefined) => (list ? ` (${list.length})` : '');
  const folder = { worlds: 'worlds', resource: 'resource_packs', behavior: 'behavior_packs' } as const;

  return (
    <>
      <PanelTabs>
        <Tabs
          label="Content type"
          tabs={[
            { id: 'worlds', label: `Worlds${count(content?.worlds)}` },
            { id: 'resource', label: `Resource packs${count(content?.resourcePacks)}` },
            { id: 'behavior', label: `Behaviour packs${count(content?.behaviorPacks)}` },
          ]}
          value={view}
          onChange={setView}
        />
      </PanelTabs>
      <div className="list-bar worlds-head">
        <h1>Worlds & packs</h1>
        <button className="btn" onClick={() => api.openBedrockFolder(folder[view]).catch((e) => onError(cleanError(e)))}>
          {view === 'worlds' ? 'Open worlds folder' : 'Open folder'}
        </button>
        <button className="btn primary" onClick={() => void pick()}>
          Import…
        </button>
      </div>

      {notice && (
        <Notice kind="ok" role="status" onClose={() => setNotice(null)}>
          {notice}
        </Notice>
      )}

      {!content && <p>Loading…</p>}

      {content && view === 'worlds' && content.worlds.length === 0 && (
        <div className="empty">
          <h2>No worlds yet</h2>
          <p>Create one in Minecraft, or import a .mcworld file.</p>
        </div>
      )}
      {view === 'worlds' &&
        content?.worlds.map((w) => (
          <div key={w.id} className="world-card item-row">
            <span className="slot">
              <Picture src={w.icon} name={w.name} />
            </span>
            <div className="item-main">
              <div className="mod-name">
                <b title={w.name}>{w.name}</b>
              </div>
              <div className="muted">
                {w.owner}
                {w.lastPlayed ? `, played ${formatDate(new Date(w.lastPlayed).toISOString())}` : ''}
              </div>
            </div>
            <button className="btn" onClick={() => void exportWorld(w.id)} title="Save a .mcworld copy">
              Export
            </button>
          </div>
        ))}

      {content && view !== 'worlds' && packs?.length === 0 && (
        <div className="empty">
          <h2>No {view === 'resource' ? 'resource' : 'behaviour'} packs</h2>
          <p>Import a .mcpack or .mcaddon file. Turn packs on per world in Minecraft's world settings.</p>
        </div>
      )}
      {view !== 'worlds' && packs?.map((p) => <PackRow key={`${p.uuid ?? p.name}-${p.version}`} pack={p} />)}

      {review && (
        <ImportModal
          review={review}
          onClose={() => setReview(null)}
          onDone={(msg) => {
            setReview(null);
            setNotice(msg);
            refresh();
          }}
        />
      )}
    </>
  );
}

function PackRow({ pack }: { pack: BedrockPack }) {
  return (
    <div className="item-row">
      <span className="slot small">
        <Picture src={null} name={pack.name} />
      </span>
      <div className="item-main">
        <div className="mod-name">
          <b title={pack.name}>{pack.name}</b> <span className="muted">v{pack.version}</span>
          {pack.scripts && (
            <span className="tag tag-warn" title="Runs JavaScript in the game's sandboxed Script API">
              scripts
            </span>
          )}
        </div>
        {pack.description && (
          <div className="muted" title={pack.description}>
            {pack.description}
          </div>
        )}
      </div>
    </div>
  );
}

function ImportModal({ review, onClose, onDone }: { review: BedrockImportReview; onClose: () => void; onDone: (msg: string) => void }) {
  const [target, setTarget] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasWorld = review.items.some((i) => i.kind === 'world' || i.kind === 'world_template');
  const toInstall = review.items.filter((i) => i.existing?.action !== 'skip').length;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const { imported, skipped } = await api.confirmBedrockImport(review.id, target);
      onDone(`Imported ${imported} item${imported === 1 ? '' : 's'}${skipped ? `, skipped ${skipped} already installed` : ''}.`);
    } catch (e) {
      setError(cleanError(e)); // the screen behind can't be read while this is open
      setBusy(false);
    }
  }

  return (
    <Dialog
      label="Import Bedrock content"
      title={`Import ${review.file}`}
      width={600}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          {error && (
            <Notice kind="error" role="alert">
              {error}
            </Notice>
          )}
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || review.blockers.length > 0 || toInstall === 0} onClick={() => void confirm()}>
            {busy ? 'Importing…' : toInstall ? `Import ${toInstall}` : 'Nothing to import'}
          </button>
        </>
      }
    >
      {review.items.length > 0 && (
        <ul className="plan-items">
          {review.items.map((item, i) => (
            <li key={i}>
              <span className="tag kind">{KIND_LABEL[item.kind]}</span>
              <span className="plan-main">
                <b>
                  {item.name}
                  {item.version && <span className="muted"> v{item.version}</span>}
                </b>
                {item.existing && (
                  <span className="muted">
                    v{item.existing.version} {ACTION_LABEL[item.existing.action]}
                  </span>
                )}
              </span>
              {item.scripts && <span className="tag tag-warn">scripts</span>}
            </li>
          ))}
        </ul>
      )}
      <PlanNotes warnings={review.warnings} blockers={review.blockers} />
      {hasWorld && review.worldTargets.length > 1 && (
        <label className="field">
          <span>Add worlds to</span>
          <select className="field-input" value={target} onChange={(e) => setTarget(Number(e.target.value))}>
            {review.worldTargets.map((t, i) => (
              <option key={t} value={i}>
                {t}
              </option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}
