import os from 'node:os';
import type { z } from 'zod';
import { redact } from '../diagnostics/rules';
import { networkProblem, systemError } from '../net/errors';

export const APP_ORIGIN = 'app://launcher';
export const DEV_ORIGIN = 'http://127.0.0.1:5173';

/** Only the launcher's own page (app://launcher, or the Vite dev server in --dev) may call privileged IPC. */
export function isTrustedUrl(url: string | undefined | null, dev: boolean): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'app:' && u.host === 'launcher') return true;
    return dev && u.origin === DEV_ORIGIN;
  } catch {
    return false;
  }
}

export class IpcValidationError extends Error {
  override name = 'IpcValidationError';
}

/** Parses raw IPC arguments against a channel's tuple schema; the first issue's message is user-safe. */
export function parseArgs<S extends z.ZodType>(schema: S, args: unknown[]): z.infer<S> {
  const result = schema.safeParse(args);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new IpcValidationError(issue?.message && !issue.message.startsWith('Invalid') ? issue.message : 'Invalid request');
  }
  return result.data;
}

const FILE_PROBLEMS: Record<string, string> = {
  ENOSPC: 'Your disk is full',
  EACCES: 'Windows blocked access to a game file. Close Minecraft and try again',
  EPERM: 'Windows blocked access to a game file. Close Minecraft and try again',
  EBUSY: 'Windows blocked access to a game file. Close Minecraft and try again',
};

/** The full error for the Console tab: stack, code and causes, without the player's Windows user folder. */
function errorDetails(err: unknown): string[] {
  const parts: string[] = [];
  for (let e = err, depth = 0; e != null && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as NodeJS.ErrnoException).code;
    const text = e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : String(e);
    parts.push(`${depth ? 'Caused by: ' : ''}${text}${typeof code === 'string' && !text.includes(code) ? ` (${code})` : ''}`);
  }
  // The second step covers what redact() can't match, such as the short 8.3 form (C:\Users\SOMEON~1).
  const text = redact(parts.join('\n'), { home: os.homedir(), player: null }).replace(/([a-z]:[\\/]+Users[\\/]+)[^\\/\r\n]+/gi, '$1<user>');
  return text.split(/\r?\n/).map((line, i) => (i ? line : `[launcher] ${line}`));
}

/**
 * Errors we throw on purpose carry friendly messages and are passed through. System errors (ENOTFOUND, EBUSY, ...)
 * get a plain explanation, and anything unexpected a generic one, so local paths and internals don't leak into the
 * UI. What the message leaves out goes to the main-process log and, line by line, to `report` (the Console tab).
 */
export function toUserMessage(err: unknown, report?: (line: string) => void): string {
  if (err instanceof IpcValidationError) return err.message;
  const friendly = err instanceof Error && ((!(err as NodeJS.ErrnoException).code && err.constructor === Error) || ['HttpError', 'UnsafePathError'].includes(err.name));
  if (friendly && !err.cause) return err.message;

  console.error('[ipc] unexpected error', err);
  if (report) errorDetails(err).forEach(report);
  if (friendly) return err.message;
  const network = networkProblem(err);
  if (network === 'timeout') return 'The download timed out. Try again';
  if (network === 'unreachable') return "No internet connection, or the server can't be reached";
  return FILE_PROBLEMS[systemError(err)?.code ?? ''] ?? 'Something went wrong. Check the Console tab for details.';
}
