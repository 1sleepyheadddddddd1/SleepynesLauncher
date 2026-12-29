import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import yazl from 'yazl';

// Drives the real built app (out/) in a throwaway data folder.
const appDir = path.resolve(__dirname, '..', '..');
// Everything the run writes lives under one temp folder that is removed afterwards. It's created in
// beforeAll, not at import time: Playwright also imports this file just to list the tests.
let runTemp: string;
let userData: string;
const shots = process.env.SLEEPYNES_SHOTS;
let app: ElectronApplication;
let page: Page;
const consoleProblems: string[] = [];
const pageErrors: string[] = [];

async function start() {
  app = await electron.launch({ args: [appDir], cwd: appDir, env: { ...process.env, SLEEPYNES_USER_DATA: userData } });
  page = await app.firstWindow();
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /Content Security Policy|Refused to/.test(msg.text())) consoleProblems.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  // Images (mod icons, news, favicons) must never fail silently.
  page.on('requestfailed', (req) => {
    if (req.resourceType() === 'image') failedImages.push(`${req.url()} ${req.failure()?.errorText}`);
  });
  await page.waitForSelector('.titlebar');
}
const failedImages: string[] = [];
const nav = (label: string) => page.getByRole('button', { name: label, exact: true }).first().click();
const shot = async (name: string) => {
  if (!shots) return;
  // Not page.screenshot: with an interface size above 100% that returns only the top left of the window.
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png, 'base64'));
};
const sendToPage = (channel: string, value: unknown) => app.evaluate(({ BrowserWindow }, [c, v]) => BrowserWindow.getAllWindows()[0]!.webContents.send(c as string, v), [channel, value]);

/** What sticks out of the window or the panel, or lies on top of something else. body hides its overflow, so boxes are compared. */
const layoutProblems = () =>
  page.evaluate(() => {
    const found: string[] = [];
    const name = (el: Element) => `${el.className || el.tagName} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').slice(0, 20)}"`;
    const main = document.querySelector('main.content')!;
    if (main.scrollWidth > main.clientWidth) found.push(`the panel scrolls ${main.scrollWidth - main.clientWidth}px sideways`);
    for (const parts of ['.titlebar button', 'nav.nav button', '.tab-slot button', '.picker, .bar-label > *, .bar-label:not(.running), .xp, .hotbar, .play-btn, .bottom-bar .btn:not(.bar-label .btn)']) {
      const shown = [...document.querySelectorAll(parts)].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.width > 0);
      for (const { el, r } of shown) if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) found.push(`${name(el)} is outside the window`);
      shown.forEach((a, i) => {
        for (const b of shown.slice(i + 1)) {
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
          if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) found.push(`${name(a.el)} overlaps ${name(b.el)}`);
        }
      });
    }
    return found;
  });

