// Phone Trackpad certificate: what it is valid for, and when it is replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIdentity, fingerprint, loadIdentity, markInstalled } from '../../phone-trackpad/certificate.js';

const details = { addresses: ['192.168.1.50', '10.0.0.2'], names: ['my-pc', 'my-pc.local'], label: 'MY-PC' };
const DAY = 24 * 60 * 60 * 1000;

test('the certificate is for this PC only, and signed by the one the phone installs', () => {
  const identity = createIdentity(details);
  const [cert, ca] = [new X509Certificate(identity.cert), new X509Certificate(identity.ca)];
  assert.equal(cert.subjectAltName, 'IP Address:192.168.1.50, IP Address:10.0.0.2, DNS:my-pc, DNS:my-pc.local');
  assert.ok(cert.checkIP('10.0.0.2'));
  assert.equal(cert.checkIP('192.168.1.51'), undefined);
  assert.ok(cert.checkIssued(ca) && cert.verify(ca.publicKey));
  assert.ok(ca.verify(ca.publicKey));
  assert.deepEqual([cert.ca, ca.ca], [false, true]);
  assert.match(fingerprint(identity.ca), /^([\dA-F]{2}:){31}[\dA-F]{2}$/);
  assert.ok((Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / DAY <= 825);
});

test('the key that could sign more certificates is not kept', () => {
  const identity = createIdentity(details);
  assert.deepEqual(Object.keys(identity).sort(), ['addresses', 'ca', 'cert', 'key']);
  const key = createPrivateKey(identity.key);
  assert.ok(new X509Certificate(identity.cert).checkPrivateKey(key));
  assert.ok(!new X509Certificate(identity.ca).checkPrivateKey(key));
  assert.ok(!identity.ca.includes('PRIVATE'));
});

test('a saved certificate is reused until it is renewed, expires or is damaged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackpad-'));
  const file = path.join(dir, 'sub', 'certificate.json');
  const warn = console.warn;
  console.warn = () => {};
  try {
    const first = loadIdentity(file, details);
    assert.ok(!first.installed);
    markInstalled(file, first);
    // Another address does not replace it: that would disconnect every phone.
    const again = loadIdentity(file, { ...details, addresses: ['10.9.9.9'] });
    assert.deepEqual([again.ca, again.addresses, again.installed], [first.ca, details.addresses, true]);

    const renewed = loadIdentity(file, { ...details, renew: true });
    assert.notEqual(renewed.ca, first.ca);
    assert.ok(!renewed.installed, 'phones need the new one');

    const expired = createIdentity({ ...details, now: Date.now() - 821 * DAY });
    fs.writeFileSync(file, JSON.stringify(expired));
    const fresh = loadIdentity(file, details);
    assert.notEqual(fresh.ca, expired.ca);
    assert.equal(loadIdentity(file, details).ca, fresh.ca);
    fs.writeFileSync(file, 'not json');
    assert.notEqual(loadIdentity(file, details).ca, fresh.ca);
  } finally {
    console.warn = warn;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
