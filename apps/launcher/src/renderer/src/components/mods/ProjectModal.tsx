import { useEffect, useState } from 'react';
import type { ModProject, ModVersionInfo } from '@sleepynes/shared';
import { api, cleanError } from '../../api';
import Dialog from '../Dialog';
import Icon from '../Icon';
import { formatDate } from '../NewsModal';
import Notice from '../Notice';
import Picture from '../Picture';
import Tabs from '../Tabs';
import { formatCount } from './ModPlanModal';

interface Props {
  id: string;
  installed: boolean;
  inPack: boolean;
  favorite: boolean;
  loaderName: string;
  gameVersion: string;
  onToggleFavorite: (project: ModProject) => void;
  onInstall: (title: string, versionId?: string) => void;
  onClose: () => void;
}

// Details for one Modrinth project. The description is plain text produced by the main process.
export default function ProjectModal({ id, installed, inPack, favorite, loaderName, gameVersion, onToggleFavorite, onInstall, onClose }: Props) {
  const [project, setProject] = useState<ModProject | null>(null);
  const [versions, setVersions] = useState<ModVersionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState(0);
  const [view, setView] = useState<'about' | 'versions'>('about');

  useEffect(() => {
    api.modProject(id).then(setProject, (e) => setError(cleanError(e)));
    api.modVersions(id).then(setVersions, () => setVersions([]));
  }, [id]);

  const compatible = versions && versions.length > 0;
  const gallery = project?.gallery ?? [];

  return (
    <Dialog
      label={project?.title ?? 'Mod details'}
      className="project-modal"
      width={760}
      onClose={onClose}
      title={
        <span className="project-title">
          <span className="slot">
            <Picture src={project?.icon} name={project?.title ?? '…'} />
          </span>
          {project?.title ?? (error ? 'Mod details' : 'Loading…')}
        </span>
      }
      subtitle={project?.description}
    >
      {error && <Notice kind="error">{error}</Notice>}

      <div className="row wrap">
        {installed || inPack ? (
          <span className="tag">{installed ? 'Installed' : 'In your pack'}</span>
        ) : (
          <button className="btn primary" disabled={!compatible} onClick={() => onInstall(project?.title ?? 'mod')}>
            {versions === null ? 'Checking compatibility…' : compatible ? 'Install' : `No ${loaderName} build for ${gameVersion}`}
          </button>
        )}
        {project && (
          <button className="btn" aria-pressed={favorite} onClick={() => onToggleFavorite(project)}>
            <Icon name="star" />
            {favorite ? 'Favorited' : 'Favorite'}
          </button>
        )}
        {versions && (compatible || installed || inPack) && (
          <span className={`compat ${compatible ? 'ok' : 'no'}`}>
            <Icon name={compatible ? 'check' : 'close'} />
            {compatible ? `Builds for ${loaderName} ${gameVersion}` : `No build for ${loaderName} ${gameVersion}`}
          </span>
        )}
      </div>
      {project && (
        <p className="muted">
          {[`${formatCount(project.downloads)} downloads`, `${formatCount(project.follows)} followers`, `updated ${formatDate(project.updated)}`, project.license].filter(Boolean).join(', ')}
        </p>
      )}

      {gallery.length > 0 && (
        <div className="gallery">
          <img src={gallery[shot]!.url} alt={gallery[shot]!.title ?? ''} />
          {gallery.length > 1 && (
            <div className="gallery-nav">
              <button className="icon-btn" aria-label="Previous image" onClick={() => setShot((s) => (s - 1 + gallery.length) % gallery.length)}>
                <Icon name="previous" />
              </button>
              <span className="muted">{[gallery[shot]!.title, `${shot + 1} of ${gallery.length}`].filter(Boolean).join(', ')}</span>
              <button className="icon-btn" aria-label="Next image" onClick={() => setShot((s) => (s + 1) % gallery.length)}>
                <Icon name="next" />
              </button>
            </div>
          )}
        </div>
      )}

      <Tabs
        label="Mod details"
        value={view}
        onChange={setView}
        tabs={[
          { id: 'about', label: 'About' },
          { id: 'versions', label: versions ? `Versions (${versions.length})` : 'Versions' },
        ]}
      />

      {view === 'about' && project && (
        <>
          <div className="project-meta">
            <span>
              <b>Loaders:</b> {project.loaders.join(', ') || 'none listed'}
            </span>
            <span>
              <b>Runs on:</b> client {project.clientSide}, server {project.serverSide}
            </span>
            <span>
              <b>Categories:</b> {project.categories.join(', ') || 'none listed'}
            </span>
          </div>
          <div className="row wrap">
            {project.links.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer">
                {l.label}
              </a>
            ))}
          </div>
          <div className="news-body">
            {project.body.map((b, i) =>
              b.kind === 'h' ? (
                <h3 key={i}>{b.text}</h3>
              ) : b.kind === 'li' ? (
                <p key={i} className="news-li">
                  {b.text}
                </p>
              ) : (
                <p key={i}>{b.text}</p>
              ),
            )}
          </div>
        </>
      )}

      {view === 'versions' && (
        <div>
          {versions?.length === 0 && (
            <p>
              No builds for {loaderName} {gameVersion}.
            </p>
          )}
          {versions?.map((v) => (
            <div key={v.id} className="version-row">
              <span>
                <span>
                  <b>{v.versionNumber}</b> {v.type !== 'release' && <span className="tag tag-warn">{v.type}</span>}
                </span>
                <span className="muted small">
                  {[formatDate(v.published), ...v.loaders, v.requiredDependencies ? `${v.requiredDependencies} required dependenc${v.requiredDependencies === 1 ? 'y' : 'ies'}` : 'no dependencies']
                    .filter(Boolean)
                    .join(', ')}
                </span>
              </span>
              {!installed && !inPack && (
                <button className="btn small-btn" onClick={() => onInstall(`${project?.title ?? 'mod'} ${v.versionNumber}`, v.id)}>
                  Install this version
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
