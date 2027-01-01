// Phone Trackpad end to end: real touch input in a mobile-sized Chromium page, through the real
// server, to the commands the Windows mouse helper would receive.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, newContext, trackErrors } from '../helpers/browser.js';
import { createIdentity } from '../../phone-trackpad/certificate.js';
import { createTrackpadServer } from '../../phone-trackpad/server.js';

const identity = createIdentity({ addresses: ['127.0.0.1'], label: 'test' });
let browser, dir, trackpad, port, injected, pasted, context, page, errors, cdp;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function startServer(onPort = 0) {
  trackpad = createTrackpadServer({
    inject: line => injected.push(line), identity,
    paste: async (kind, content) => { pasted.push([kind, content]); return true; },
    dataFile: path.join(dir, 'devices.json'), log: () => {},
  });
  port = await trackpad.listen(onPort, '127.0.0.1');
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackpad-'));
  injected = [];
  pasted = [];
  await startServer();
  // The certificate itself is checked in the unit tests; here the browser does not have it installed.
  context = await newContext(browser, {
    viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, ignoreHTTPSErrors: true,
  });
  page = await context.newPage();
  errors = trackErrors(page);
  cdp = await context.newCDPSession(page);
  await page.goto(`https://127.0.0.1:${port}/`);
  await page.fill('#code', trackpad.pairingCode);
  await page.click('#pairing button');
  await page.waitForSelector('#status[data-state=connected]');
});
afterEach(async () => {
  assert.deepEqual(errors, []);
  await context.close();
  await trackpad.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const touch = (type, ...points) => cdp.send('Input.dispatchTouchEvent', {
  type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
});
async function drag(from, to) {
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', ...from.map(([x, y], f) => [x + (to[f][0] - x) * i / 10, y + (to[f][1] - y) * i / 10]));
  }
}
async function until(check, what) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail(`Timed out waiting for ${what}; got ${JSON.stringify(injected)}`);
}
const total = kind => injected.filter(l => l.startsWith(`${kind} `)).map(l => l.split(' ').slice(1).map(Number))
  .reduce(([ax, ay], [x, y]) => [ax + x, ay + y], [0, 0]);
const presses = () => injected.filter(l => /^[du] /.test(l));

test('drag moves by finger distance times pointer speed', async () => {
  await touch('touchStart', [100, 300]);
  await drag([[100, 300]], [[180, 340]]);
  await touch('touchEnd');
  await until(() => total('m')[0] === 200, 'the movement');
  assert.deepEqual(total('m'), [200, 100]); // 80 x 40 px at the default speed of 2.5
  assert.deepEqual(presses(), []);
});

test('tap clicks, two-finger tap right-clicks, two-finger drag scrolls', async () => {
  await touch('touchStart', [100, 300]);
  await touch('touchEnd');
  await until(() => presses().length === 2, 'the click');
  await touch('touchStart', [100, 300], [200, 300]);
  await touch('touchEnd');
  await until(() => presses().length === 4, 'the right-click');
  assert.deepEqual(presses(), ['d l', 'u l', 'd r', 'u r']);

  await touch('touchStart', [100, 300], [200, 300]);
  await drag([[100, 300], [200, 300]], [[100, 400], [200, 400]]);
  await touch('touchEnd');
  await until(() => total('s')[1] >= 239, 'the scroll');
  assert.deepEqual([total('s')[0], total('m')], [0, [0, 0]]);
});

test('holding the on-screen Left button while dragging on the pad drags on the PC', async () => {
  const box = await page.locator('[data-button=l]').boundingBox();
  const button = [box.x + box.width / 2, box.y + box.height / 2];
  await touch('touchStart', button);
  await touch('touchStart', button, [100, 300]);
  await drag([button, [100, 300]], [button, [200, 300]]);
  await until(() => total('m')[0] === 250, 'the movement');
  assert.deepEqual(presses(), ['d l']);
  await touch('touchEnd');
  await until(() => presses().length === 2, 'the release');
  assert.deepEqual(presses(), ['d l', 'u l']);
});

test('reconnects by itself after the PC server restarts, without pairing again', async () => {
  const samePort = port;
  await trackpad.close();
  await page.waitForSelector('#status[data-state=offline]');
  await startServer(samePort);
  await page.waitForSelector('#status[data-state=connected]');
  assert.equal(await page.locator('#pairing').isVisible(), false);
});

