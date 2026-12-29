import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import { parseAddress } from '../game/identity';

// Bedrock servers answer RakNet's "Unconnected Ping" over UDP: the packet the game's server list sends.
//   ping: 0x01 | int64 time | 16-byte offline magic | int64 client GUID
//   pong: 0x1C | int64 time | int64 server GUID | magic | uint16 length | "MCPE;motd;protocol;version;online;max;..."
export const RAKNET_MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
export const BEDROCK_DEFAULT_PORT = 19132;
const UNCONNECTED_PING = 0x01;
const UNCONNECTED_PONG = 0x1c;

export function encodePing(time: bigint, clientGuid: bigint): Buffer {
  const buf = Buffer.alloc(1 + 8 + 16 + 8);
  buf[0] = UNCONNECTED_PING;
  buf.writeBigInt64BE(time, 1);
  RAKNET_MAGIC.copy(buf, 9);
  buf.writeBigInt64BE(clientGuid, 25);
  return buf;
}

export interface ParsedPong {
  time: bigint;
  edition: string;
  motd: string;
  protocol: number;
  version: string;
  online: number;
  max: number;
  subMotd: string;
  gamemode: string;
}

const stripCodes = (s: string) => s.replace(/§./g, '').trim();

/** Parses a pong, or returns null for anything that isn't one (other UDP traffic, truncated packets). */
export function decodePong(buf: Buffer): ParsedPong | null {
  if (buf.length < 35 || buf[0] !== UNCONNECTED_PONG) return null;
  if (!buf.subarray(17, 33).equals(RAKNET_MAGIC)) return null;
  const length = buf.readUInt16BE(33);
  if (buf.length < 35 + length) return null;
  const fields = buf.subarray(35, 35 + length).toString('utf8').split(';');
  const [edition = '', motd = '', protocol = '', version = '', online = '', max = '', , subMotd = '', gamemode = ''] = fields;
  if (edition !== 'MCPE' && edition !== 'MCEE') return null;
  return {
    time: buf.readBigInt64BE(1),
    edition,
    motd: stripCodes(motd).slice(0, 256),
    protocol: Number.parseInt(protocol, 10) || 0,
    version: version.slice(0, 32),
    online: Number.parseInt(online, 10) || 0,
    max: Number.parseInt(max, 10) || 0,
    subMotd: stripCodes(subMotd).slice(0, 256),
    gamemode: gamemode.slice(0, 32),
  };
}

export async function resolveBedrockTarget(address: string): Promise<{ host: string; port: number; family: 4 | 6 }> {
  const parsed = parseAddress(address);
  if (!parsed) throw new Error('Empty address');
  const port = parsed.explicitPort ? parsed.port : BEDROCK_DEFAULT_PORT;
  if (net.isIP(parsed.host)) return { host: parsed.host, port, family: net.isIP(parsed.host) === 6 ? 6 : 4 };
  const { address: ip, family } = await dns.lookup(parsed.host);
  return { host: ip, port, family: family === 6 ? 6 : 4 };
}

export async function pingBedrock(address: string, timeoutMs = 4000) {
  const target = await resolveBedrockTarget(address);
  const socket = dgram.createSocket(target.family === 6 ? 'udp6' : 'udp4');
  const guid = crypto.randomBytes(8).readBigInt64BE();
  const sentAt = Date.now();
  const time = BigInt(sentAt);

  try {
    return await new Promise<ParsedPong & { latency: number }>((resolve, reject) => {
      const timer = setTimeout(() => {
        done();
        reject(new Error('No answer (server offline, or UDP blocked)'));
      }, timeoutMs);
      // UDP can drop packets: resend a couple of times before the timeout.
      const send = () => socket.send(encodePing(time, guid), target.port, target.host);
      const retry = setInterval(send, Math.max(500, Math.floor(timeoutMs / 4)));
      // Stops the resends before the socket closes (sending on a closed socket throws).
      function done() {
        clearTimeout(timer);
        clearInterval(retry);
      }
      socket.on('error', (err) => {
        done();
        reject(err);
      });
      socket.on('message', (msg, rinfo) => {
        // Only accept the answer from the host we asked, echoing our timestamp.
        if (rinfo.port !== target.port) return;
        const pong = decodePong(msg);
        if (!pong || pong.time !== time) return;
        done();
        resolve({ ...pong, latency: Date.now() - sentAt });
      });
      send();
    });
  } finally {
    socket.close();
  }
}
