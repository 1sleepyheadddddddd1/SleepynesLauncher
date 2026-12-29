import { useEffect, useState } from 'react';
import type { ModPlan, Progress } from '@sleepynes/shared';
import { api, cleanError } from '../../api';
import { percentOf } from '../../home/launch-view';
import Dialog from '../Dialog';
import Notice from '../Notice';
import XpBar from '../XpBar';

export const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const formatCount = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

const REASON: Record<ModPlan['items'][number]['reason'], string> = { requested: 'Requested', dependency: 'Required', update: 'Update' };

/**
 * Review step for every install or update: exactly which files will be downloaded, why, warnings and
 * blockers, and an honest note that mods are programs. Nothing is written until the user confirms.
 */
export default function ModPlanModal({ title, load, profileName, onClose, onDone }: { title: string; load: () => Promise<ModPlan>; profileName: string; onClose: () => void; onDone: () => void }) {
  const [plan, setPlan] = useState<ModPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);

  useEffect(() => {
    load().then(setPlan, (e) => setError(cleanError(e)));
  }, [load]);
  useEffect(() => api.onModsProgress(setProgress), []);

  async function confirm() {
    if (!plan) return;
    setWorking(true);
    setError(null);
    try {
      await api.applyModPlan(plan.id);
      onDone();
    } catch (e) {
      setError(cleanError(e));
      setWorking(false);
      setProgress(null);
    }
  }

  const blocked = Boolean(plan?.blockers.length);
  const empty = plan && plan.items.length === 0 && !blocked;

  return (
    <Dialog
      label="Review mod changes"
      title={title}
      subtitle={`For the ${profileName} profile`}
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
              {empty || blocked ? 'Close' : 'Cancel'}
            </button>
            {plan && plan.items.length > 0 && !blocked && (
              <button className="btn primary" onClick={() => void confirm()}>
                {plan.items.some((i) => i.reason === 'update') ? 'Update' : 'Install'} {plan.items.length > 1 ? `${plan.items.length} mods ` : ''}({formatBytes(plan.totalSize)})
              </button>
            )}
          </>
        )
      }
    >
      {!plan && !error && <p>Checking versions and dependencies…</p>}

      {plan && plan.items.length > 0 && (
        <ul className="plan-items">
          {plan.items.map((i) => (
            <li key={i.projectId}>
              <span className="tag kind">{REASON[i.reason]}</span>
              <span className="plan-main">
                <span>
                  <b>{i.title}</b> <span className="muted">{i.versionNumber}</span> {i.versionType !== 'release' && <span className="tag tag-warn">{i.versionType}</span>}
                </span>
                <span className="muted small">{[i.file, i.requiredBy && `needed by ${i.requiredBy}`, i.replaces && `replaces ${i.replaces}`].filter(Boolean).join(', ')}</span>
              </span>
              <span className="muted small">{formatBytes(i.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {empty && <p>Everything is already up to date.</p>}

      <PlanNotes warnings={plan?.warnings ?? []} blockers={plan?.blockers ?? []} />

      {plan && plan.items.length > 0 && !blocked && !working && (
        <p className="plan-safety">
          Mods are Java programs that run with your permissions. Files come from Modrinth's servers and are checked against Modrinth's SHA-512 checksums, which confirms they weren't altered in
          transit. It doesn't make a mod safe, so only install mods you trust.
        </p>
      )}
    </Dialog>
  );
}

/** What stops a change, then what to know before going ahead. */
export function PlanNotes({ warnings, blockers }: { warnings: string[]; blockers: string[] }) {
  return (
    <>
      {blockers.map((b) => (
        <Notice key={b} kind="error">
          {b}
        </Notice>
      ))}
      {warnings.map((w) => (
        <Notice key={w} kind="warn">
          {w}
        </Notice>
      ))}
    </>
  );
}