test.beforeAll(async () => {
  runTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'sleepynes-smoke-'));
  userData = path.join(runTemp, 'data');
  await start();
});
test.afterAll(async () => {
  await app?.close();
  fs.rmSync(runTemp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('loads from the app:// origin with a CSP and no console errors', async () => {
  expect(page.url()).toBe('app://launcher/index.html');
  expect(await page.title()).toBe('SleepynesLauncher');
  const csp = await page.evaluate(async () => (await fetch('app://launcher/index.html')).headers.get('content-security-policy'));
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toContain('unsafe');
});

test('renderer has no Node or Electron internals', async () => {
  const probe = await page.evaluate(() => ({
    require: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    ipcRenderer: 'ipcRenderer' in ((window as unknown as { launcher: object }).launcher ?? {}),
    apiKeys: Object.keys((window as unknown as { launcher: object }).launcher).length,
  }));
  expect(probe).toEqual({ require: 'undefined', process: 'undefined', ipcRenderer: false, apiKeys: probe.apiKeys });
  expect(probe.apiKeys).toBeGreaterThan(40);
});

test('privileged IPC rejects malformed and forbidden payloads', async () => {
  const results = await page.evaluate(async () => {
    const api = (window as unknown as { launcher: Record<string, (...a: unknown[]) => Promise<unknown>> }).launcher;
    const attempt = async (fn: () => Promise<unknown>) => fn().then(() => 'accepted', (e: Error) => `rejected: ${e.message}`);
    return {
      javaPath: await attempt(() => api.setSettings!({ javaPath: 'C:\\Windows\\System32\\cmd.exe' })),
      badMemory: await attempt(() => api.setSettings!({ memoryMb: -5 })),
      unknownKey: await attempt(() => api.setSettings!({ shell: 'cmd' })),
      profilesViaSettings: await attempt(() => api.setSettings!({ profiles: [] })),
      badProfileId: await attempt(() => api.selectProfile!('../../x')),
      unknownProfile: await attempt(() => api.deleteProfile!('ffffffffffff')),
      badName: await attempt(() => api.addOffline!('../../evil')),
      badId: await attempt(() => api.selectAccount!('nope')),
      goodName: await attempt(() => api.addOffline!('Smoke_Test')),
      goodSetting: await attempt(() => api.setSettings!({ hideOnLaunch: false })),
    };
  });
  for (const key of ['javaPath', 'badMemory', 'unknownKey', 'profilesViaSettings', 'badProfileId', 'unknownProfile', 'badName', 'badId'] as const) expect(results[key], key).toMatch(/^rejected/);
  expect(results.unknownProfile).toContain('no longer exists');
  expect(results.goodName).toBe('accepted');
  expect(results.goodSetting).toBe('accepted');
  // Internals must not leak through error messages.
  expect(JSON.stringify(results)).not.toMatch(/at \w+ \(|node_modules|\\Users\\/);
});

test('navigation away from the app and popups are blocked', async () => {
  await page.evaluate(() => {
    window.location.href = 'https://example.com/';
  });
  await page.waitForTimeout(500);
  expect(page.url()).toBe('app://launcher/index.html');
  expect(await page.evaluate(() => window.open('https://example.com/') === null)).toBe(true);
});

test('every tab and every settings section renders', async () => {
  await page.reload();
  await page.waitForSelector('.titlebar');
  for (const label of ['Profiles', 'Multiplayer', 'Mods', 'Console', 'Settings']) {
    await nav(label);
    await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible();
  }
  for (const section of ['General', 'Appearance', 'Minecraft', 'Mods', 'Performance', 'Accounts', 'Privacy', 'Security', 'Diagnostics', 'Updates']) {
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: section, exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: section })).toBeVisible();
  }
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Minecraft' }).click();
  await expect(page.getByText('Choose java.exe…')).toBeVisible();
  await shot('settings-minecraft');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Security' }).click();
  await expect(page.getByText('Encrypted sign-in storage')).toBeVisible();
  await shot('settings-security');

  await nav('Multiplayer');
  await page.getByRole('button', { name: 'Host a server' }).click();
  await expect(page.getByRole('checkbox', { name: /Make me operator/ })).not.toBeChecked(); // off by default (security review)
});

test('the menu is on the left and marks the current screen', async () => {
  const menu = page.getByRole('navigation', { name: 'Main menu' });
  await expect(menu.getByRole('button')).toHaveText(['Home', 'Profiles', 'Multiplayer', 'Mods', 'Console', 'Settings']);
  await nav('Profiles');
  await expect(menu.getByRole('button', { name: 'Profiles' })).toHaveAttribute('aria-current', 'page');
});

test('our own fonts load', async () => {
  const loaded = await page.evaluate(async () => [(await document.fonts.load('24px "Jersey 10"')).length, (await document.fonts.load('16px Chivo')).length]);
  expect(Math.min(...loaded)).toBeGreaterThan(0);
  // Their licence has to travel with them.
  for (const file of ['OFL-Chivo.txt', 'OFL-Jersey10.txt']) expect(await page.evaluate(async (f) => (await fetch(`app://launcher/licences/${f}`)).text(), file)).toContain('SIL Open Font License');
});

test('settings say this is unofficial, and the chosen accent has a tick', async () => {
  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  await nav('Settings');
  await sections.getByRole('button', { name: 'General' }).click();
  await expect(page.getByText('Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.', { exact: true })).toBeVisible();
  await sections.getByRole('button', { name: 'Appearance' }).click();
  const teal = page.getByRole('radio', { name: 'teal' });
  await teal.click();
  await expect(page.locator('.app')).toHaveAttribute('data-accent', 'teal');
  await expect(teal).toHaveAttribute('aria-checked', 'true');
  await expect(teal.locator('.swatch-tick')).toBeVisible();
  await expect(page.locator('.swatch-tick')).toHaveCount(1);
  await page.getByRole('radio', { name: 'violet' }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-accent', 'violet');
});

test('background is Blocks or Plain', async () => {
  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('button', { name: 'Plain', exact: true }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-bg', 'off');
  await page.getByRole('button', { name: 'Blocks', exact: true }).click();
  await expect(page.locator('.app')).toHaveAttribute('data-bg', 'static');
});

test('a dialog takes the focus, closes on Escape and gives the focus back', async () => {
  const chip = page.locator('.account-chip');
  await chip.click();
  await page.getByRole('button', { name: 'Add account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add account' });
  await expect(dialog).toBeVisible();
  const focusInside = () => dialog.evaluate((el) => el.contains(document.activeElement));
  expect(await focusInside()).toBe(true);
  // Tabbing never reaches the screen behind it.
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  }
  await shot('add-account');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(chip).toBeFocused();
});

test('profiles can be created, selected and deleted', async () => {
  await nav('Profiles');
  await page.getByRole('button', { name: 'New profile' }).click();
  await page.getByPlaceholder('e.g. PvP 1.21').fill('Smoke PvP');
  await page.getByRole('button', { name: 'Create' }).click();
  const card = page.locator('.profile-card', { hasText: 'Smoke PvP' });
  await expect(card).toHaveClass(/selected/);
  await expect(page.getByLabel('Profile settings').getByRole('textbox').first()).toHaveValue('Smoke PvP');
  await shot('profiles');

  // Home shows and switches the selected profile.
  await nav('Home');
  await expect(page.getByLabel('Installation profile')).toHaveValue(await page.getByLabel('Installation profile').inputValue());
  await expect(page.getByLabel('Installation profile').locator('option:checked')).toHaveText('Smoke PvP');

  await nav('Profiles');
  await card.getByTitle('Delete profile').click();
  await card.getByRole('button', { name: 'Delete?' }).click();
  await expect(page.locator('.profile-card', { hasText: 'Smoke PvP' })).toHaveCount(0);
  await expect(page.locator('.profile-card')).toHaveCount(1);
});

test('a very long profile name never pushes buttons away', async () => {
  const name = 'W'.repeat(32);
  await nav('Profiles');
  await page.getByRole('button', { name: 'New profile' }).click();
  await page.getByPlaceholder('e.g. PvP 1.21').fill(name);
  await page.getByRole('button', { name: 'Create' }).click();
  const card = page.locator('.profile-card', { hasText: name });
  await expect(card).toHaveClass(/selected/);
  const fits = await card.evaluate((el) => {
    const list = el.closest('.profile-list')!.getBoundingClientRect();
    const button = el.querySelector('[title="Delete profile"]')!.getBoundingClientRect();
    const main = document.querySelector('main.content')!;
    return { inList: button.left >= list.left && button.right <= list.right, sideways: main.scrollWidth - main.clientWidth };
  });
  expect(fits).toEqual({ inList: true, sideways: 0 });

  await nav('Home');
  const boxes = await page.evaluate(() => [document.querySelector('[aria-label="Installation profile"]')!, document.querySelector('.hotbar')!, document.querySelector('.play-btn')!].map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  const [picker, hotbar, play] = boxes as [DOMRect, DOMRect, DOMRect];
  for (const other of [hotbar, play]) expect(picker.right <= other.left || picker.bottom <= other.top).toBe(true);

  await nav('Profiles');
  await card.getByTitle('Delete profile').click();
  await card.getByRole('button', { name: 'Delete?' }).click();
  await expect(card).toHaveCount(0);
});

test('profile editor offers every loader, a game folder and the JVM preset', async () => {
  await nav('Profiles');
  const editor = page.getByLabel('Profile settings');
  const loaders = editor.getByRole('radiogroup', { name: 'Mod loader' }).getByRole('radio');
  await expect(loaders).toHaveText(['Vanilla', 'Fabric', 'Forge', 'NeoForge']);
  await expect(editor.getByText(/Managed by the launcher \(instances\\/)).toBeVisible();
  await editor.getByLabel('JVM tuning').selectOption('performance');
  await expect(editor.getByLabel('JVM tuning')).toHaveValue('performance');
  await editor.getByLabel('JVM tuning').selectOption('default');
  // The folder can only come from the main-process dialog: the IPC refuses paths from the page.
  const viaIpc = await page.evaluate(() =>
    (window as unknown as { launcher: Record<string, (...a: unknown[]) => Promise<unknown>> }).launcher.updateProfile!('default0', { gameDir: 'C:\\Windows' }).then(
      () => 'accepted',
      () => 'rejected',
    ),
  );
  expect(viaIpc).toBe('rejected');

  await nav('Multiplayer');
  await page.getByRole('button', { name: 'Host a server' }).click();
  await expect(page.getByRole('checkbox', { name: /Online mode/ })).not.toBeChecked();
});

test('starting shows progress on Home and Cancel stops it cleanly', async () => {
  await nav('Home');
  const play = page.locator('.play-btn');
  await expect(play).toHaveText('Play');
  await expect(play).toBeEnabled({ timeout: 15_000 });
  await play.click();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await expect(page.getByLabel('Installation profile')).toBeDisabled();
  await expect(page.locator('.home-bar [role="status"]')).toHaveText(/\w/); // each step is read out
  await shot('home-starting');
  await play.click(); // now Cancel
  await expect(play).toHaveText('Play', { timeout: 15_000 });
  await expect(page.locator('.notice.error')).toHaveCount(0);
});

test('joining from Multiplayer brings the player to Home', async () => {
  await nav('Multiplayer');
  await page.getByPlaceholder('Address', { exact: true }).fill('127.0.0.1:1');
  await page.getByRole('button', { name: 'Join', exact: true }).last().click();
  await expect(page.getByRole('progressbar')).toBeVisible();
  await page.locator('.play-btn').click();
  await expect(page.locator('.play-btn')).toHaveText('Play', { timeout: 15_000 });
});

test('an unreachable server with a very long name keeps its buttons inside its row', async () => {
  const name = 'M'.repeat(64);
  const row = page.locator('.server-card', { hasText: name });
  const outside = () =>
    row.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.querySelectorAll('button')].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.left < box.left || r.right > box.right || r.top < box.top || r.bottom > box.bottom;
      }).length;
    });

  await nav('Multiplayer');
  await page.getByPlaceholder("Friend's world").fill(name);
  await page.getByPlaceholder('192.168.1.20 or play.example.com').fill('127.0.0.1:1');
  await page.getByRole('button', { name: 'Save server' }).click();
  await expect(row).toContainText("Can't be reached", { timeout: 15_000 });
  for (const button of ['Join', 'Retry', 'Remove server']) await expect(row.getByRole('button', { name: button, exact: true })).toBeVisible();
  expect(await outside()).toBe(0);

  await nav('Home');
  await expect(row).toContainText("Can't be reached", { timeout: 15_000 });
  await expect(row.getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(await outside()).toBe(0);

  await nav('Multiplayer');
  await row.getByRole('button', { name: 'Remove server' }).click();
  await expect(row).toHaveCount(0);
});

