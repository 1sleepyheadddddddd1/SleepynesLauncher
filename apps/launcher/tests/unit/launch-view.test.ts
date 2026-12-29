import { describe, expect, test } from 'vitest';
import type { LaunchPhase, Progress } from '@sleepynes/shared';
import { launchFailure, launchView } from '../../src/renderer/src/home/launch-view';

const at = (phase: LaunchPhase | undefined, done: number, total: number): Progress => ({ stage: 'raw stage text', phase, done, total });
const ready = { progress: null, hasAccount: true, hasVersion: true } as const;

describe('launchView', () => {
  test('idle', () => {
    expect(launchView({ ...ready, state: 'idle' })).toEqual({ button: 'Play', action: 'play', above: 'mods', step: null, percent: null });
    expect(launchView({ ...ready, state: 'idle', hasAccount: false })).toEqual({ button: 'Sign in', action: 'sign-in', above: 'mods', step: null, percent: null });
    expect(launchView({ ...ready, state: 'idle', hasVersion: false })).toEqual({ button: 'Play', action: null, above: 'mods', step: null, percent: null });
  });
  test('getting ready', () => {
    const view = (progress: Progress | null) => launchView({ ...ready, state: 'preparing', progress });
    const cancel = { button: 'Cancel', action: 'cancel', above: 'progress' };
    expect(view(at('download', 312, 480))).toEqual({ ...cancel, step: 'Downloading game files', percent: 65 });
    expect(view(null)).toEqual({ ...cancel, step: 'Preparing installation', percent: null });
    expect(view(at('download', 0, 0))).toEqual({ ...cancel, step: 'Downloading game files', percent: null });
    expect(view(at('download', 12, 10))).toEqual({ ...cancel, step: 'Downloading game files', percent: 100 });
    expect(view(at('mods', 0, 5))).toEqual({ ...cancel, step: 'Preparing mods', percent: 0 });
    expect(view(at('java', 0, 0)).step).toBe('Checking Java');
    expect(view(at('prepare', 0, 0)).step).toBe('Preparing installation');
    expect(view(at(undefined, 1, 2))).toEqual({ ...cancel, step: 'Preparing installation', percent: 50 });
  });
  test('Minecraft loading', () => {
    const view = (progress: Progress | null) => launchView({ ...ready, state: 'starting', progress });
    const close = { button: 'Close game', action: 'cancel', above: 'progress', percent: null };
    expect(view(at('starting', 0, 0))).toEqual({ ...close, step: 'Starting Java' });
    expect(view(at('initializing', 0, 0))).toEqual({ ...close, step: 'Loading Minecraft' });
    expect(view(at('download', 480, 480))).toEqual({ ...close, step: 'Loading Minecraft' }); // left over from the download
    expect(view(null)).toEqual({ ...close, step: 'Loading Minecraft' });
  });
  test('running', () => {
    expect(launchView({ ...ready, state: 'running' })).toEqual({ button: 'Playing', action: null, above: 'running', step: null, percent: null });
  });
  test('an account removed during a launch does not take Cancel away', () => {
    expect(launchView({ ...ready, state: 'preparing', hasAccount: false }).action).toBe('cancel');
  });
});

describe('launchFailure', () => {
  const idle = { state: 'idle', error: null, lastExit: null } as const;
  test('did not start', () => {
    expect(launchFailure({ ...idle, error: 'No connection' })).toEqual({ title: "Minecraft didn't start", detail: 'No connection' });
  });
  test('crashed', () => {
    const crash = { title: 'Minecraft crashed', detail: 'Exit code 1' };
    expect(launchFailure({ ...idle, lastExit: { code: 1, outcome: 'crashed' } })).toEqual(crash);
    expect(launchFailure({ ...idle, lastExit: { code: 1, outcome: null } })).toEqual(crash);
    expect(launchFailure({ ...idle, lastExit: { code: null, outcome: 'crashed' } })).toEqual({ title: 'Minecraft crashed', detail: null });
  });
  test('nothing to report', () => {
    expect(launchFailure(idle)).toBeNull();
    for (const lastExit of [{ code: 1, outcome: 'closed-by-user' }, { code: 1, outcome: 'worked' }, { code: 0, outcome: null }, { code: null, outcome: null }] as const) expect(launchFailure({ ...idle, lastExit })).toBeNull();
    for (const state of ['preparing', 'starting', 'running'] as const) expect(launchFailure({ state, error: 'old', lastExit: { code: 1, outcome: 'crashed' } })).toBeNull();
  });
});
