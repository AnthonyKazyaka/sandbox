// Phone Trackpad gestures: which mouse actions each touch sequence produces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GestureEngine, Outbox, TAP_DRAG_MS, TAP_MS } from '../../phone-trackpad/public/gestures.js';

function setup() {
  const log = [];
  let now = 0;
  let timers = [];
  const engine = new GestureEngine({
    move: (x, y) => log.push(`move ${x} ${y}`),
    scroll: (x, y) => log.push(`scroll ${x} ${y}`),
    down: b => log.push(`down ${b}`),
    up: b => log.push(`up ${b}`),
  }, {
    setTimer: (run, ms) => { const timer = { run, at: now + ms }; timers.push(timer); return timer; },
    clearTimer: timer => { timers = timers.filter(t => t !== timer); },
  });
  return {
    log, engine,
    wait(ms) {
      now += ms;
      const due = timers.filter(t => t.at <= now);
      timers = timers.filter(t => t.at > now);
      due.forEach(t => t.run());
    },
    start: (id, x, y) => engine.touchStart(id, x, y, now),
    move: (id, x, y) => engine.touchMove(id, x, y, now),
    end: id => engine.touchEnd(id, now),
  };
}

test('one-finger drag moves the cursor and never clicks', () => {
  const t = setup();
  t.start(1, 100, 100); t.move(1, 120, 90); t.move(1, 125, 90); t.end(1); t.wait(1000);
  assert.deepEqual(t.log, ['move 20 -10', 'move 5 0']);
});

test('a tap that wobbles is a click, and does not move the cursor', () => {
  const t = setup();
  t.start(1, 100, 100); t.move(1, 104, 102); t.wait(80); t.end(1);
  assert.deepEqual(t.log, ['down l']);
  t.wait(TAP_DRAG_MS);
  assert.deepEqual(t.log, ['down l', 'up l']);
});

test('tap, then touch and drag: one press for the whole drag, not a double-click', () => {
  const t = setup();
  t.start(1, 100, 100); t.wait(50); t.end(1);
  t.wait(100); t.start(2, 100, 100); t.wait(400); t.move(2, 130, 100); t.move(2, 160, 100); t.end(2);
  t.wait(1000);
  assert.equal(t.log[0], 'down l');
  assert.equal(t.log.at(-1), 'up l');
  assert.equal(t.log.filter(e => e.startsWith('down')).length, 1);
  assert.ok(t.log.includes('move 30 0'));
});

test('two quick taps are a double-click', () => {
  const t = setup();
  t.start(1, 100, 100); t.wait(50); t.end(1); t.wait(80);
  t.start(2, 101, 100); t.wait(50); t.end(2); t.wait(1000);
  assert.deepEqual(t.log, ['down l', 'up l', 'down l', 'up l']);
});

test('a long, still touch does nothing, then allows fine movement', () => {
  const t = setup();
  t.start(1, 100, 100); t.wait(TAP_MS + 1); t.move(1, 101, 100); t.move(1, 102, 100); t.end(1); t.wait(1000);
  assert.deepEqual(t.log, ['move 1 0']);
});

test('two-finger tap right-clicks', () => {
  const t = setup();
  t.start(1, 100, 100); t.wait(20); t.start(2, 160, 100); t.wait(60); t.end(1); t.wait(10); t.end(2); t.wait(1000);
  assert.deepEqual(t.log, ['down r', 'up r']);
});

test('two fingers scroll on one axis, and a late finger does not move the cursor', () => {
  const t = setup();
  t.start(1, 100, 100); t.start(2, 160, 100);
  t.move(1, 101, 120); t.move(2, 163, 120); t.end(1); t.move(2, 200, 200); t.end(2); t.wait(1000);
  assert.deepEqual(t.log, ['scroll 0 10', 'scroll 0 10']);
});

test('losing the touch mid-drag releases the button once', () => {
  const t = setup();
  t.start(1, 100, 100); t.end(1); t.start(2, 100, 100); t.move(2, 150, 100);
  t.engine.cancel(); t.engine.cancel(); t.wait(1000);
  assert.deepEqual(t.log, ['down l', 'move 50 0', 'up l']);
});

test('outbox: keeps fractions, applies speed, and sends movement before a button', () => {
  const sent = [];
  const outbox = new Outbox(m => sent.push(m), { speed: 0.5, scrollSpeed: 1, natural: true });
  outbox.move(1, 0); outbox.flush();
  assert.deepEqual(sent, []);
  outbox.move(1, -4); outbox.down('l');
  assert.deepEqual(sent, [{ t: 'move', x: 1, y: -2 }, { t: 'down', b: 'l' }]);
});

test('outbox: natural scrolling follows the fingers; turning it off reverses it', () => {
  for (const [natural, sign] of [[true, 1], [false, -1]]) {
    const sent = [];
    const outbox = new Outbox(m => sent.push(m), { speed: 1, scrollSpeed: 1, natural });
    outbox.scroll(50, 50); outbox.flush();
    // Fingers down/right: wheel up (+y) and left (-x), so the content moves down/right.
    assert.deepEqual(sent, [{ t: 'scroll', x: -120 * sign, y: 120 * sign }]);
  }
});
