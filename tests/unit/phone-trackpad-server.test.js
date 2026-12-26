// Phone Trackpad server: pairing, access control, and what reaches the mouse.
// The Windows injector is replaced by a recorder, so this runs on any OS.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createTrackpadServer, isAllowedHost, isLocalAddress } from '../../phone-trackpad/server.js';

let dir, port, trackpad, injected;

async function start(options = {}) {
  injected = [];
  trackpad = createTrackpadServer({
    inject: line => injected.push(line), dataFile: path.join(dir, 'devices.json'), log: () => {}, ...options,
  });
  port = await trackpad.listen(0, '127.0.0.1');
}

beforeEach(async () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackpad-')); await start(); });
afterEach(async () => { await trackpad.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail(`Timed out waiting for ${what}`);
}

// Raw client: Node's WebSocket cannot set an Origin, which the server requires.
async function connect({ origin = `http://127.0.0.1:${port}`, host = `127.0.0.1:${port}` } = {}) {
  const socket = net.connect(port, '127.0.0.1');
  const client = { socket, messages: [], closed: false, status: null };
  let buffer = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('close', () => { client.closed = true; });
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!client.status) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.status = Number(buffer.toString('latin1', 9, 12));
      buffer = buffer.subarray(end + 4);
    }
    while (buffer.length >= 2 && buffer.length >= 2 + buffer[1]) {
      const payload = buffer.subarray(2, 2 + buffer[1]);
      if (buffer[0] === 0x81) client.messages.push(JSON.parse(payload.toString()));
      buffer = buffer.subarray(2 + buffer[1]);
    }
  });
  client.raw = text => {
    const payload = Buffer.from(text);
    const mask = Buffer.from([1, 2, 3, 4]);
    const head = payload.length < 126 ? [0x81, 0x80 | payload.length]
      : [0x81, 0xfe, payload.length >> 8, payload.length & 255];
    return Buffer.concat([Buffer.from(head), mask, payload.map((b, i) => b ^ mask[i % 4])]);
  };
  client.send = message => socket.write(client.raw(JSON.stringify(message)));
  client.reply = async () => { await until(() => client.messages.length, 'a reply'); return client.messages.shift(); };
  socket.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await until(() => client.status, 'the handshake');
  return client;
}

async function pairedClient() {
  const client = await connect();
  client.send({ t: 'pair', code: trackpad.pairingCode });
  const { t, token } = await client.reply();
  assert.equal(t, 'ready');
  return Object.assign(client, { token });
}

const wrongCode = () => (trackpad.pairingCode === '000000' ? '111111' : '000000');

test('pairing gives a token that still works after a restart, and stores only its hash', async () => {
  const code = trackpad.pairingCode;
  const { token } = await pairedClient();
  assert.notEqual(trackpad.pairingCode, code, 'a code works once');
  assert.ok(!fs.readFileSync(path.join(dir, 'devices.json'), 'utf8').includes(token));

  await trackpad.close();
  await start();
  const again = await connect();
  again.send({ t: 'auth', token });
  assert.deepEqual(await again.reply(), { t: 'ready' });
});

test('nothing reaches the mouse before pairing', async () => {
  for (const message of [{ t: 'move', x: 5, y: 5 }, { t: 'down', b: 'l' }, { t: 'auth' }, { t: 'auth', token: 'guess' }]) {
    const client = await connect();
    client.send(message);
    client.send({ t: 'move', x: 5, y: 5 });
    await until(() => client.closed, 'the connection to close');
  }
  assert.deepEqual(injected, []);
});

test('five wrong codes lock pairing, but a paired phone can still connect', async () => {
  const { token } = await pairedClient();
  const reasons = [];
  for (let i = 0; i < 5; i++) {
    const client = await connect();
    client.send({ t: 'pair', code: wrongCode() });
    reasons.push((await client.reply()).reason);
  }
  assert.deepEqual(reasons, [...Array(4).fill('wrong-code'), 'locked']);

  const right = await connect();
  right.send({ t: 'pair', code: trackpad.pairingCode });
  assert.equal((await right.reply()).reason, 'locked');

  const known = await connect();
  known.send({ t: 'auth', token });
  assert.equal((await known.reply()).t, 'ready');
});

