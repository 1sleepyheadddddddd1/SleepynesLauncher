import { useEffect, useState } from 'react';
import type { Diagnosis, FixActionInfo } from '@sleepynes/shared';
import { api, cleanError } from '../api';
import { LOADER_LABEL } from '../loaders';
import Dialog from './Dialog';
import Notice from './Notice';

const SEVERITY = { error: { label: 'Problem', className: 'tag-error' }, warning: { label: 'Warning', className: 'tag-warn' }, info: { label: 'Good to know', className: '' } } as const;

interface Props {
  load: () => Promise<Diagnosis | null>;
  onClose: () => void;
  onRetry?: () => void;
  onSearchMod: (query: string) => void;
}

/**
 * Plain-language diagnosis of a crash (or a pre-launch check). Fixes are suggestions: each one shows
 * exactly what it changes and runs only after the user confirms. Nothing is uploaded anywhere.
 */
export default function DiagnosisModal({ load, onClose, onRetry, onSearchMod }: Props) {
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<FixActionInfo | null>(null);
  const [applied, setApplied] = useState<Record<number, string>>({});
  const [working, setWorking] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    load().then(setDiagnosis, (e) => setError(cleanError(e)));
  }, [load]);
  async function apply(action: FixActionInfo) {
    if (!diagnosis) return;
    setWorking(true);
    setError(null);
    try {
      const label = await api.applyDiagnosticFix(diagnosis.id, action.index);
      setApplied((prev) => ({ ...prev, [action.index]: label }));
      setConfirming(null);
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setWorking(false);
    }
  }

  const isCrash = diagnosis?.kind === 'crash';
  const anyApplied = Object.keys(applied).length > 0;

  const problems = diagnosis ? diagnosis.findings.filter((f) => f.severity !== 'info').length || diagnosis.findings.length : 0;

  let title = 'Reading the logs…';
  if (diagnosis === null) title = 'Nothing to diagnose yet';
  else if (diagnosis) title = problems ? `${problems} problem${problems === 1 ? '' : 's'} found` : isCrash ? 'No known problem found' : 'No problems found';
  else if (error) title = "Couldn't read the logs";

  return (
    <Dialog
      label="Diagnosis"
      title={title}
      subtitle={
        diagnosis &&
        [
          `${isCrash ? 'What went wrong' : 'Profile check'}: ${diagnosis.profileName}`,
          `${LOADER_LABEL[diagnosis.loader]} ${diagnosis.gameVersion ?? ''}`.trim(),
          isCrash && `exit code ${diagnosis.exitCode ?? 'none'}`,
          diagnosis.consecutiveFailures > 1 && `failed ${diagnosis.consecutiveFailures} times in a row`,
        ]
          .filter(Boolean)
          .join(', ')
      }
      width={680}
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
            Close
          </button>
          {onRetry && isCrash && (
            <button className="btn primary" disabled={working} onClick={onRetry}>
              {anyApplied ? 'Launch again' : 'Retry launch'}
            </button>
          )}
        </>
      }
    >
      {diagnosis === null && <p>Launch a profile first; the launcher keeps the output of the latest launch to diagnose it.</p>}
      {diagnosis && diagnosis.findings.length === 0 && (
        <p>
          {isCrash
            ? 'None of the known problem patterns matched. The report below has the stack trace and the last log lines, which is the most useful thing to share when asking for help.'
            : 'Mod files, loaders, dependencies, memory and Java all look fine for this profile.'}
        </p>
      )}

      <div>
        {diagnosis?.findings.map((f) => (
          <section key={f.id} className="finding">
            <div className="finding-head">
              <span className={`tag ${SEVERITY[f.severity].className}`}>{SEVERITY[f.severity].label}</span>
              <b>{f.title}</b>
            </div>
            <p>{f.explanation}</p>
            {f.mods.length > 0 && (
              <div className="tags">
                {f.mods.map((m) => (
                  <span key={m} className="tag">
                    {m}
                  </span>
                ))}
              </div>
            )}
            {f.evidence.length > 0 && (
              <details>
                <summary>Matching log lines</summary>
                <pre className="console summary">{f.evidence.join('\n')}</pre>
              </details>
            )}
            {f.actions.length > 0 && (
              <div className="row wrap finding-actions">
                {f.actions.map((a) =>
                  applied[a.index] ? (
                    <span key={a.index} className="ok-text">
                      ✓ {applied[a.index]}
                    </span>
                  ) : a.kind === 'search-mod' ? (
                    <button key={a.index} className="btn small-btn" onClick={() => a.query && onSearchMod(a.query)}>
                      {a.label}
                    </button>
                  ) : (
                    <button key={a.index} className="btn small-btn" disabled={working} onClick={() => setConfirming(a)}>
                      {a.label}…
                    </button>
                  ),
                )}
              </div>
            )}
            {confirming && f.actions.some((a) => a.index === confirming.index) && (
              <div className="confirm-fix" role="alertdialog" aria-label="Confirm fix">
                <p>{confirming.description}</p>
                <div className="row">
                  <button className="btn small-btn" onClick={() => setConfirming(null)} disabled={working}>
                    Back
                  </button>
                  <button className="btn primary small-btn" onClick={() => void apply(confirming)} disabled={working}>
                    {working ? 'Applying…' : 'Apply this fix'}
                  </button>
                </div>
              </div>
            )}
          </section>
        ))}
      </div>

      {diagnosis?.sinceLastWorking && (diagnosis.sinceLastWorking.added.length > 0 || diagnosis.sinceLastWorking.removed.length > 0) && (
        <p>
          Since the last launch that worked ({new Date(diagnosis.sinceLastWorking.lastWorkingAt).toLocaleString()}):{' '}
          {diagnosis.sinceLastWorking.added.length > 0 && <>added {diagnosis.sinceLastWorking.added.join(', ')}. </>}
          {diagnosis.sinceLastWorking.removed.length > 0 && <>removed {diagnosis.sinceLastWorking.removed.join(', ')}.</>}
        </p>
      )}

      {diagnosis && (
        <details className="report" open={showReport} onToggle={(e) => setShowReport((e.target as HTMLDetailsElement).open)}>
          <summary>Diagnostic report (preview)</summary>
          <p>Your home folder, player name and server addresses are replaced with placeholders. Nothing is uploaded; copy or save it to share it yourself.</p>
          <pre className="console summary report-text">{diagnosis.report}</pre>
          <div className="row">
            <button className="btn small-btn" onClick={() => void navigator.clipboard.writeText(diagnosis.report).then(() => setNotice('Copied'))}>
              Copy report
            </button>
            <button
              className="btn small-btn"
              onClick={() =>
                api.saveDiagnosticReport(diagnosis.id).then(
                  (n) => n && setNotice(`Saved ${n}`),
                  (e) => setError(cleanError(e)),
                )
              }
            >
              Save as file…
            </button>
            {notice && <span role="status">{notice}</span>}
          </div>
        </details>
      )}
    </Dialog>
  );
}
