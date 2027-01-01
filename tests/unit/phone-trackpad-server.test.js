// Phone Trackpad server: pairing, access control, and what reaches the mouse.
// The Windows injector is replaced by a recorder, so this runs on any OS.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { createIdentity } from '../../phone-trackpad/certificate.js';
import { createTrackpadServer, isAllowedHost, isLocalAddress } from '../../phone-trackpad/server.js';

const identity = createIdentity({ addresses: ['127.0.0.1'], label: 'test' });
let dir, port, trackpad, injected;

// Trusts only the test certificate, so every request here also checks it.
const get = (url, { ca = identity.ca, ...options } = {}) => new Promise((resolve, reject) => {
  (url.startsWith('https:') ? https : http).get(url, { ca, agent: false, ...options }, res => {
    let body = '';
    res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject);
});

async function start(options = {}) {
  injected = [];
  trackpad = createTrackpadServer({
    inject: line => injected.push(line), identity, dataFile: path.join(dir, 'devices.json'), log: () => {}, ...options,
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
async function connect({ origin = `https://127.0.0.1:${port}`, host = `127.0.0.1:${port}` } = {}) {
  const socket = tls.connect({ port, host: '127.0.0.1', ca: identity.ca });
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
  const { t, token, version } = await client.reply();
  assert.equal(t, 'ready');
  return Object.assign(client, { token, version });
}

const wrongCode = () => (trackpad.pairingCode === '000000' ? '111111' : '000000');

test('pairing gives a token that still works after a restart, and stores only its hash', async () => {
  const code = trackpad.pairingCode;
  const { token, version } = await pairedClient();
  assert.notEqual(trackpad.pairingCode, code, 'a code works once');
  assert.ok(!fs.readFileSync(path.join(dir, 'devices.json'), 'utf8').includes(token));

  await trackpad.close();
  await start();
  const again = await connect();
  again.send({ t: 'auth', token });
  assert.match(version, /^[\da-f]{16}$/);
  assert.deepEqual(await again.reply(), { t: 'ready', version });
});

test('malformed messages are refused instead of stopping the server', async () => {
  // Converting this to a string throws. JSON from any device on the network can contain it.
  const hostile = { toString: 1, valueOf: 1 };
  const stranger = await connect();
  stranger.send({ t: 'auth', token: hostile });
  assert.deepEqual(await stranger.reply(), { t: 'denied', reason: 'unknown-device' });
  const guesser = await connect();
  guesser.send({ t: 'pair', code: hostile });
  assert.deepEqual(await guesser.reply(), { t: 'denied', reason: 'wrong-code' });

  const client = await pairedClient();
  for (const bad of [{ t: hostile }, { t: 'key', k: hostile }, { t: 'key', k: 'a', m: [hostile] }, { t: 'text', s: hostile },
    { t: 'move', x: hostile, y: 1 }, { t: 'down', b: hostile }, []]) client.send(bad);
  client.send({ t: 'ping' });
  assert.deepEqual(await client.reply(), { t: 'pong' });
  assert.deepEqual(injected, []);
});

test('forgetting phones works while the server runs, and the next pairing does not bring them back', async () => {
  const { token } = await pairedClient();
  fs.rmSync(path.join(dir, 'devices.json')); // What --forget does.
  const refused = async () => {
    const client = await connect();
    client.send({ t: 'auth', token });
    assert.deepEqual(await client.reply(), { t: 'denied', reason: 'unknown-device' });
  };
  await refused();
  await pairedClient();
  await refused();
});

test('nothing reaches the mouse or keyboard before pairing', async () => {
  for (const message of [{ t: 'move', x: 5, y: 5 }, { t: 'down', b: 'l' }, { t: 'text', s: 'a' }, { t: 'key', k: 'enter' }, { t: 'auth' }, { t: 'auth', token: 'guess' }]) {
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
  assert.equal((await connect({ origin: `http://127.0.0.1:${port}` })).status, 403, 'an unencrypted page');
  for (const scheme of ['http', 'https']) {
    const { status } = await get(`${scheme}://127.0.0.1:${port}/`, {
      headers: { Host: 'evil.example' }, checkServerIdentity: () => {},
    });
    assert.equal(status, 403, scheme);
  }
  assert.ok(isAllowedHost(`${os.hostname()}.local:8770`));
  for (const ip of ['192.168.1.5', '10.0.0.1', '172.31.0.1', '::ffff:192.168.1.5']) assert.ok(isLocalAddress(ip), ip);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2001:db8::1', undefined]) assert.ok(!isLocalAddress(ip), ip);
});

test('only the page files are served', async () => {
  const status = async p => (await get(`https://127.0.0.1:${port}${p}`)).status;
  for (const p of ['/', '/app.js', '/gestures.js', '/typing.js', '/style.css']) assert.equal(await status(p), 200, p);
  for (const p of ['/server.js', '/..%2fserver.js', '/public/app.js', '/devices.json', '/constructor']) {
    assert.equal(await status(p), 404, p);
  }
});

test('plain HTTP offers only the certificate and the way to HTTPS', async () => {
  const url = `http://127.0.0.1:${port}`;
  assert.match((await get(`${url}/`)).body, /Set up this phone/);
  assert.equal((await get(`${url}/phone-trackpad.crt`)).body, identity.ca);
  const open = await get(`${url}/open`);
  assert.deepEqual([open.status, open.headers.location], [302, `https://127.0.0.1:${port}/`]);
  for (const p of ['/app.js', '/index.html', '/certificate.json']) assert.equal((await get(url + p)).status, 404, p);

  // A trackpad connection without encryption gets nowhere.
  const socket = net.connect(port, '127.0.0.1');
  let reply = '';
  socket.on('error', () => {}).on('data', chunk => { reply += chunk; });
  socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${url}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  await until(() => reply, 'an answer');
  assert.doesNotMatch(reply, /^HTTP\/1.1 101/);
  socket.destroy();
});

test('opening the trackpad page over HTTPS is reported, so the PC can show the pairing code', async () => {
  let opened = 0;
  await trackpad.close();
  await start({ onOpened: () => { opened++; } });
  await get(`http://127.0.0.1:${port}/`);
  await get(`https://127.0.0.1:${port}/app.js`);
  await get(`https://127.0.0.1:${port}/`, { headers: { Host: 'evil.example' }, checkServerIdentity: () => {} });
  await assert.rejects(get(`https://127.0.0.1:${port}/`, { ca: [] }));
  assert.equal(opened, 0);
  await get(`https://127.0.0.1:${port}/`);
  assert.equal(opened, 1);
});

test('a different certificate is not accepted, and a silent connection is dropped', async () => {
  const { ca } = createIdentity({ addresses: ['127.0.0.1'], label: 'test' });
  await assert.rejects(get(`https://127.0.0.1:${port}/`, { ca }), /certificate|signature/);

  await trackpad.close();
  await start({ authTimeoutMs: 100 });
  const socket = net.connect(port, '127.0.0.1');
  let closed = false;
  socket.on('error', () => {}).on('close', () => { closed = true; });
  socket.resume();
  await until(() => closed, 'the silent connection to close');
});

test('phones paired before HTTPS have to pair again', async () => {
  const { token } = await pairedClient();
  const file = path.join(dir, 'devices.json');
  await trackpad.close();
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).devices)); // The old format.
  await start();
  const client = await connect();
  client.send({ t: 'auth', token });
  assert.equal((await client.reply()).reason, 'unknown-device');
});

test('stopping the server releases a held button', async () => {
  const client = await pairedClient();
  client.send({ t: 'down', b: 'l' });
  await until(() => injected.length === 1, 'the press');
  await trackpad.close();
  assert.deepEqual(injected, ['d l', 'u l']);
  await start();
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

test('typing becomes single-line, ASCII-only injector commands', async () => {
  const client = await pairedClient();
  for (const message of [
    { t: 'text', s: 'Hi there ' }, { t: 'text', s: 'é\\n😀' }, { t: 'text', s: 'a\r\nb\nd l\tc\x1b\x00' },
    { t: 'key', k: 'backspace', n: 3 }, { t: 'key', k: 'c', m: ['ctrl'] }, { t: 'key', k: ' ', m: ['alt', 'win', 'alt'] },
    { t: 'key', k: 'left', m: ['ctrl', 'shift'], n: 1e6 },
    // None of these make sense.
    { t: 'text' }, { t: 'text', s: '' }, { t: 'text', s: '\x07' }, { t: 'text', s: ['a'] }, { t: 'key' },
    { t: 'key', k: 'enter - 1\nd l' }, { t: 'key', k: '\n' }, { t: 'key', k: 'constructor' },
    { t: 'key', k: 'enter', m: ['toString'] }, { t: 'key', k: 'enter', m: 'ctrl' }, { t: 'key', k: 'enter', n: 0 },
    { t: 'key', k: 'enter', n: '1\nd l' }, { t: 'key', k: 'enter', m: null },
  ]) client.send(message);
  client.send({ t: 'ping' });
  assert.deepEqual(await client.reply(), { t: 'pong' });
  assert.deepEqual(injected, [
    't Hi there ', 't \\u00e9\\u005cn\\ud83d\\ude00', 't a\\u000ab\\u000ad l\\u0009c',
    'k backspace - 3', 'k c c 1', 'k \\u0020 aw 1', 'k left cs 5000',
  ]);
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

test('pasting needs a paired phone, the page itself, a known type and a sensible size', async () => {
  const pasted = [];
  let works = true;
  await trackpad.close();
  await start({ paste: async (kind, content) => { pasted.push([kind, content.toString()]); return works; } });
  const { token } = await pairedClient();
  const post = (body, { path: target = '/paste', ...headers } = {}) => new Promise((resolve, reject) => {
    const req = https.request(`https://127.0.0.1:${port}${target}`, {
      method: 'POST', ca: identity.ca, agent: false,
      headers: {
        Origin: `https://127.0.0.1:${port}`, Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain;charset=utf-8', ...headers,
      },
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(body);
  });

  assert.equal(await post('x', { Authorization: 'Bearer guess' }), 403);
  assert.equal(await post('x', { Authorization: '' }), 403);
  assert.equal(await post('x', { Origin: 'https://evil.example' }), 403);
  assert.equal(await post('x', { 'Content-Type': 'image/svg+xml' }), 415);
  assert.equal(await post('x', { 'Content-Type': 'constructor' }), 415);
  assert.equal(await post(''), 400);
  assert.equal(await post(Buffer.alloc(32 * 1024 * 1024 + 1)), 413);
  assert.equal(await post('x', { path: '/' }), 404);
  assert.deepEqual(pasted, []);

  assert.equal(await post('é\nb'), 204);
  works = false;
  assert.equal(await post('png', { 'Content-Type': 'image/png' }), 502);
  assert.deepEqual(pasted, [['text', 'é\nb'], ['image', 'png']]);
});
