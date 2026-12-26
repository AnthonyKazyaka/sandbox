// Phone Trackpad end to end: real touch input in a mobile-sized Chromium page, through the real
// server, to the commands the Windows mouse helper would receive.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, newContext, trackErrors } from '../helpers/browser.js';
import { createTrackpadServer } from '../../phone-trackpad/server.js';

let browser, dir, trackpad, port, injected, context, page, errors, cdp;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function startServer(onPort = 0) {
  trackpad = createTrackpadServer({
    inject: line => injected.push(line), dataFile: path.join(dir, 'devices.json'), log: () => {},
  });
  port = await trackpad.listen(onPort, '127.0.0.1');
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackpad-'));
  injected = [];
  await startServer();
  context = await newContext(browser, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
  page = await context.newPage();
  errors = trackErrors(page);
  cdp = await context.newCDPSession(page);
  await page.goto(`http://127.0.0.1:${port}/`);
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

test('the QR link pairs in one step, and an old one still opens the page on a paired phone', async () => {
  const link = () => `http://127.0.0.1:${port}/#${trackpad.pairingCode}`;
  const devices = () => JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8')).length;
  const open = async url => {
    await page.goto('about:blank');
    await page.goto(url);
    await page.waitForSelector('#status[data-state=connected]');
    assert.equal(page.url(), `http://127.0.0.1:${port}/`, 'the code is removed from the address');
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
  await page.waitForFunction(() => /didn’t match/.test(document.getElementById('pairing-message').textContent));
});
