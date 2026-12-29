import fsp from 'node:fs/promises';
import path from 'node:path';
import { nativeImage } from 'electron';
import { paths } from '../paths';
import { fetchJson, downloadFile } from '../net/http';

const CACHE_MS = 24 * 60 * 60 * 1000;

export interface Avatar {
  face: string; // data: URL, 8x8
  hat: string; // data: URL, 8x8 overlay layer
}

/**
 * Builds a head avatar from the player's own skin via Mojang's session server, so no third-party
 * avatar service learns which accounts use this launcher. Skins are cached for a day.
 */
export async function getAvatar(uuid: string): Promise<Avatar | null> {
  if (!/^[0-9a-f]{32}$/.test(uuid)) return null;
  const file = path.join(paths.cache(), 'skins', `${uuid}.png`);

  const fresh = await fsp
    .stat(file)
    .then((st) => Date.now() - st.mtimeMs < CACHE_MS)
    .catch(() => false);
  if (!fresh) {
    try {
      const profile = await fetchJson<{ properties?: { name: string; value: string }[] }>(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`);
      const textures = profile.properties?.find((p) => p.name === 'textures');
      if (!textures) return null;
      const decoded = JSON.parse(Buffer.from(textures.value, 'base64').toString('utf8')) as { textures?: { SKIN?: { url?: string } } };
      const url = new URL(decoded.textures?.SKIN?.url ?? '');
      if (url.hostname !== 'textures.minecraft.net') return null;
      url.protocol = 'https:'; // Mojang returns http:// links; the host serves the same file over TLS
      await fsp.rm(file, { force: true });
      await downloadFile({ url: url.toString(), dest: file, size: undefined });
    } catch {
      // Offline or no custom skin: fall back to whatever is cached (possibly nothing).
    }
  }

  const buf = await fsp.readFile(file).catch(() => null);
  if (!buf || buf.length > 64 * 1024) return null;
  const skin = nativeImage.createFromBuffer(buf);
  const { width, height } = skin.getSize();
  if (width !== 64 || (height !== 64 && height !== 32)) return null;
  return {
    face: skin.crop({ x: 8, y: 8, width: 8, height: 8 }).toDataURL(),
    hat: skin.crop({ x: 40, y: 8, width: 8, height: 8 }).toDataURL(),
  };
}
