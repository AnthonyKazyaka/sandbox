// Phone Trackpad QR code: the encoder's output and how it is drawn in a terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pairingPanel, setupPanel } from '../../phone-trackpad/panel.js';
import { encodeQr, renderQr } from '../../phone-trackpad/qr.js';

const LINK = 'http://192.168.1.50:8770/#123456';

test('encodes a link exactly as an independent encoder does', () => {
  // Hash of the modules from qrcode-terminal 0.12 (version 2, level L, mask 0) for the same text.
  const modules = encodeQr(LINK, 0).flat().map(Number).join('');
  assert.equal(createHash('sha256').update(modules).digest('hex'),
    '83f233c4b60f4c0c432922ecd50847e3c93f2b66e082a52bbea3a3a492766b35');
});

test('grows with the text and refuses text that does not fit', () => {
  assert.deepEqual([17, 18, 33, 54, 79, 106].map(n => encodeQr('x'.repeat(n)).length), [21, 25, 29, 33, 37, 37]);
  assert.throws(() => encodeQr('x'.repeat(107)), RangeError);
});

const plain = text => text.replace(/\x1b\[[\d;]*m/g, '');

test('the terminal drawing shows every module inside a white margin', () => {
  const grid = encodeQr(LINK);
  const lines = renderQr(grid).split('\n');
  // The last line is half margin, half terminal background, so it has no modules.
  assert.match(plain(lines.pop()), /^▀+$/);
  const rows = lines.flatMap(line => {
    const cells = [...plain(line)];
    return [cells.map(c => '█▀'.includes(c)), cells.map(c => '█▄'.includes(c))];
  });
  const size = grid.length;
  assert.deepEqual([rows.length, rows[0].length], [size + 3, size + 4]);
  rows.forEach((row, y) => row.forEach((dark, x) => {
    assert.equal(dark, grid[y - 2]?.[x - 2] ?? false, `module ${x - 2},${y - 2}`);
  }));
});

test('the pairing panel fits the terminal: side by side when wide, stacked when narrow, plain when piped', () => {
  const options = { addresses: ['192.168.1.50', '10.0.0.2'], port: 8770, code: '012345' };
  const height = columns => {
    const lines = plain(pairingPanel({ ...options, columns })).split('\n');
    assert.ok(Math.max(...lines.map(l => l.length)) <= columns, `fits ${columns} columns`);
    for (const part of ['https://192.168.1.50:8770', 'https://10.0.0.2:8770', '012345']) {
      assert.ok(lines.some(l => l.includes(part)), part);
    }
    return lines.length;
  };
  assert.equal(height(80), 17);
  assert.ok(height(50) > 20);
  assert.equal(pairingPanel(options),
    'Open on your phone: https://192.168.1.50:8770 or https://10.0.0.2:8770\nPairing code: 012345');
});

test('the setup panel shows the whole fingerprint', () => {
  const fingerprint = Array.from({ length: 32 }, (_, i) => (i + 100).toString(16).toUpperCase()).join(':');
  const options = { address: '192.168.1.50', port: 8770, fingerprint };
  for (const columns of [80, 50]) {
    const text = plain(setupPanel({ ...options, columns }));
    assert.ok(Math.max(...text.split('\n').map(l => l.length)) <= columns, `fits ${columns} columns`);
    assert.equal(text.match(/(?:[\dA-F]{2}:){7}[\dA-F]{2}:?/g).join(''), fingerprint);
    assert.ok(text.includes('http://192.168.1.50:8770'));
  }
  assert.ok(setupPanel(options).includes(fingerprint));
});
