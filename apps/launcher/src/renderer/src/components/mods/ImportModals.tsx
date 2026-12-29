import { useEffect, useState } from 'react';
import type { JarImportReview, ModpackReview, Progress, Settings } from '@sleepynes/shared';
import { api, cleanError } from '../../api';
import { percentOf } from '../../home/launch-view';
import { LOADER_LABEL } from '../../loaders';
import Dialog from '../Dialog';
import Notice from '../Notice';
import XpBar from '../XpBar';
import { formatBytes, PlanNotes } from './ModPlanModal';

const JAR_LOADER: Record<NonNullable<JarImportReview['meta']>['loader'], string> = { fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' };

/** Review of a jar picked from disk. It is only copied into the profile after the user confirms. */
export function JarImportModal({ review, profileName, onClose, onDone }: { review: JarImportReview; profileName: string; onClose: () => void; onDone: () => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = review.blockers.length > 0;

  async function confirm() {
    setWorking(true);
    setError(null);
    try {
      await api.confirmJar(review.id);
      onDone();
    } catch (e) {
      setError(cleanError(e));
      setWorking(false);
    }
  }

  return (
    <Dialog
      label="Review mod import"
      title={review.meta?.name ?? review.file}
      subtitle={`Imports into the ${profileName} profile`}
      width={600}
      busy={working}
      onClose={onClose}
      actions={
        <>
          {error && (
            <Notice kind="error" role="alert">
              {error}
            </Notice>
          )}
          <button className="btn" onClick={onClose} disabled={working}>
            {blocked ? 'Close' : 'Cancel'}
          </button>
          {!blocked && (
            <button className="btn primary" disabled={working} onClick={() => void confirm()}>
              {working ? 'Importing…' : 'Import mod'}
            </button>
          )}
        </>
      }
    >
      <ul className="plan-items">
        <li>
          <span className="tag kind">File</span>
          <span className="plan-main">
            <b>{review.file}</b>
            <span className="muted small">{formatBytes(review.size)}</span>
          </span>
        </li>
        {review.meta && (
          <li>
            <span className="tag kind">Declares</span>
            <span className="plan-main">
              <b>
                {JAR_LOADER[review.meta.loader]} mod, {review.meta.id}
              </b>
              <span className="muted small">version {review.meta.version || 'unknown'}</span>
            </span>
          </li>
        )}
        <li>
          <span className={`tag kind ${review.identified ? '' : 'tag-warn'}`}>Modrinth</span>
          <span className="plan-main">
            {review.identified ? (
              <>
                <b>
                  Recognised: {review.identified.title} {review.identified.versionNumber}
                </b>
                <span className="muted small">This exact file is published on Modrinth, so it will get update checks.</span>
              </>
            ) : (
              <>
                <b>Not recognised</b>
                <span className="muted small">Origin can't be confirmed; it will be listed under "Added by hand".</span>
              </>
            )}
          </span>
        </li>
      </ul>
      <PlanNotes warnings={review.warnings} blockers={review.blockers} />
      {!blocked && (
        <p className="plan-safety">
          A jar is a Java program that runs with your permissions when Minecraft starts. Only import mods from sources you trust; the launcher copies the file, it never runs it itself.
        </p>
      )}
    </Dialog>
  );
}

/** Review and install of a Modrinth modpack as a new profile, with progress and cancel. */
export function ModpackModal({ review, onClose, onDone }: { review: ModpackReview; onClose: () => void; onDone: (s: Settings) => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => api.onModsProgress(setProgress), []);
  const blocked = review.blockers.length > 0;

  async function install() {
    setWorking(true);
    setError(null);
    try {
      onDone(await api.installModpack(review.id));
    } catch (e) {
      setError(cleanError(e));
      setWorking(false);
      setProgress(null);
    }
  }

  return (
    <Dialog
      label="Review modpack"
      title={review.name}
      subtitle="Modpack, installs as a new profile"
      width={600}
      busy={working}
      onClose={onClose}
      actions={
        working ? (
          <>
            <XpBar label={progress?.stage ?? 'Starting…'} percent={percentOf(progress)} />
            <button className="btn" onClick={() => void api.cancelModChange()}>
              Cancel
            </button>
          </>
        ) : (
          <>
            {error && (
              <Notice kind="error" role="alert">
                {error}
              </Notice>
            )}
            <button className="btn" onClick={onClose}>
              {blocked ? 'Close' : 'Cancel'}
            </button>
            {!blocked && (
              <button className="btn primary" onClick={() => void install()}>
                Install modpack ({formatBytes(review.downloadSize)})
              </button>
            )}
          </>
        )
      }
    >
      {review.summary && <p>{review.summary}</p>}
      <ul className="plan-items">
        <li>
          <span className="tag kind">Game</span>
          <span className="plan-main">
            <b>
              Minecraft {review.gameVersion}, {LOADER_LABEL[review.loader]}
              {review.loaderVersion ? ` ${review.loaderVersion}` : ''}
            </b>
          </span>
        </li>
        <li>
          <span className="tag kind">Files</span>
          <span className="plan-main">
            <b>
              {review.files} file{review.files === 1 ? '' : 's'} to download, {formatBytes(review.downloadSize)}
            </b>
            <span className="muted small">
              {review.overrides} bundled config/resource file{review.overrides === 1 ? '' : 's'}
              {review.skipped ? `, ${review.skipped} server-only file${review.skipped === 1 ? '' : 's'} skipped` : ''}
            </span>
          </span>
        </li>
      </ul>
      <PlanNotes warnings={review.warnings} blockers={review.blockers} />
      {!blocked && !working && (
        <p className="plan-safety">
          Every file is checked against the SHA-512 checksum in the modpack and saved only inside the new profile's folder. Modpacks contain mods, which are programs that run with your permissions, so
          only install packs you trust. The performance pack is switched off for this profile.
        </p>
      )}
    </Dialog>
  );
}
