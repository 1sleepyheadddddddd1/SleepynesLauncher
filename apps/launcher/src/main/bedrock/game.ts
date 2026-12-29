import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { app, shell } from 'electron';
import { z } from 'zod';
import type { BedrockStatus } from '@sleepynes/shared';
import { parseAddress } from '../game/identity';
import { BEDROCK_DEFAULT_PORT } from './ping';

const run = promisify(execFile);

// Minecraft for Windows (Bedrock) is a Microsoft Store / Xbox app. The launcher never downloads or copies
// it: it detects the installed package, opens it through its registered protocol, and otherwise sends
// the player to the Store page ("Minecraft for Windows", product 9NBLGGH2JHXJ).
export const STORE_URL = 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ';
const PACKAGES = [
  { name: 'Microsoft.MinecraftUWP', preview: false, protocol: 'minecraft' },
  { name: 'Microsoft.MinecraftWindowsBeta', preview: true, protocol: 'minecraft-preview' },
] as const;
const GAME_PROCESSES = ['Minecraft.Windows.exe', 'Minecraft.WindowsBeta.exe'];

const AppxInfo = z.object({ Name: z.string(), Version: z.string().regex(/^[\d.]{1,32}$/) });

/** %APPDATA%\Minecraft Bedrock: where current (GDK) builds keep com.mojang, per Xbox user plus "Shared". */
export const bedrockDataRoot = () => path.join(app.getPath('appData'), 'Minecraft Bedrock');

let cached: { at: number; value: BedrockStatus['installed'] } | null = null;

async function installedPackage(): Promise<BedrockStatus['installed']> {
  if (cached && Date.now() - cached.at < 30_000) return cached.value;
  let value: BedrockStatus['installed'] = null;
  for (const pkg of PACKAGES) {
    // Fixed command text with no interpolated input; the package name is a constant.
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Get-AppxPackage -Name ${pkg.name} | Select-Object Name,Version | ConvertTo-Json -Compress`], {
      windowsHide: true,
      timeout: 15_000,
    }).catch(() => ({ stdout: '' }));
    const text = stdout.trim();
    if (!text) continue;
    const parsed = AppxInfo.safeParse(JSON.parse(text));
    if (parsed.success) {
      value = { version: parsed.data.Version, preview: pkg.preview };
      break;
    }
  }
  cached = { at: Date.now(), value };
  return value;
}

export async function isGameRunning(): Promise<boolean> {
  const { stdout } = await run('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 10_000 }).catch(() => ({ stdout: '' }));
  const lower = stdout.toLowerCase();
  return GAME_PROCESSES.some((p) => lower.includes(`"${p.toLowerCase()}"`));
}

export async function bedrockStatus(): Promise<BedrockStatus> {
  const [installed, dataFound, running] = await Promise.all([
    installedPackage(),
    fsp.stat(path.join(bedrockDataRoot(), 'Users')).then((s) => s.isDirectory(), () => false),
    isGameRunning(),
  ]);
  return { installed, dataFound, running };
}

export async function playBedrock(): Promise<void> {
  const installed = await installedPackage();
  if (!installed) throw new Error('Minecraft for Windows is not installed. Get it from the Microsoft Store first.');
  await shell.openExternal(`${installed.preview ? 'minecraft-preview' : 'minecraft'}:`);
}

export const openStore = () => shell.openExternal(STORE_URL);

/**
 * The game's own URI for joining a server. Host and port are validated and URL-encoded, so nothing a
 * saved server name contains can change what the link does.
 */
export function joinUri(address: string): string {
  const parsed = parseAddress(address);
  if (!parsed) throw new Error('Empty address');
  const port = parsed.explicitPort ? parsed.port : BEDROCK_DEFAULT_PORT;
  return `minecraft://connect/?serverUrl=${encodeURIComponent(parsed.host)}&serverPort=${port}`;
}

export async function joinBedrockServer(address: string): Promise<void> {
  if (!(await installedPackage())) throw new Error('Minecraft for Windows is not installed. Get it from the Microsoft Store first.');
  await shell.openExternal(joinUri(address));
}

/** Clears the package cache (tests, and after the player installs the game from the Store). */
export function forgetInstallCache() {
  cached = null;
}