test('Home keeps a usable Play button in a small window', async () => {
  await nav('Home');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 560));
  for (const zoom of [1, 1.05]) {
    await app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(z), zoom);
    await page.waitForTimeout(250); // let the resize and zoom settle before measuring
    const [play, hotbar] = await page.evaluate(() => ['.play-btn', '.hotbar'].map((s) => document.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect));
    expect(play!.width).toBeGreaterThanOrEqual(150);
    expect(hotbar!.right, `hotbar and Play apart at zoom ${zoom}`).toBeLessThan(play!.left - 8);
  }
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.webContents.setZoomFactor(1);
    win.setContentSize(1100, 680);
  });
});

test('a failed launch says why, wraps long text and can be closed', async () => {
  await nav('Home');
  const reason = `Could not download ${'x'.repeat(400)} `.repeat(6);
  await app.evaluate(({ ipcMain }, message) => {
    ipcMain.removeHandler('game:launch');
    ipcMain.handle('game:launch', () => Promise.reject(new Error(message)));
  }, reason);
  await page.locator('.play-btn').click();
  const notice = page.locator('.notice.error');
  await expect(notice).toContainText("Minecraft didn't start");
  await expect(notice.getByRole('button')).toHaveText(['Retry', 'Diagnose', 'Console', '']);
  await shot('home-failed');
  const box = await notice.evaluate((el) => {
    const text = el.querySelector('.failure-text')!;
    return { sideways: document.querySelector('main.content')!.scrollWidth > document.querySelector('main.content')!.clientWidth, height: text.getBoundingClientRect().height, scrolls: text.scrollHeight > text.clientHeight };
  });
  expect(box.sideways).toBe(false);
  expect(box.height).toBeLessThanOrEqual(120);
  expect(box.scrolls).toBe(true);
  await notice.getByRole('button', { name: 'Close message' }).click();
  await expect(notice).toHaveCount(0);
});