test('reconnects soon after the PC wakes up, even if it left the phone hanging', async () => {
  const samePort = port;
  await trackpad.close();
  // Asleep: connections open, but nobody answers.
  const hanging = [];
  const asleep = net.createServer(socket => hanging.push(socket.on('error', () => {})));
  await new Promise(resolve => asleep.listen(samePort, '127.0.0.1', resolve));
  await until(() => hanging.length, 'the phone to try again');
  asleep.close();
  await startServer(samePort);
  await page.waitForSelector('#status[data-state=connected]', { timeout: 10_000 });
  hanging.forEach(socket => socket.destroy());
});

test('the QR link pairs in one step, and an old one still opens the page on a paired phone', async () => {
  const link = () => `https://127.0.0.1:${port}/#${trackpad.pairingCode}`;
  const devices = () => JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')).devices.length;
  const open = async url => {
    await page.goto('about:blank');
    await page.goto(url);
    await page.waitForSelector('#status[data-state=connected]');
    assert.equal(page.url(), `https://127.0.0.1:${port}/`, 'the code is removed from the address');
  };
  await page.evaluate(() => localStorage.clear());
  const first = link();
  await open(first);
  assert.equal(devices(), 2);
  await open(first); // Used up, but this phone is paired already.
  assert.equal(devices(), 2);
  // The PC forgot this phone: the scanned code pairs it again.
  await page.evaluate(() => localStorage.setItem('phone-trackpad-token', 'forgotten'));
  await open(link());
  assert.equal(devices(), 3);
});

test('a wrong code explains itself, and settings survive a reload', async () => {
  await page.click('#settings-toggle');
  await page.locator('#speed').fill('4');
  await page.reload();
  await page.waitForSelector('#status[data-state=connected]');
  assert.equal(await page.locator('#speed').inputValue(), '4');

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.fill('#code', trackpad.pairingCode === '000000' ? '111111' : '000000');
  await page.click('#pairing button');
  await page.locator('#pairing-message', { hasText: 'didn’t match' }).waitFor();
});

test('typing on the phone types on the PC, including corrections and Backspace in an empty field', async () => {
  const typing = () => injected.filter(l => /^[tk] /.test(l));
  const expect = async (lines, what) => {
    await until(() => typing().length >= lines.length, what);
    assert.deepEqual(typing(), lines);
    injected.length = 0;
  };
  // What an Android keyboard does: compose a word, then replace it with its correction.
  const compose = text => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });

  await page.tap('#keyboard-toggle');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'typed');
  await compose('t');
  await compose('te');
  await compose('teh');
  await cdp.send('Input.insertText', { text: 'the ' });
  await expect(['t t', 't e', 't h', 'k backspace - 2', 't he '], 'the corrected word');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(['t \\u000a', 'k backspace - 1', 'k backspace - 1'], 'Enter and Backspace');

  // After a click the PC's cursor is elsewhere, so earlier text must not be corrected any more.
  await page.keyboard.type('ab');
  await touch('touchStart', [100, 200]);
  await touch('touchEnd');
  await until(() => presses().length === 2, 'the click');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'typed', 'the phone keyboard stays open');
  await page.keyboard.press('Backspace');
  await expect(['t a', 't b', 'k backspace - 1'], 'the text and Backspace');

  // Deleting in the middle goes there once, and does not type the rest again.
  await page.keyboard.insertText('one two three');
  await page.evaluate(() => { const box = document.activeElement; box.selectionStart = box.selectionEnd = box.value.length - 6; });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(['t one two three', 'k left - 6', 'k backspace - 1', 'k backspace - 1', 'k right - 6', 't !'], 'the edit in the middle');

  await page.keyboard.insertText('x'.repeat(400));
  await expect([150, 150, 100].map(n => `t ${'x'.repeat(n)}`), 'a long paste');
});

test('the key row sends keys and shortcuts, and repeats arrows while held', async () => {
  await page.tap('#keyboard-toggle');
  await page.tap('[data-modifier=ctrl]');
  await page.keyboard.type('Cd'); // Only the next key is a shortcut.
  await page.tap('[data-modifier=alt]');
  await page.tap('[data-key=tab]');
  await page.tap('[data-modifier=win]');
  await page.tap('[data-modifier=win]');
  await until(() => injected.length >= 4, 'the keys');
  assert.deepEqual(injected, ['k c c 1', 't d', 'k tab a 1', 'k win - 1']);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'typed', 'the phone keyboard stays open');

  injected.length = 0;
  const box = await page.locator('[data-key=left]').boundingBox();
  await touch('touchStart', [box.x + 10, box.y + 10]);
  await until(() => injected.length >= 3, 'the repeats');
  await touch('touchEnd');
  await page.waitForTimeout(100);
  const count = injected.length;
  await page.waitForTimeout(200);
  assert.equal(injected.length, count, 'letting go stops the repeats');
  assert.ok(injected.every(l => l === 'k left - 1'));
});

