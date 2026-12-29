export const APP_NAME = 'SleepynesLauncher';
// Must equal build.appId in package.json: the installer derives its registry keys from it (see updates/install-mode.ts).
export const APP_ID = 'dev.sleepynes.launcher';

// Azure "Application (client) ID" used for Microsoft login. Not a secret (public client, device-code flow).
// Paste yours here or set SLEEPYNES_MS_CLIENT_ID; see README -> "Microsoft login setup".
// Only release with it set once Mojang has approved it: it also makes offline accounts require a Microsoft sign-in,
// so with an unapproved ID nobody could play.
export const MS_CLIENT_ID = process.env.SLEEPYNES_MS_CLIENT_ID || '';

// Signed automatic updates. Set UPDATE_GITHUB_REPO to your repository ("owner/name") to use GitHub Releases, or
// UPDATE_FEED_URL to any HTTPS address of an update.json made by scripts/release.mjs. Empty = no updater.
export const UPDATE_GITHUB_REPO = '1sleepyheadddddddd1/SleepynesLauncher';
export const UPDATE_FEED_URL =
  process.env.SLEEPYNES_UPDATE_FEED || (UPDATE_GITHUB_REPO ? `https://github.com/${UPDATE_GITHUB_REPO}/releases/latest/download/update.json` : '');
// Ed25519 public key (SPKI DER, base64) of the key that signs update.json. Public by design; the private half
// stays on the developer's PC (see scripts/release.mjs). Only feeds signed by it are ever installed.
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEA9USLFD4rY5knmRBkedLkJspzv72uKZ0s1tfq+7aMVqg=';
// Hosts installers may be downloaded from, besides the feed's own host (GitHub serves release files from these).
export const UPDATE_DOWNLOAD_HOSTS = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];

export interface PackMod {
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  locked?: boolean;
  /** The id inside the mod's own fabric.mod.json (usually the slug). */
  modId?: string;
}

// Curated Fabric mod pack, pulled from Modrinth by project slug.
// Required dependencies (e.g. Zoomify -> YACL) are resolved automatically.
export const MOD_PACK: readonly PackMod[] = [
  { slug: 'fabric-api', name: 'Fabric API', description: 'Core library most Fabric mods need', enabled: true, locked: true },
  { slug: 'sodium', name: 'Sodium', description: 'Modern rendering engine, large FPS boost', enabled: true },
  { slug: 'lithium', name: 'Lithium', description: 'Optimizes game logic and ticking', enabled: true },
  { slug: 'ferrite-core', modId: 'ferritecore', name: 'FerriteCore', description: 'Cuts memory usage significantly', enabled: true },
  { slug: 'entityculling', name: 'Entity Culling', description: "Skips rendering entities you can't see", enabled: true },
  { slug: 'immediatelyfast', name: 'ImmediatelyFast', description: 'Faster HUD, text and map rendering', enabled: true },
  { slug: 'modmenu', name: 'Mod Menu', description: 'In-game mod list and config screens', enabled: true },
  { slug: 'zoomify', name: 'Zoomify', description: 'Smooth zoom key (default: C)', enabled: true },
  { slug: 'appleskin', name: 'AppleSkin', description: 'Shows hunger and saturation on the HUD', enabled: true },
  { slug: 'iris', name: 'Iris Shaders', description: 'Shader pack support (works with Sodium)', enabled: false },
];

/**
 * Mod ids the performance pack will provide for a Fabric profile at the next launch (the pack syncs on
 * launch, so these count as installed when checking dependencies).
 */
export function packModIds(profile: { loader: string; mods: Record<string, boolean> }): string[] {
  if (profile.loader !== 'fabric') return [];
  return MOD_PACK.filter((m) => m.locked || (profile.mods[m.slug] ?? m.enabled)).map((m) => m.modId ?? m.slug);
}

// Hosts the renderer may open in the user's browser (links in the UI). Subdomains are included.
export const EXTERNAL_LINK_HOSTS = [
  'modrinth.com',
  'microsoft.com',
  'aka.ms',
  'xbox.com',
  'minecraft.net',
  'playit.gg',
  'tailscale.com',
  'fabricmc.net',
  // Release downloads for the portable version's "Update available" link.
  'github.com',
];
