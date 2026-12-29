import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, _electron as electron } from '@playwright/test';

// The built app with Microsoft sign-in switched on. Nothing here contacts Microsoft.
const appDir = path.resolve(__dirname, '..', '..');

test('with Microsoft sign-in on, offline accounts are locked until the owner signs in', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sleepynes-signin-'));
  const app = await electron.launch({ args: [appDir], cwd: appDir, env: { ...process.env, SLEEPYNES_USER_DATA: userData, SLEEPYNES_MS_CLIENT_ID: '00000000-0000-0000-0000-000000000000' } });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add account' });
    await expect(dialog.getByRole('button', { name: 'Sign in with Microsoft' })).toBeVisible();
    await expect(dialog.getByText('Sign in with the Microsoft account that owns Minecraft first')).toBeVisible();
    await expect(dialog.getByPlaceholder('Username')).toHaveCount(0);
    if (process.env.SLEEPYNES_SHOTS) await page.screenshot({ path: path.join(process.env.SLEEPYNES_SHOTS, 'sign-in-locked.png') });
    // The window isn't what enforces it: the main process refuses too.
    const refused = await page.evaluate(() => (window as unknown as { launcher: { addOffline(n: string): Promise<unknown> } }).launcher.addOffline('Steve').then(() => 'accepted', (e: Error) => e.message));
    expect(refused).toContain('owns Minecraft');
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