test('mods can be filtered by category and rows stay inside the panel (live Modrinth)', async () => {
  await nav('Mods');
  const category = page.getByLabel('Category');
  await expect(category.locator('option').first()).toHaveText('All categories');
  await expect(category.locator('option').nth(1)).toBeAttached({ timeout: 15_000 });
  await category.selectOption({ index: 1 });
  const card = page.locator('.mod-card').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  const outside = await card.evaluate((el) => {
    const panel = document.querySelector('main.content')!.getBoundingClientRect();
    return [el.querySelector('.slot')!, el.lastElementChild!].filter((part) => {
      const r = part.getBoundingClientRect();
      return r.left < panel.left || r.right > panel.right;
    }).length;
  });
  expect(outside).toBe(0);
  await category.selectOption({ index: 0 });
});

test('mod browser: search, details, reviewed install, toggle, remove and undo (live Modrinth)', async () => {
  test.setTimeout(180_000);
  await nav('Mods');
  await expect(page.locator('.mod-card').first()).toBeVisible({ timeout: 30_000 });

  // Details: compatibility is confirmed from the project's own version list.
  await page.locator('.mod-card').first().click();
  await expect(page.locator('.project-modal .compat.ok')).toBeVisible({ timeout: 30_000 });
  await shot('mod-details');
  await page.keyboard.press('Escape');

  // Install the first result whose plan has no blockers, through the review dialog.
  const candidates = page.locator('.mod-card').filter({ has: page.getByRole('button', { name: 'Install', exact: true }) });
  const review = page.getByRole('dialog', { name: 'Review mod changes' });
  let title: string | null = null;
  for (let i = 0; i < 6 && !title; i++) {
    const card = candidates.nth(i);
    const name = await card.getAttribute('aria-label');
    await card.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(review.locator('.plan-items li, .banner.error').first()).toBeVisible({ timeout: 45_000 });
    if ((await review.locator('.banner.error').count()) === 0) title = name;
    else await review.locator('.plan-actions').getByRole('button', { name: 'Close' }).click();
  }
  expect(title, 'a compatible mod to install').toBeTruthy();
  await expect(review.getByText(/Java programs that run with your permissions/)).toBeVisible();
  await shot('mod-review');
  await review.getByRole('button', { name: /^Install/ }).click();
  await expect(review).toHaveCount(0, { timeout: 90_000 });

  await page.getByRole('button', { name: /^Installed/ }).click();
  const row = page.locator('.installed-row', { hasText: title! }).first();
  await expect(row).toBeVisible();
  await shot('mods-installed');

  // Disable, then undo from History.
  await row.getByRole('switch').click();
  await expect(row).toHaveClass(/disabled/);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.locator('.installed-row').first()).toContainText(`Disabled ${title}`);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: /^Installed/ }).click();
  await expect(page.locator('.installed-row', { hasText: title! }).first()).not.toHaveClass(/disabled/);

  // Remove, then undo brings the same mod back.
  const again = page.locator('.installed-row', { hasText: title! }).first();
  await again.locator('.icon-btn.danger').click();
  await again.getByRole('button', { name: /Remove/ }).click();
  await expect(page.locator('.installed-row .mod-name', { hasText: title! })).toHaveCount(0);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: /^Installed/ }).click();
  await expect(page.locator('.installed-row', { hasText: title! }).first()).toBeVisible();
});

async function writeZip(file: string, entries: Record<string, string>) {
  const zip = new yazl.ZipFile();
  for (const [name, text] of Object.entries(entries)) zip.addBuffer(Buffer.from(text), name);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const c of zip.outputStream) chunks.push(c as Buffer);
  fs.writeFileSync(file, Buffer.concat(chunks));
}
// Native file dialogs can't be clicked by Playwright; replace them inside the running main process.
const mockOpenDialog = (file: string) =>
  app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as unknown as typeof dialog.showOpenDialog;
  }, file);
const mockSaveDialog = (file: string) =>
  app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: f })) as unknown as typeof dialog.showSaveDialog;
  }, file);