test('a password is hidden, typed only on Send, and then forgotten', async () => {
  await page.tap('#keyboard-toggle');
  await page.tap('#password-toggle');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'password');
  await page.keyboard.type('Pa55 wörd\\');
  await page.setViewportSize({ width: 360, height: 430 });
  const right = await page.locator('#password-toggle').evaluate(b => b.getBoundingClientRect().right);
  assert.ok(right <= 360, 'everything fits a narrow phone');
  assert.equal(await page.locator('#password').getAttribute('type'), 'password');
  assert.deepEqual(injected, []);
  await page.tap('#password-send');
  await until(() => injected.length, 'the password');
  assert.deepEqual(injected, ['t Pa55 w\\u00f6rd\\u005c']);
  assert.equal(await page.locator('#password').inputValue(), '');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'typed');

  await page.tap('#password-toggle');
  await page.keyboard.type('changed my mind');
  await page.tap('#password-toggle');
  await page.keyboard.type('x');
  await until(() => injected.length === 2, 'the next letter');
  assert.equal(injected[1], 't x');
  assert.equal(await page.locator('#password').inputValue(), '');
});

test('the setup page downloads the certificate and leads to the trackpad', async () => {
  await page.goto(`http://127.0.0.1:${port}/`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.tap('a[download]')]);
  assert.equal(download.suggestedFilename(), 'phone-trackpad.crt');
  assert.equal(fs.readFileSync(await download.path(), 'utf8'), identity.ca);
  await page.tap('li a[href="/open"]');
  await page.waitForSelector('#status[data-state=connected]');
  assert.equal(page.url(), `https://127.0.0.1:${port}/`);
});

test('the keys stay big enough to hit while the phone keyboard takes half the screen', async () => {
  await page.tap('#keyboard-toggle');
  const layout = () => page.evaluate(() => {
    const boxes = [...document.querySelectorAll('#keys button')].map(b => b.getBoundingClientRect());
    return {
      rows: new Set(boxes.map(b => Math.round(b.top))).size,
      width: Math.min(...boxes.map(b => b.width)),
      height: Math.min(...boxes.map(b => b.height)),
      pad: document.getElementById('pad').getBoundingClientRect().height,
      overflow: document.getElementById('entry').getBoundingClientRect().bottom > innerHeight,
    };
  });
  for (const [width, height] of [[360, 340], [390, 400], [412, 480]]) {
    await page.setViewportSize({ width, height });
    const { rows, overflow, ...size } = await layout();
    assert.deepEqual([rows, overflow], [3, false], `${width} x ${height}`);
    assert.ok(size.width >= 60 && size.height >= 44 && size.pad >= 100, JSON.stringify(size));
  }
  await page.setViewportSize({ width: 800, height: 200 });
  const { rows, width, overflow } = await layout();
  assert.deepEqual([rows, overflow], [1, false]);
  assert.ok(width >= 44, `${width}`);

  await page.tap('#keyboard-hide');
  assert.equal(await page.locator('#keyboard').isVisible(), false);
  assert.equal(await page.locator('#buttons').isVisible(), true);
});

test('Paste types one line, and sends longer text and pictures to the PC clipboard', async () => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `https://127.0.0.1:${port}` });
  const copy = text => page.evaluate(t => navigator.clipboard.writeText(t), text);
  await page.tap('#keyboard-toggle');
  await copy('one line');
  await page.tap('#paste');
  await until(() => injected.length, 'the typed line');
  assert.deepEqual([injected, pasted], [['t one line'], []]);

  await copy('two\tcells');
  await page.tap('#paste');
  await until(() => pasted.length === 1, 'the text with a tab');
  assert.equal(pasted.pop()[1].toString(), 'two\tcells');

  await copy('two\nlines');
  await page.tap('#paste');
  await until(() => pasted.length === 1, 'the pasted text');
  // Windows gives the copied line break back as \r\n.
  assert.deepEqual([pasted[0][0], pasted[0][1].toString().replace('\r', '')], ['text', 'two\nlines']);
  await page.locator('#note', { hasText: 'Pasted.' }).waitFor();

  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 3, height: 2 });
    canvas.getContext('2d').fillRect(0, 0, 3, 2);
    const png = await new Promise(resolve => { canvas.toBlob(resolve, 'image/png'); });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  });
  await page.tap('#paste');
  await until(() => pasted.length === 2, 'the picture');
  assert.equal(pasted[1][0], 'image');
  assert.equal(pasted[1][1].toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([pasted[1][1].readUInt32BE(16), pasted[1][1].readUInt32BE(20)], [3, 2]);
  assert.equal(injected.length, 1, 'nothing else was typed');
});

