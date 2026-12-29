import path from 'node:path';

export class UnsafePathError extends Error {
  override name = 'UnsafePathError';
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Joins untrusted relative segments onto a trusted root and guarantees the result stays inside it.
 * Rejects absolute paths, drive letters, UNC paths, NUL bytes and any `..` escape (after normalisation).
 */
export function safeJoin(root: string, ...segments: string[]): string {
  for (const segment of segments) {
    if (segment.includes('\0') || path.isAbsolute(segment) || /^[a-zA-Z]:/.test(segment) || segment.startsWith('\\\\')) {
      throw new UnsafePathError(`Refusing unsafe path segment: ${JSON.stringify(segment)}`);
    }
  }
  const base = path.resolve(root);
  const target = path.resolve(base, ...segments);
  const rel = path.relative(base, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new UnsafePathError(`Path escapes ${base}: ${JSON.stringify(segments.join('/'))}`);
  }
  return target;
}

/** Reduces a remote/user-supplied name to a single safe file name component, or throws. */
export function safeFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  if (!base || base === '.' || base === '..' || base.length > 255 || /[<>:"|?*\u0000-\u001f]/.test(base) || WINDOWS_RESERVED.test(base) || /[. ]$/.test(base)) {
    throw new UnsafePathError(`Refusing unsafe file name: ${JSON.stringify(name)}`);
  }
  return base;
}
