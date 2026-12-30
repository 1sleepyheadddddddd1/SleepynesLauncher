import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

// The built app with a fixed version list, so nothing here needs the network.
const appDir = path.resolve(__dirname, '..', '..');
const shots = process.env.SLEEPYNES_SHOTS;
let userData: string;
let app: ElectronApplication;
let page: Page;
const shot = async (name: string) => void (shots && (await page.screenshot({ path: path.join(shots, `${name}.png`) })));
interface StoredSettings {
  selectedProfile: string;
  profiles: { id: string; name: string; gameVersion: string | null; loader: string }[];
}
const getSettings = () => page.evaluate(() => (window as unknown as { launcher: { getSettings(): Promise<unknown> } }).launcher.getSettings()) as Promise<StoredSettings>;
const selected = async () => {
  const s = await getSettings();
  return s.profiles.find((p) => p.id === s.selectedProfile)!;
};

/** Answers the page's requests for versions and loaders; `fail` acts as if there were no connection. */
async function serveVersions(fail = false) {
  await app.evaluate(({ ipcMain }, failing) => {
    for (const channel of ['versions:list', 'loaders:availability']) ipcMain.removeHandler(channel);
    ipcMain.handle('versions:list', () => {
      if (failing) throw new Error('No internet connection');
      return { latest: '1.21.4', versions: ['1.21.4', '1.20.1', '1.16.5'].map((id) => ({ id, fabric: true })) };
    });
    ipcMain.handle('loaders:availability', () => ({ fabric: true, forge: null, neoforge: null }));
  }, fail);
}

test.beforeEach(async () => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sleepynes-window-'));
  const profile = { name: 'Survival', gameVersion: '1.21.4', loader: 'fabric', mods: {}, memoryMb: null, jvmPreset: 'default', gameDir: null, createdAt: 1 };
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({
      schemaVersion: 3,
      profiles: [
        { ...profile, id: 'aaaaaaaa', folder: 'aaaaaaaa', lastPlayed: 1 },
        { ...profile, id: 'bbbbbbbb', folder: 'bbbbbbbb', name: 'Unplayed', lastPlayed: null },
      ],
      selectedProfile: 'aaaaaaaa',
    }),
  );
  app = await electron.launch({ args: [appDir], cwd: appDir, env: { ...process.env, SLEEPYNES_USER_DATA: userData } });
  page = await app.firstWindow();
  await serveVersions();
  await page.reload();
  await page.waitForSelector('.titlebar');
});
test.afterEach(async () => {
  await app.close();
  fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const versionPicker = () => page.getByLabel('Minecraft version', { exact: true });
const warning = () => page.getByRole('dialog', { name: 'Switch to an older version' });

test('an older version asks first when the profile was played, and Cancel keeps everything', async () => {
  await versionPicker().selectOption('1.16.5');
  await expect(warning()).toContainText('1.21.4');
  await shot('older-version');
  await warning().getByRole('button', { name: 'Cancel' }).click();
  await expect(warning()).toHaveCount(0);
  await expect(versionPicker()).toHaveValue('1.21.4');
  expect((await selected()).gameVersion).toBe('1.21.4');
});

test('an older version can go into a new profile, which leaves the played one alone', async () => {
  await versionPicker().selectOption('1.16.5');
  await warning().getByRole('button', { name: 'Create new profile' }).click();
  await expect(warning()).toHaveCount(0);
  await expect.poll(async () => (await selected()).name).toBe('Survival 1.16.5');
  expect(await selected()).toMatchObject({ gameVersion: '1.16.5', loader: 'fabric' });
  expect((await getSettings()).profiles.find((p) => p.id === 'aaaaaaaa')!.gameVersion).toBe('1.21.4');
});

test('the player can still switch the same profile, also from Profiles', async () => {
  await page.getByRole('navigation').getByRole('button', { name: 'Profiles' }).click();
  await page.getByLabel('Profile settings').getByLabel('Minecraft version').selectOption('1.20.1');
  await warning().getByRole('button', { name: 'Switch anyway' }).click();
  await expect.poll(async () => (await selected()).gameVersion).toBe('1.20.1');
  expect((await selected()).id).toBe('aaaaaaaa');
});

test('a profile that was never played switches without a question', async () => {
  await page.getByLabel('Installation profile').selectOption('bbbbbbbb');
  await versionPicker().selectOption('1.16.5');
  await expect.poll(async () => (await selected()).gameVersion).toBe('1.16.5');
  await expect(warning()).toHaveCount(0);
});

test('a version list that failed to load can be loaded again', async () => {
  await serveVersions(true);
  await page.reload();
  const notice = page.getByRole('alert').filter({ hasText: 'Could not load the version list' });
  await expect(notice).toContainText('No internet connection');
  await shot('version-list-failed');
  await serveVersions();
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(notice).toHaveCount(0);
  await expect(versionPicker().locator('option')).toHaveCount(3);
});

test('the maximize button fills the screen and turns into Restore', async () => {
  const maximized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMaximized());
  await page.getByRole('button', { name: 'Maximize' }).click();
  await expect.poll(maximized).toBe(true);
  const restore = page.getByRole('button', { name: 'Restore' });
  await expect(restore).toBeVisible();
  await page.waitForTimeout(300); // let the page follow the window before the picture
  await shot('maximized');
  await restore.click();
  await expect.poll(maximized).toBe(false);
  await expect(page.getByRole('button', { name: 'Maximize' })).toBeVisible();
});

test("Windows' own setting for fewer animations counts too", async () => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(page.locator('.app')).not.toHaveAttribute('data-reduce-motion');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.app')).toHaveAttribute('data-reduce-motion');
});