test('Paste explains a refused clipboard, and pasting into the text box still works', async () => {
  await page.tap('#keyboard-toggle');
  await page.evaluate(() => {
    navigator.clipboard.read = async () => { throw new DOMException('no', 'NotAllowedError'); };
  });
  await page.tap('#paste');
  await page.locator('#note', { hasText: 'Allow clipboard access' }).waitFor();
  await page.evaluate(() => { navigator.clipboard.read = async () => [{ types: ['text/html'] }]; });
  await page.tap('#paste');
  await page.locator('#note', { hasText: '(text/html)' }).waitFor();
  await page.evaluate(() => { navigator.clipboard.read = async () => []; });
  await page.tap('#paste');
  await page.locator('#note', { hasText: '(empty)' }).waitFor();

  const pasteInto = text => page.evaluate(t => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', t);
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    return document.getElementById('typed').dispatchEvent(event); // False when the page took it over.
  }, text);
  assert.equal(await pasteInto('one line'), true);
  assert.equal(await pasteInto('two\nlines'), false);
  await until(() => pasted.length === 1, 'the pasted text');
  assert.equal(pasted[0][1].toString(), 'two\nlines');
});

test('Photo converts a picture to PNG, shrinks a huge one, and explains one it cannot open', async () => {
  const draw = (width, height, type = 'image/jpeg') => page.evaluate(([w, h, t]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    canvas.getContext('2d').fillRect(0, 0, w, h);
    return canvas.toDataURL(t).split(',')[1];
  }, [width, height, type]);
  const choose = async (base64, name = 'photo.jpg', mimeType = 'image/jpeg') => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.tap('#photo')]);
    await chooser.setFiles({ name, mimeType, buffer: Buffer.from(base64, 'base64') });
  };
  const size = png => [png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)];
  await page.tap('#keyboard-toggle');
  const small = await draw(30, 20);
  await choose(small);
  await until(() => pasted.length === 1, 'the photo');
  await choose(small); // The same one again.
  await until(() => pasted.length === 2, 'the photo again');
  await choose(await draw(6000, 3000));
  await until(() => pasted.length === 3, 'the huge photo');
  await choose(await draw(6000, 3000, 'image/png'), 'drawing.png', 'image/png');
  await until(() => pasted.length === 4, 'the huge PNG');
  assert.deepEqual(pasted.map(([kind, png]) => [kind, ...size(png)]),
    [['image', 'PNG', 30, 20], ['image', 'PNG', 30, 20], ['image', 'PNG', 4000, 2000], ['image', 'PNG', 4000, 2000]]);

  await choose('bm90IGEgcGljdHVyZQ==');
  await page.locator('#note', { hasText: 'can’t open that picture' }).waitFor();
  assert.equal(pasted.length, 4);
});

test('an open page reloads itself after an update, but not after an ordinary reconnect', async () => {
  let version = 'old';
  await page.routeWebSocket(/^wss:/, ws => {
    const server = ws.connectToServer();
    ws.onMessage(message => server.send(message));
    server.onMessage(message => ws.send(message.replace(/"version":"\w+"/, `"version":"${version}"`)));
  });
  const restart = async () => {
    const samePort = port;
    await trackpad.close();
    await page.waitForSelector('#status[data-state=offline]');
    await startServer(samePort);
    await page.waitForSelector('#status[data-state=connected]');
  };
  await page.reload();
  await page.waitForSelector('#status[data-state=connected]');
  await page.evaluate(() => { document.body.dataset.sameLoad = 'yes'; });
  await restart();
  assert.equal(await page.locator('body[data-same-load]').count(), 1);
  version = 'new';
  await restart();
  await page.waitForSelector('body:not([data-same-load]) #status[data-state=connected]');
});
