import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { pingServer, varint } from '../../src/main/net/ping';

let server: net.Server | undefined;
const sockets = new Set<net.Socket>();

/** A real TCP server on this PC; returns its address. */
async function listen(onClient: (socket: net.Socket) => void): Promise<string> {
  server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    onClient(socket);
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}
/** The ping's outcome, or "still waiting" when it hasn't settled in time. */
const outcome = (ping: Promise<unknown>, ms: number) =>
  Promise.race([ping.then(() => 'answered', (e: Error) => e.message), new Promise<string>((r) => setTimeout(r, ms, 'still waiting'))]);

function statusPacket(status: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(status));
  const body = Buffer.concat([varint(0), varint(json.length), json]);
  return Buffer.concat([varint(body.length), body]);
}

afterEach(async () => {
  for (const s of sockets) s.destroy();
  sockets.clear();
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
  server = undefined;
});

describe('server list ping', () => {
  it('reads a status that arrives in pieces', async () => {
    const reply = statusPacket({ players: { online: 3, max: 20 }, description: 'Hello', version: { name: '1.21.1' } });
    const address = await listen((s) => {
      s.once('data', () => {
        s.write(reply.subarray(0, 10));
        setTimeout(() => s.end(reply.subarray(10)), 20);
      });
    });
    expect(await pingServer(address)).toMatchObject({ online: 3, max: 20, motd: 'Hello', version: '1.21.1' });
  });

  it('fails when the server closes the connection without answering', async () => {
    const address = await listen((s) => s.once('data', () => s.end()));
    expect(await outcome(pingServer(address), 1500)).toBe('The server closed the connection');
  });

  it('fails when the server closes the connection halfway through its answer', async () => {
    const address = await listen((s) => s.once('data', () => s.end(statusPacket({ description: 'Hello' }).subarray(0, 8))));
    expect(await outcome(pingServer(address), 1500)).toBe('The server closed the connection');
  });

  it('gives up on a server that keeps trickling bytes but never finishes', async () => {
    const address = await listen((s) => {
      s.write(varint(100_000)); // announces a long packet, then sends one byte at a time
      const drip = setInterval(() => s.write('x'), 20);
      s.on('close', () => clearInterval(drip));
    });
    expect(await outcome(pingServer(address, 200), 2000)).toBe('Timed out');
  });
});