test('own jars, mod list export/import and a real .mrpack modpack', async () => {
  test.setTimeout(240_000);
  const files = fs.mkdtempSync(path.join(runTemp, 'stage6-'));

  // 1. Import a jar from disk: reviewed, unrecognised by Modrinth, missing dependency reported.
  const jarPath = path.join(files, 'smoke-mod-1.0.jar');
  await writeZip(jarPath, { 'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: 'smoke_mod', name: 'Smoke Mod', version: '1.0', depends: { some_missing_lib: '*' } }) });
  await nav('Mods');
  await page.getByRole('button', { name: /^Installed/ }).click();
  await mockOpenDialog(jarPath);
  await page.getByRole('button', { name: 'Import jar…' }).click();
  const jarDialog = page.getByRole('dialog', { name: 'Review mod import' });
  await expect(jarDialog.getByText('Not recognised')).toBeVisible({ timeout: 20_000 });
  await expect(jarDialog.getByText(/some_missing_lib/)).toBeVisible();
  await shot('import-jar');
  await jarDialog.getByRole('button', { name: 'Import mod' }).click();
  await expect(jarDialog).toHaveCount(0);
  await expect(page.locator('.installed-row', { hasText: 'smoke-mod-1.0.jar' })).toBeVisible();

  // 2. Export the mod list through the save dialog.
  const listPath = path.join(files, 'list.json');
  await mockSaveDialog(listPath);
  await page.getByRole('button', { name: 'Export mod list' }).click();
  await expect(page.getByText('Saved list.json')).toBeVisible();
  const list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  expect(list.format).toBe('sleepynes-mod-list');
  expect(list.manual).toContain('smoke-mod-1.0.jar');
  expect(list.mods.length).toBeGreaterThan(0); // the mod installed by the browser test

  // 3. Importing the same list onto the same profile has nothing to install.
  await mockOpenDialog(listPath);
  await page.getByRole('button', { name: 'Import mod list…' }).click();
  const review = page.getByRole('dialog', { name: 'Review mod changes' });
  await expect(review.getByText(/already up to date/)).toBeVisible({ timeout: 30_000 });
  await expect(review.getByText(/hand-added jar/)).toBeVisible();
  await review.locator('.plan-actions').getByRole('button', { name: 'Close' }).click();

  // 4. A .mrpack built from a real Modrinth file (AppleSkin for 1.21.1) installs as a new profile.
  const version = await (await fetch('https://api.modrinth.com/v2/version/b5ZiCjAr', { headers: { 'User-Agent': 'SleepynesLauncher-Tests' } })).json();
  const file = version.files.find((f: { primary: boolean }) => f.primary) ?? version.files[0];
  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '1.0',
    name: 'Smoke Pack',
    summary: 'Test pack',
    files: [{ path: `mods/${file.filename}`, hashes: { sha1: file.hashes.sha1, sha512: file.hashes.sha512 }, env: { client: 'required', server: 'required' }, downloads: [file.url], fileSize: file.size }],
    dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.9' },
  };
  const packPath = path.join(files, 'smoke.mrpack');
  await writeZip(packPath, { 'modrinth.index.json': JSON.stringify(index), 'overrides/config/smoke-pack.txt': 'from the pack' });
  await nav('Profiles');
  await mockOpenDialog(packPath);
  await page.getByRole('button', { name: 'Import modpack (.mrpack)…' }).click();
  const packDialog = page.getByRole('dialog', { name: 'Review modpack' });
  await expect(packDialog.getByText(/Minecraft 1\.21\.1, Fabric 0\.16\.9/)).toBeVisible();
  await shot('import-modpack');
  await packDialog.getByRole('button', { name: /^Install modpack/ }).click();
  await expect(packDialog).toHaveCount(0, { timeout: 90_000 });
  await expect(page.locator('.profile-card.selected')).toContainText('Smoke Pack');

  const instances = path.join(userData, 'minecraft', 'instances');
  const packDirs = fs.readdirSync(instances).filter((d) => fs.existsSync(path.join(instances, d, 'config', 'smoke-pack.txt')));
  expect(packDirs).toHaveLength(1);
  expect(fs.existsSync(path.join(instances, packDirs[0]!, 'mods', file.filename))).toBe(true);

  // The Modrinth-hosted file is recognised, so it shows as a managed mod with update checks.
  await nav('Mods');
  await page.getByRole('button', { name: /^Installed/ }).click();
  await expect(page.locator('.installed-row', { hasText: 'AppleSkin' })).toBeVisible({ timeout: 20_000 });
});

test('diagnostics: profile check finds a real problem, a reviewed fix applies, reports are redacted', async () => {
  // The Default profile holds the test jar from the Stage 6 test, which requires a mod that doesn't exist.
  await page.evaluate(() => (window as unknown as { launcher: Record<string, (...a: unknown[]) => Promise<unknown>> }).launcher.selectProfile!('default0'));
  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Diagnostics' }).click();
  await page.getByRole('button', { name: 'Run check' }).click();
  const modal = page.getByRole('dialog', { name: 'Diagnosis' });
  const finding = modal.locator('.finding', { hasText: 'needs some_missing_lib' });
  await expect(finding).toBeVisible({ timeout: 20_000 });
  await shot('diagnosis-check');

  await finding.getByRole('button', { name: /^Disable smoke-mod-1\.0\.jar/ }).click();
  await expect(modal.getByRole('alertdialog', { name: 'Confirm fix' })).toContainText('.disabled');
  await modal.getByRole('button', { name: 'Apply this fix' }).click();
  await expect(finding.getByText('✓ Disable smoke-mod-1.0.jar')).toBeVisible();
  await modal.locator('.plan-actions').getByRole('button', { name: 'Close' }).click();

  // The last launch (cancelled in an earlier test) can be diagnosed too, and its report hides local paths.
  await page.getByRole('button', { name: 'Diagnose', exact: true }).click();
  await expect(modal.locator('h2')).not.toHaveText('Reading the logs…', { timeout: 20_000 });
  await modal.getByText('Diagnostic report (preview)').click();
  const report = await modal.locator('.report-text').textContent();
  expect(report).toContain('SleepynesLauncher diagnostic report');
  expect(report).not.toContain(os.homedir());
  await modal.locator('.plan-actions').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.launch-history li').first()).toBeVisible();
});

test('retrying a launch from Bedrock goes to Java, where its progress and errors are', async () => {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('diagnostics:analyzeLast');
    ipcMain.handle('diagnostics:analyzeLast', () => ({
      id: 'x', kind: 'crash', createdAt: Date.now(), profileName: 'Default', gameVersion: '1.21.1', loader: 'fabric', exitCode: 1, findings: [], sinceLastWorking: null, consecutiveFailures: 1, report: '',
    }));
  });
  await page.getByRole('radio', { name: 'Bedrock' }).click();
  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Diagnostics' }).click();
  await page.getByRole('button', { name: 'Diagnose', exact: true }).click();
  await page.getByRole('button', { name: 'Retry launch' }).click();
  await expect(page.locator('.notice.error')).toContainText("Minecraft didn't start");
  await expect(page.getByRole('radio', { name: 'Java' })).toBeChecked();
  await page.getByRole('button', { name: 'Close message' }).click();
});

