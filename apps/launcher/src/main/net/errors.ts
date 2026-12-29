const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);
const UNREACHABLE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'UND_ERR_SOCKET']);

/** The system error behind an error: itself, or the cause Node hides behind "fetch failed". */
export function systemError(err: unknown): (NodeJS.ErrnoException & { code: string }) | null {
  for (let e = err, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    // DOMExceptions (TimeoutError, AbortError) have a numeric code that means nothing here.
    if (typeof (e as NodeJS.ErrnoException).code === 'string') return e as NodeJS.ErrnoException & { code: string };
  }
  return null;
}

/** Whether an error is a connection problem, and which kind; null for anything else. */
export function networkProblem(err: unknown): 'timeout' | 'unreachable' | null {
  if (!(err instanceof Error)) return null;
  if (err.name === 'TimeoutError') return 'timeout';
  const system = systemError(err);
  if (system && TIMEOUT_CODES.has(system.code)) return 'timeout';
  // A firewall reports EACCES for a connection, which would otherwise look like a blocked file.
  if (system && (UNREACHABLE_CODES.has(system.code) || system.syscall === 'connect')) return 'unreachable';
  // fetch() reports every connection problem as a TypeError with one of these messages.
  return err instanceof TypeError && /^(fetch failed|terminated)$/.test(err.message) ? 'unreachable' : null;
}
