import fsp from 'node:fs/promises';
import path from 'node:path';
import { app, protocol, session, shell, type WebContents } from 'electron';
import { EXTERNAL_LINK_HOSTS } from '../config';
import { safeJoin } from '../security/safe-path';
import { DEV_ORIGIN, isTrustedUrl } from '../ipc/validate';

// Production CSP: only our own bundled scripts/styles; images from the bundle, data: (server favicons,
// skin crops), Modrinth's CDN (mod icons) and Mojang's launcher content (patch-note images).
// No remote scripts, no eval, no frames, no plugins.
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://cdn.modrinth.com https://launchercontent.mojang.com",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

// Vite's dev server needs inline scripts (React refresh preamble), injected <style> tags and its HMR socket.
const DEV_CSP = CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
  .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
  .replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:5173`);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

/** Must run before app 'ready'. A standard, secure custom scheme gives the UI a real origin instead of file://. */
export function registerAppScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

/** Serves the built renderer from app://launcher/, contained to rendererDir, with security headers. */
export function registerAppProtocol(rendererDir: string) {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'launcher' || request.method !== 'GET') return notFound();
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = safeJoin(rendererDir, ...rel.split('/'));
      const st = await fsp.stat(file).catch(() => null);
      if (!st?.isFile()) return notFound();
      return new Response(await fsp.readFile(file), {
        headers: {
          'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cross-Origin-Opener-Policy': 'same-origin',
        },
      });
    } catch {
      return notFound();
    }
  });
}

/** Opens a link in the user's browser only if it is HTTPS and on an allowlisted host. */
export function openExternalSafe(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    if (!EXTERNAL_LINK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return false;
    void shell.openExternal(u.toString());
    return true;
  } catch {
    return false;
  }
}

export function applySessionSecurity(dev: boolean) {
  const ses = session.defaultSession;
  // The UI needs exactly one browser permission: writing text to the clipboard (copy buttons).
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  if (dev) {
    ses.webRequest.onHeadersReceived({ urls: [`${DEV_ORIGIN}/*`] }, (details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [DEV_CSP] } });
    });
  }
}

/** Applied to every WebContents the app ever creates: no navigation away, no webviews, no popups. */
export function hardenAllWebContents(dev: boolean) {
  app.on('web-contents-created', (_event, contents: WebContents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedUrl(url, dev)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedUrl(url, dev)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url);
      return { action: 'deny' };
    });
  });
}