test('a running game cannot be launched again, so no false failure shows up afterwards', async () => {
  await sendToPage('game:state', 'running');
  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Diagnostics' }).click();
  await page.getByRole('button', { name: 'Diagnose', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Diagnosis' });
  await expect(dialog.locator('.plan-actions').getByRole('button', { name: 'Close' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Retry launch' })).toHaveCount(0);
  await sendToPage('game:state', 'idle');
  await expect(dialog.getByRole('button', { name: 'Retry launch' })).toBeVisible();
  await dialog.locator('.plan-actions').getByRole('button', { name: 'Close' }).click();
});

test('home shows real Mojang news and opens an article as text', async () => {
  await nav('Home');
  const firstCard = page.locator('.news-card').first();
  await expect(firstCard).toBeVisible({ timeout: 15_000 });
  // Wait until news thumbnails and mod icons have actually decoded, not just been inserted.
  await expect
    .poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.news-card img, .hotbar img')].every((i) => i.complete && i.naturalWidth > 0)), { timeout: 15_000 })
    .toBe(true);
  await shot('home');
  await firstCard.click();
  const dialog = page.getByRole('dialog', { name: 'Patch notes' });
  await expect(dialog.locator('.news-body p').first()).toBeVisible({ timeout: 15_000 });
  expect(await dialog.locator('.news-body script, .news-body iframe, .news-body a').count()).toBe(0);
  await shot('news');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test("Bedrock's Home has its own menu, the big button and no hotbar", async () => {
  await page.getByRole('radio', { name: 'Bedrock' }).click();
  await expect(page.getByRole('navigation', { name: 'Main menu' }).getByRole('button')).toHaveText(['Home', 'Worlds & packs', 'Multiplayer', 'Settings']);
  await expect(page.locator('.play-btn')).toHaveText(/^(Play|Opening|Playing|Get Minecraft)$/, { timeout: 30_000 });
  await expect(page.locator('.hotbar')).toHaveCount(0);
  await expect(page.getByText('How Bedrock works here')).toBeVisible();
  await page.getByRole('radio', { name: 'Java' }).click();
});

test('the console is one dark slot, and Worlds & packs has its three tabs', async () => {
  await nav('Console');
  const slot = page.locator('pre.console');
  await expect(slot).toHaveCSS('background-color', 'rgb(28, 27, 32)');
  await expect(slot).toHaveCSS('font-size', '13px');
  for (const button of ['Copy', 'Clear']) await expect(page.locator('main.content').getByRole('button', { name: button })).toBeVisible();

  await page.getByRole('radio', { name: 'Bedrock' }).click();
  await nav('Worlds & packs');
  await expect(page.getByRole('group', { name: 'Content type' }).getByRole('button')).toHaveText([/^Worlds/, /^Resource packs/, /^Behaviour packs/]);
  await page.getByRole('radio', { name: 'Java' }).click();
});

test('bedrock edition: switch, real content listing, live UDP server ping, guarded IPC', async () => {
  await page.getByRole('radio', { name: 'Bedrock' }).click();
  const navBar = page.locator('nav.nav');
  await expect(navBar.getByRole('button', { name: 'Worlds & packs' })).toBeVisible();
  await expect(navBar.getByRole('button', { name: 'Mods', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Minecraft for Windows' })).toBeVisible();
  // Detection finishes either way: installed (Play) or not (Store). The button is never clicked here.
  await expect(page.locator('.play-btn')).not.toHaveText('Checking', { timeout: 20_000 });
  await shot('bedrock-home');

  await nav('Worlds & packs');
  await expect(page.getByRole('heading', { level: 1, name: 'Worlds & packs' })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0, { timeout: 15_000 });
  await shot('bedrock-worlds');

  await nav('Multiplayer');
  await page.getByPlaceholder('play.example.com or 192.168.1.20:19132').fill('mco.lbsg.net');
  await page.getByRole('button', { name: 'Save server' }).click();
  await expect(page.locator('.server-card .players')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Host a server' }).click();
  await expect(page.getByRole('button', { name: 'Start server' })).toBeDisabled(); // EULA not accepted
  await shot('bedrock-multiplayer');

  const results = await page.evaluate(async () => {
    const api = (window as unknown as { launcher: Record<string, (...a: unknown[]) => Promise<unknown>> }).launcher;
    const attempt = async (fn: () => Promise<unknown>) => fn().then(() => 'accepted', (e: Error) => `rejected: ${e.message}`);
    return {
      folderTraversal: await attempt(() => api.openBedrockFolder!('../../Windows')),
      badReview: await attempt(() => api.confirmBedrockImport!('../x', 0)),
      expiredReview: await attempt(() => api.confirmBedrockImport!('0123456789abcdef', 0)),
      badWorld: await attempt(() => api.exportBedrockWorld!('C:\\Windows')),
      lowPort: await attempt(() => api.setSettings!({ bedrockHost: { port: 80, serverName: 'x', maxPlayers: 5, gamemode: 'survival', difficulty: 'easy', allowCheats: false, allowlist: [], eulaAccepted: true } })),
      badEdition: await attempt(() => api.setSettings!({ edition: 'console' })),
      badJoin: await attempt(() => api.joinBedrock!('evil host&x=1')),
      startWithoutEula: await attempt(() => api.startBedrockHost!()),
    };
  });
  for (const [key, value] of Object.entries(results)) expect(value, key).toMatch(/^rejected/);
  expect(results.startWithoutEula).toContain('EULA');
  expect(JSON.stringify(results)).not.toMatch(/at \w+ \(|node_modules|\\Users\\/);

  await page.getByRole('radio', { name: 'Java' }).click();
  await expect(navBar.getByRole('button', { name: 'Mods', exact: true })).toBeVisible();
});

test('window buttons stay visible and clickable at every size, zoom and edition', async () => {
  const problems: string[] = [];
  for (const edition of ['Java', 'Bedrock'] as const) {
    await page.getByRole('radio', { name: edition }).click();
    for (const zoom of [1, 1.25]) {
      for (const width of [900, 1100, 1400]) {
        await app.evaluate(({ BrowserWindow }, [w, z]) => {
          const win = BrowserWindow.getAllWindows()[0]!;
          win.setContentSize(w!, 680);
          win.webContents.setZoomFactor(z!);
        }, [width, zoom]);
        await page.waitForTimeout(250); // let the resize and zoom settle before measuring
        const layout = await page.evaluate(() => {
          const hit = (el: Element | null) => {
            if (!el) return 'missing';
            const r = el.getBoundingClientRect();
            if (r.right > window.innerWidth + 0.5 || r.width < 10) return `off-screen (right ${Math.round(r.right)} > ${window.innerWidth})`;
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return top === el || el.contains(top) ? 'ok' : `covered by ${top?.className}`;
          };
          const nav = document.querySelector('nav.nav')!;
          return {
            close: hit(document.querySelector('.window-controls .close')),
            minimize: hit(document.querySelector('.window-controls button')),
            tabsFit: nav.scrollWidth <= nav.clientWidth + 1 && nav.scrollHeight <= nav.clientHeight + 1,
          };
        });
        const where = `${edition} ${width}px zoom ${zoom}`;
        if (layout.close !== 'ok') problems.push(`${where}: close ${layout.close}`);
        if (layout.minimize !== 'ok') problems.push(`${where}: minimize ${layout.minimize}`);
        if (!layout.tabsFit) problems.push(`${where}: the menu overflows`);
        if (zoom === 1 && width === 900) await shot(`titlebar-${edition.toLowerCase()}-900`);
      }
    }
  }
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(1100, 680);
    win.webContents.setZoomFactor(1);
  });
  await page.getByRole('radio', { name: 'Java' }).click();
  expect(problems).toEqual([]);
});

for (const scale of [1, 1.25] as const)
  test(`every screen fits a 900 x 560 window at ${scale * 100}%, also with very long names`, async () => {
    const call = (fn: string, ...args: unknown[]) => page.evaluate(([f, a]) => (window as unknown as { launcher: Record<string, (...x: unknown[]) => Promise<unknown>> }).launcher[f as string]!(...(a as unknown[])), [fn, args] as const);
    const resize = (width: number, height: number) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!), [width, height]);
    const longServer = { name: 'M'.repeat(64), address: '127.0.0.1:1' };
    const longProfile = 'W'.repeat(32);
    const before = (await call('getSettings')) as { servers: unknown[]; selectedProfile: string; profiles: { id: string; gameVersion: string | null }[] };
    const { gameVersion } = before.profiles.find((p) => p.id === before.selectedProfile)!;
    await call('createProfile', { name: longProfile, gameVersion, loader: 'fabric' }); // Fabric, so Mods shows its lists
    await call('setSettings', { servers: [longServer], uiScale: scale });
    await page.reload();
    await page.waitForSelector('.titlebar');
    await resize(900, 560);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(Math.ceil(900 / scale));

    const problems: string[] = [];
    const check = async (where: string) => {
      await page.waitForTimeout(100);
      problems.push(...(await layoutProblems()).map((p) => `${where}: ${p}`));
      await shot(`small-${scale}-${where}`);
    };
    const screens = { Java: ['Home', 'Profiles', 'Multiplayer', 'Mods', 'Console', 'Settings'], Bedrock: ['Home', 'Worlds & packs', 'Multiplayer', 'Settings'] };
    for (const [edition, label] of Object.entries(screens).flatMap(([e, labels]) => labels.map((l) => [e, l] as const))) {
      await page.getByRole('radio', { name: edition }).click();
      await page.locator('nav.nav').getByRole('button', { name: label, exact: true }).click();
      await check(`${edition} ${label}`);
      const tabs = page.locator('.tab-slot button');
      for (let i = 1; i < (await tabs.count()); i++) {
        await tabs.nth(i).click();
        await check(`${edition} ${label} tab ${i + 1}`);
      }
    }
    await page.getByRole('radio', { name: 'Java' }).click();
    await page.locator('nav.nav').getByRole('button', { name: 'Home', exact: true }).click();
    for (const state of ['preparing', 'starting', 'running', 'idle']) {
      await sendToPage('game:state', state);
      await check(`Home while ${state}`);
    }

    await call('setSettings', { servers: before.servers, uiScale: 1 });
    await resize(1100, 680);
    await page.reload();
    await page.waitForSelector('.titlebar');
    await nav('Profiles');
    const card = page.locator('.profile-card', { hasText: longProfile });
    await card.getByTitle('Delete profile').click();
    await card.getByRole('button', { name: 'Delete?' }).click();
    await expect(card).toHaveCount(0);
    expect(problems).toEqual([]);
  });

test('the current tab opens into the panel without a line under it, at every interface size', async () => {
  await nav('Mods');
  for (const zoom of [0.9, 1, 1.1, 1.25]) {
    await app.evaluate(({ BrowserWindow }, z) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(z), zoom);
    await page.waitForTimeout(300);
    const tab = await page.evaluate(() => {
      const r = document.querySelector('.tab-slot [aria-pressed="true"]')!.getBoundingClientRect();
      return { x: (r.left + 7) / innerWidth, top: (r.bottom - 8) / innerHeight, bottom: (r.bottom + 6) / innerHeight };
    });
    const colours = await app.evaluate(async ({ BrowserWindow }, t) => {
      const image = await BrowserWindow.getAllWindows()[0]!.webContents.capturePage();
      const bytes = image.toBitmap();
      const width = image.getSize().width;
      const height = bytes.length / 4 / width;
      const seen = new Set<string>();
      for (let y = Math.ceil(t.top * height); y < Math.floor(t.bottom * height); y++) {
        const at = (y * width + Math.round(t.x * width)) * 4;
        seen.add([bytes[at + 2], bytes[at + 1], bytes[at]].join(','));
      }
      return [...seen];
    }, tab);
    expect(colours, `at ${zoom * 100}%`).toEqual(['198,198,198']);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
});

test('the selected account is as readable as the rest', async () => {
  await page.evaluate(() => (window as unknown as { launcher: { addOffline(n: string): Promise<unknown> } }).launcher.addOffline('Smoke_Test'));
  await page.reload();
  await page.locator('.titlebar').getByRole('button', { name: 'Account: Smoke_Test' }).click();
  const kind = page.locator('.dropdown-row.selected').getByText('Offline');
  await expect(kind).toHaveCSS('color', 'rgb(42, 42, 42)');
  await expect(kind).toHaveCSS('font-size', '14px');
  await page.keyboard.press('Escape');
});

test('appearance settings persist across a restart and are applied', async () => {
  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('radio', { name: 'teal' }).click();
  await page.getByRole('button', { name: '110%' }).click();
  await page.getByRole('button', { name: 'Blocks', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'General' }).click();
  await page.getByLabel('Startup tab').selectOption('profiles');

  await app.close();
  await start();
  await expect(page.getByRole('heading', { level: 1, name: 'Profiles' })).toBeVisible(); // startup tab
  await expect(page.locator('.app')).toHaveAttribute('data-accent', 'teal');
  await expect(page.locator('.app')).toHaveAttribute('data-bg', 'static');
  const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor());
  expect(zoom).toBeCloseTo(1.1);
  await shot('teal');

  expect(pageErrors).toEqual([]);
  expect(failedImages).toEqual([]);
  expect(consoleProblems.filter((m) => !/Failed to load resource|ERR_INTERNET|net::/.test(m))).toEqual([]);
});

test('updates: players are told in the title bar, also in the portable version', async () => {
  const send = (over: object) =>
    app.evaluate(({ BrowserWindow }, status) => BrowserWindow.getAllWindows()[0]!.webContents.send('updates:status', status), {
      state: 'available', current: '1.1.2', latest: { version: '9.9.9', notes: '', releasedAt: '2026-12-22T00:00:00.000Z', size: 122_000_000 }, portable: false, hasDownloadPage: true, lastChecked: Date.now(), error: null, ...over,
    });
  const titlebar = page.locator('.titlebar');

  await send({ state: 'ready' });
  await expect(titlebar.getByRole('button', { name: 'Restart to update' })).toBeVisible();
  await send({ state: 'downloading' });
  await expect(titlebar.locator('.update-pill')).toHaveCount(0);
  // The portable .exe can't replace itself, so its button leads to the download page.
  await send({ portable: true });
  await expect(titlebar.getByRole('button', { name: 'Update available' })).toBeVisible();
  await shot('update-portable');
  await send({ portable: true, hasDownloadPage: false });
  await expect(titlebar.locator('.update-pill')).toHaveCount(0);

  await nav('Settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Updates' }).click();
  await send({ state: 'error', error: 'The download was damaged, so it was deleted. Try again later.' });
  await expect(page.getByText('The last update attempt failed.')).toBeVisible();
  await expect(page.getByText('The download was damaged')).toBeVisible();
  await send({ state: 'disabled', latest: null });
});

test('the minimize and close buttons work and closing quits the app', async () => {
  await page.locator('.window-controls button[aria-label="Minimize"]').click();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized())).toBe(true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.restore());

  const proc = app.process();
  const exited = new Promise<number | null>((resolve) => proc.once('exit', (code) => resolve(code)));
  await page.locator('.window-controls .close').click();
  expect(await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running'), 10_000))])).toBe(0);
});
