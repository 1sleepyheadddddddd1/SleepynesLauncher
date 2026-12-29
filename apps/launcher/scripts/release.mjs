// Release tooling for signed automatic updates.
//   node apps/launcher/scripts/release.mjs keygen   -> creates the update signing key (once) and prints the public key
//   node apps/launcher/scripts/release.mjs sign     -> writes release/update.json + update.json.sig for the built installer
// sign refuses a key that doesn't match UPDATE_PUBLIC_KEY in src/main/config.ts: launchers would ignore that feed.
// The private key lives outside the repository (default %USERPROFILE%\.sleepynes\update-signing-key.pem, or
// SLEEPYNES_UPDATE_KEY). Back it up: without it no further automatic update can be published, and users would have
// to install the next version by hand.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const releaseDir = process.env.SLEEPYNES_RELEASE_DIR || path.resolve(appDir, '..', '..', 'release');
const keyFile = process.env.SLEEPYNES_UPDATE_KEY || path.join(os.homedir(), '.sleepynes', 'update-signing-key.pem');
const { version, build } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
// The public key built into the launcher (the variable is for tests only).
const trustedKey = () => process.env.SLEEPYNES_UPDATE_PUBLIC_KEY || fs.readFileSync(path.join(appDir, 'src', 'main', 'config.ts'), 'utf8').match(/UPDATE_PUBLIC_KEY = '([^']+)'/)?.[1];
const publicKeyOf = (key) => crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
const command = process.argv[2];
const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

if (command === 'keygen') {
  if (fs.existsSync(keyFile)) {
    console.log(`A signing key already exists at ${keyFile}; not overwriting it.`);
  } else {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    console.log(`Created ${keyFile}. Back it up somewhere safe and never share or commit it.`);
  }
  console.log(`Public key (UPDATE_PUBLIC_KEY in src/main/config.ts):\n${publicKeyOf(fs.readFileSync(keyFile))}`);
} else if (command === 'sign') {
  // Where the installer will be downloaded from: a GitHub repository ("owner/name") or any HTTPS base URL.
  const repo = arg('repo');
  const base = arg('base') ?? (repo ? `https://github.com/${repo}/releases/download/v${version}` : undefined);
  if (!base || !base.startsWith('https://')) throw new Error('Pass --repo owner/name (GitHub Releases) or --base https://... (where the installer will be uploaded)');
  const installerName = `${build.productName}-Setup-${version}.exe`;
  const installer = path.join(releaseDir, installerName);
  if (!fs.existsSync(installer)) throw new Error(`Build the installer first (npm run dist -w apps/launcher): ${installer} not found`);
  if (!fs.existsSync(keyFile)) throw new Error(`The signing key is missing: ${keyFile}`);
  const key = fs.readFileSync(keyFile);
  if (publicKeyOf(key) !== trustedKey()) throw new Error(`The signing key ${keyFile} doesn't match UPDATE_PUBLIC_KEY in src/main/config.ts, so launchers would ignore this update`);
  const bytes = fs.readFileSync(installer);
  const manifest = {
    schema: 1,
    version,
    releasedAt: new Date().toISOString(),
    notes: (arg('notes') ?? '').slice(0, 2000),
    installer: {
      url: `${base.replace(/\/$/, '')}/${encodeURIComponent(installerName)}`,
      size: bytes.length,
      sha512: crypto.createHash('sha512').update(bytes).digest('hex'),
    },
    downloadPage: repo ? `https://github.com/${repo}/releases/latest` : (arg('page') ?? null),
  };
  const text = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  const signature = crypto.sign(null, text, crypto.createPrivateKey(key));
  fs.writeFileSync(path.join(releaseDir, 'update.json'), text);
  fs.writeFileSync(path.join(releaseDir, 'update.json.sig'), signature.toString('base64') + '\n');
  console.log(`Signed update ${version}:\n  release/update.json\n  release/update.json.sig\nUpload both, plus ${installerName}, to the release.`);
  // The address signed above contains the tag: under any other one, every launcher's download fails.
  if (repo && !arg('base')) console.log(`On GitHub, the release must have exactly the tag v${version} and be marked as the latest release.`);
} else {
  console.log('Usage: release.mjs keygen | sign --repo owner/name [--notes "..."]');
  process.exitCode = 1;
}