test('other web sites and foreign host names are refused', async () => {
  assert.equal((await connect({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await connect({ origin: `http://evil.example:${port}`, host: `evil.example:${port}` })).status, 403);
  const status = await new Promise((resolve, reject) => {
    http.get({ port, host: '127.0.0.1', headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); })
      .on('error', reject);
  });
  assert.equal(status, 403);
  assert.ok(isAllowedHost(`${os.hostname()}.local:8770`));
  for (const ip of ['192.168.1.5', '10.0.0.1', '172.31.0.1', '::ffff:192.168.1.5']) assert.ok(isLocalAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', undefined]) assert.ok(!isLocalAddress(ip), ip);
});

test('only the page files are served', async () => {
  const get = async p => (await fetch(`http://127.0.0.1:${port}${p}`)).status;
  for (const p of ['/', '/app.js', '/gestures.js', '/style.css']) assert.equal(await get(p), 200, p);
  for (const p of ['/server.js', '/..%2fserver.js', '/public/app.js', '/devices.json']) assert.equal(await get(p), 404, p);
});

test('messages become injector commands; bad values are limited or dropped', async () => {
  const client = await pairedClient();
  client.send({ t: 'move', x: 3.4, y: -2 });
  client.send({ t: 'move', x: 1e9, y: 0 });
  client.send({ t: 'move', x: '1\nd l', y: 0 });
  client.send({ t: 'scroll', x: 0, y: 120 });
  client.send({ t: 'down', b: 'l\nu r' });
  client.send({ t: 'up', b: 'l' });
  client.send({ t: 'down', b: 'l' });
  client.send({ t: 'down', b: 'l' });
  client.send({ t: 'up', b: 'l' });
  client.send({ t: 'ping' });
  assert.deepEqual(await client.reply(), { t: 'pong' });
  assert.deepEqual(injected, ['m 3 -2', 'm 3000 0', 's 0 120', 'd l', 'u l']);
});

test('frames split or joined by the network are handled; malformed ones close the connection', async () => {
  const client = await pairedClient();
  const frame = client.raw(JSON.stringify({ t: 'move', x: 1, y: 1 }));
  client.socket.write(frame.subarray(0, 5));
  await new Promise(r => setTimeout(r, 30));
  client.socket.write(Buffer.concat([frame.subarray(5), frame]));
  await until(() => injected.length === 2, 'both moves');

  for (const bad of [client.raw('x'.repeat(2000)), Buffer.from([0x81, 0x02, 0x7b, 0x7d]), client.raw('null')]) {
    const other = await pairedClient();
    other.socket.write(bad);
    await until(() => other.closed, 'the connection to close');
  }
});

test('a dropped connection releases the held button', async () => {
  const client = await pairedClient();
  client.send({ t: 'down', b: 'l' });
  await until(() => injected.length === 1, 'the press');
  client.socket.destroy();
  await until(() => injected.length === 2, 'the release');
  assert.deepEqual(injected, ['d l', 'u l']);
});

test('a button held by two connections is released only when the last one lets go', async () => {
  const [stale, current] = [await pairedClient(), await pairedClient()];
  for (const client of [stale, current]) {
    client.send({ t: 'down', b: 'l' });
    client.send({ t: 'ping' });
    await client.reply();
  }
  stale.socket.destroy();
  await until(() => stale.closed, 'the stale connection to close');
  current.send({ t: 'move', x: 1, y: 1 });
  await until(() => injected.length === 2, 'the drag to continue');
  current.send({ t: 'up', b: 'l' });
  await until(() => injected.length === 3, 'the release');
  assert.deepEqual(injected, ['d l', 'm 1 1', 'u l']);
});

test('a phone that goes silent is disconnected and its button released', async () => {
  await trackpad.close();
  await start({ idleTimeoutMs: 200 });
  const client = await pairedClient();
  client.send({ t: 'down', b: 'r' });
  await until(() => client.closed, 'the idle timeout');
  assert.deepEqual(injected, ['d r', 'u r']);
});
