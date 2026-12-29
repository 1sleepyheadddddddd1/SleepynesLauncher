import path from 'node:path';
import { app, BrowserWindow } from 'electron';
import type { Settings } from '@sleepynes/shared';
import { APP_NAME } from './config';
import * as settings from './settings/store';
import { registerIpc } from './ipc/handlers';
import { APP_ORIGIN, DEV_ORIGIN } from './ipc/validate';
import { applySessionSecurity, hardenAllWebContents, registerAppProtocol, registerAppScheme } from './window/security';

const DEV = process.argv.includes('--dev') && !app.isPackaged;
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

// Tests run against a throwaway data folder; packaged builds ignore this variable.
if (!app.isPackaged && process.env.SLEEPYNES_USER_DATA) app.setPath('userData', process.env.SLEEPYNES_USER_DATA);

// Must happen before 'ready'.
registerAppScheme();
app.enableSandbox();

let win: BrowserWindow | null = null;

// Settings that act on the window or the OS rather than the UI.
function applyPreferences(s: Settings) {
  win?.webContents.setZoomFactor(s.uiScale);
  // Registering a login item only makes sense for the installed app (in development it would register electron.exe).
  if (app.isPackaged && app.getLoginItemSettings().openAtLogin !== s.startOnLogin) app.setLoginItemSettings({ openAtLogin: s.startOnLogin });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 680,
    minWidth: 900,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: '#2b2a31',
    title: APP_NAME,
    icon: DEV ? path.join(app.getAppPath(), 'src', 'renderer', 'public', 'icon.png') : path.join(RENDERER_DIR, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.webContents.on('did-finish-load', () => applyPreferences(settings.get()));
  win.once('ready-to-show', () => win?.show());
  // Also changes without the button: a double-click on the title bar, Win+Up, dragging to the top edge.
  win.on('maximize', () => win?.webContents.send('window:maximized', true));
  win.on('unmaximize', () => win?.webContents.send('window:maximized', false));
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(DEV ? DEV_ORIGIN : `${APP_ORIGIN}/index.html`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  hardenAllWebContents(DEV);
  const ipc = registerIpc({ getWindow: () => win, dev: DEV });
  settings.onChange(applyPreferences);

  // Opening the launcher again brings it back, including after its window was closed while the game or
  // a hosted server kept the app running in the background.
  app.on('second-instance', () => {
    if (!win) return createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  void app.whenReady().then(() => {
    registerAppProtocol(RENDERER_DIR);
    applySessionSecurity(DEV);
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (ipc.onAllWindowsClosed()) app.quit();
  });
  app.on('activate', () => {
    if (!win) createWindow();
  });
}
