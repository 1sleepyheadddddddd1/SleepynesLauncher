// Log4Shell (CVE-2021-44228): Minecraft 1.7 – 1.18.1 bundles a Log4j that runs code from a chat message.
// Mojang's guide: https://www.minecraft.net/en-us/article/important-message--security-vulnerability-java-edition

/** [minor, patch] of a "1.minor.patch" release; null for the newer year-based ids (26.x), which are all patched. */
function parseRelease(id: string): [number, number] | null {
  const m = id.match(/^1\.(\d+)(?:\.(\d+))?$/);
  return m ? [Number(m[1]), Number(m[2] ?? 0)] : null;
}

/** True for releases that ship a Log4j with the hole. */
export function isLog4jVulnerable(gameVersion: string): boolean {
  const v = parseRelease(gameVersion);
  return !!v && v[0] >= 7 && (v[0] < 18 || (v[0] === 18 && v[1] <= 1));
}

/** Understood by Log4j 2.10+, so only 1.17 – 1.18.1; older versions need a patched config file instead. */
export function noLookupsFlag(gameVersion: string): string[] {
  return isLog4jVulnerable(gameVersion) && parseRelease(gameVersion)![0] >= 17 ? ['-Dlog4j2.formatMsgNoLookups=true'] : [];
}

export const LOG4J_FIX_UNAVAILABLE = "Couldn't download the security fix this Minecraft version needs. Connect to the internet and try again";

interface LogConfigFile {
  name: string;
  url: string;
  sha1: string;
  size: number;
}

const serverConfig = (name: string, sha1: string, size: number): LogConfigFile => ({ name, url: `https://launcher.mojang.com/v1/objects/${sha1}/${name}`, sha1, size });
const SERVER_CONFIG_1_7 = serverConfig('log4j2_17-111.xml', '4bb89a97a66f350bc9f73b3ca8509632682aea2e', 1219);
const SERVER_CONFIG_1_12 = serverConfig('log4j2_112-116.xml', '02937d122c86ce73319ef9975b58896fc1b491d1', 1131);

/** What Mojang's guide tells server hosts to do: a config file for the server's folder, a flag, or nothing. */
export function serverLog4jFix(gameVersion: string): { jvmArgs: string[]; config?: LogConfigFile } {
  if (!isLog4jVulnerable(gameVersion)) return { jvmArgs: [] };
  const minor = parseRelease(gameVersion)![0];
  if (minor >= 17) return { jvmArgs: noLookupsFlag(gameVersion) };
  const config = minor >= 12 ? SERVER_CONFIG_1_12 : SERVER_CONFIG_1_7;
  return { jvmArgs: [`-Dlog4j.configurationFile=${config.name}`], config };
}
