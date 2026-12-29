import net from 'node:net';
import dns from 'node:dns/promises';
import { parseAddress, type ParsedAddress } from '../game/identity';

// Minecraft's Server List Ping: the same handshake the in-game multiplayer screen uses to show MOTD/players.
// Packets are [VarInt length][VarInt id][payload]; strings are VarInt-length-prefixed UTF-8.
export function varint(value: number): Buffer {
  const bytes: number[] = [];
  let n = value >>> 0;
  do {
    let byte = n & 0x7f;
    n >>>= 7;
    if (n) byte |= 0x80;
    bytes.push(byte);
  } while (n);
  return Buffer.from(bytes);
}

export function readVarint(buf: Buffer, offset: number): { value: number; size: number } | null {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buf.length) return null; // need more data
    const byte = buf[offset + i]!;
    value |= (byte & 0x7f) << (7 * i);
    if (!(byte & 0x80)) return { value, size: i + 1 };
  }
  throw new Error('Malformed VarInt');
}

const mcString = (s: string) => {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([varint(b.length), b]);
};
const packet = (id: number, ...parts: Buffer[]) => {
  const body = Buffer.concat([varint(id), ...parts]);
  return Buffer.concat([varint(body.length), body]);
};

type Chat = string | { text?: string; extra?: Chat[] } | Chat[] | null | undefined;
// MOTDs are chat components ({ text, extra: [...] }) or legacy strings with § color codes.
function flattenChat(node: Chat): string {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenChat).join('');
  return (node.text ?? '') + (node.extra ?? []).map(flattenChat).join('');
}
const stripCodes = (s: string) => s.replace(/§./g, '');

// Like the game, honour _minecraft._tcp SRV records when no port was typed.
async function resolveTarget({ host, port, explicitPort }: ParsedAddress) {
  if (explicitPort || net.isIP(host)) return { host, port };
  try {
    // Bounded, so a network that drops SRV queries still leaves time to try the host itself.
    const [srv] = await new dns.Resolver({ timeout: 1500, tries: 2 }).resolveSrv(`_minecraft._tcp.${host}`);
    if (srv) return { host: srv.name, port: srv.port };
  } catch {
    // no SRV record: use the host as typed
  }
  return { host, port };
}

const MAX_STATUS_BYTES = 256 * 1024;

export interface ServerStatus {
  latency: number;
  online: number;
  max: number;
  motd: string;
  version: string;
  favicon: string | null;
}

/** Asks a server for its status. timeoutMs limits each silence, deadlineMs the whole ping. */
export async function pingServer(address: string, timeoutMs = 5000, deadlineMs = timeoutMs * 2): Promise<ServerStatus> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('Timed out')), deadlineMs);
  try {
    return await queryStatus(address, timeoutMs, deadline.signal);
  } catch (err) {
    throw deadline.signal.aborted ? deadline.signal.reason : err;
  } finally {
    clearTimeout(timer);
  }
}

async function queryStatus(address: string, timeoutMs: number, signal: AbortSignal): Promise<ServerStatus> {
  const parsed = parseAddress(address);
  if (!parsed) throw new Error('Empty address');
  const target = await resolveTarget(parsed);
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ ...target, signal });
    let buf = Buffer.alloc(0);
    let sentAt = 0;
    const fail = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    socket.setTimeout(timeoutMs, () => fail(new Error('Timed out')));
    socket.once('error', fail);
    // After a complete answer the promise is already settled, so these only matter when none came.
    for (const event of ['end', 'close']) socket.once(event, () => fail(new Error('The server closed the connection')));
    socket.once('connect', () => {
      const port = Buffer.alloc(2);
      port.writeUInt16BE(target.port);
      // Handshake (protocol version doesn't matter for status), next state 1 = status; then status request.
      socket.write(packet(0x00, varint(767), mcString(parsed.host), port, varint(1)));
      socket.write(packet(0x00));
      sentAt = Date.now();
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      try {
        if (buf.length > MAX_STATUS_BYTES) throw new Error('Status response too large'); // hostile server guard
        const length = readVarint(buf, 0);
        if (!length || buf.length < length.size + length.value) return;
        const id = readVarint(buf, length.size);
        const strLen = id && readVarint(buf, length.size + id.size);
        if (!id || !strLen) throw new Error('Malformed status response');
        const start = length.size + id.size + strLen.size;
        const status = JSON.parse(buf.subarray(start, start + strLen.value).toString('utf8'));
        socket.destroy();
        resolve({
          latency: Date.now() - sentAt,
          online: Number(status.players?.online) || 0,
          max: Number(status.players?.max) || 0,
          motd: stripCodes(flattenChat(status.description)).trim().slice(0, 512),
          version: stripCodes(String(status.version?.name ?? '')).slice(0, 128),
          favicon: typeof status.favicon === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/.test(status.favicon) ? status.favicon : null,
        });
      } catch (err) {
        fail(err as Error);
      }
    });
  });
}
