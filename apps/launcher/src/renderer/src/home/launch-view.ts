import type { GameState, LaunchPhase, LaunchRecordSummary, Progress } from '@sleepynes/shared';

export type PlayAction = 'play' | 'sign-in' | 'cancel' | null; // null = greyed out

// The steps the launcher can observe itself.
const STEPS: Record<LaunchPhase, string> = {
  prepare: 'Preparing installation',
  download: 'Downloading game files',
  mods: 'Preparing mods',
  java: 'Checking Java',
  starting: 'Starting Java',
  initializing: 'Loading Minecraft',
};

/** A percentage from 0 to 100, or null when the step can't be measured. */
export const percentOf = (p: Progress | null) => (p && p.total > 0 ? Math.min(100, Math.max(0, Math.round((p.done / p.total) * 100))) : null);

/** What the big button on Home says and does, and what stands above the hotbar. */
export function launchView({ state, progress, hasAccount, hasVersion }: { state: GameState; progress: Progress | null; hasAccount: boolean; hasVersion: boolean }): {
  button: string;
  action: PlayAction;
  above: 'mods' | 'progress' | 'running';
  step: string | null;
  percent: number | null;
} {
  if (state === 'preparing') {
    return { button: 'Cancel', action: 'cancel', above: 'progress', step: STEPS[progress?.phase ?? 'prepare'], percent: percentOf(progress) };
  }
  if (state === 'starting') return { button: 'Close game', action: 'cancel', above: 'progress', step: STEPS[progress?.phase === 'starting' ? 'starting' : 'initializing'], percent: null };
  if (state === 'running') return { button: 'Playing', action: null, above: 'running', step: null, percent: null };
  if (!hasAccount) return { button: 'Sign in', action: 'sign-in', above: 'mods', step: null, percent: null };
  return { button: 'Play', action: hasVersion ? 'play' : null, above: 'mods', step: null, percent: null };
}

/** What went wrong with the last launch, or null when there is nothing to report. */
export function launchFailure({ state, error, lastExit }: { state: GameState; error: string | null; lastExit: { code: number | null; outcome: LaunchRecordSummary['outcome'] | null } | null }): { title: string; detail: string | null } | null {
  if (state !== 'idle') return null;
  if (error) return { title: "Minecraft didn't start", detail: error };
  if (!lastExit) return null;
  // The recorded outcome knows a crash from the player closing the game; without one, the exit code has to do.
  const crashed = lastExit.outcome ? lastExit.outcome === 'crashed' : lastExit.code !== null && lastExit.code !== 0;
  return crashed ? { title: 'Minecraft crashed', detail: lastExit.code === null ? null : `Exit code ${lastExit.code}` } : null;
}
