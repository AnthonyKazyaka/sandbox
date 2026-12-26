// The PC's own HTTPS certificate. Public certificates are not issued for home network addresses, so
// this makes a small certificate authority (CA), signs one certificate with it, and forgets the CA's
// key. Installing the CA on a phone therefore lets it recognise this PC and nothing else.
//
// Node does all the cryptography; the code below only writes the X.509 format (RFC 5280) around it.
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;
const VALID_DAYS = 820; // iPhones refuse more than 825.

// --- DER ------------------------------------------------------------------------------------------

function der(tag, ...contents) {
    const body = Buffer.concat(contents);
    if (body.length < 128) return Buffer.concat([Buffer.from([tag, body.length]), body]);
    const size = body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
    return Buffer.concat([Buffer.from([tag, ...size]), body]);
}
const sequence = (...items) => der(0x30, ...items);
const octets = (content) => der(0x04, content);
const bits = (content, unused = 0) => der(0x03, Buffer.from([unused]), content);
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

function oid(dotted) {
    const [first, second, ...rest] = dotted.split('.').map(Number);
    const bytes = [first * 40 + second];
    for (const part of rest) {
        const groups = [part & 0x7f];
        for (let n = part >>> 7; n; n >>>= 7) groups.unshift((n & 0x7f) | 0x80);
        bytes.push(...groups);
    }
    return der(0x06, Buffer.from(bytes));
}

const time = (date) => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]|\.\d+/g, '').slice(2)}`));
const commonName = (text) => sequence(der(0x31, sequence(oid('2.5.4.3'), der(0x0c, Buffer.from(text)))));
const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [TRUE] : []), octets(value));

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));

function certificate({ subject, issuer, publicKey, signingKey, from, to, extensions }) {
    const serial = randomBytes(16);
    serial[0] = (serial[0] & 0x7f) | 0x40; // Positive, and never starts with a zero byte.
    const body = sequence(
        der(0xa0, der(0x02, Buffer.from([2]))), // Version 3
        der(0x02, serial),
        ECDSA_SHA256,
        commonName(issuer),
        sequence(time(from), time(to)),
        commonName(subject),
        publicKey,
        der(0xa3, sequence(...extensions)),
    );
    return new X509Certificate(sequence(body, ECDSA_SHA256, bits(sign('sha256', body, signingKey)))).toString();
}

// --- Certificates ---------------------------------------------------------------------------------

/** Create a CA and a certificate for these IPv4 addresses and host names. */
export function createIdentity({ addresses, names = [], label, now = Date.now() }) {
    const newKey = () => {
        const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const spki = publicKey.export({ type: 'spki', format: 'der' });
        return { privateKey, spki, id: createHash('sha256').update(spki).digest().subarray(0, 20) };
    };
    const ca = newKey();
    const server = newKey();
    // A phone's clock may be a little behind.
    const dates = { from: new Date(now - DAY_MS), to: new Date(now + VALID_DAYS * DAY_MS) };
    const caName = `Phone Trackpad on ${label}`;

    return {
        addresses,
        key: server.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        cert: certificate({
            subject: label, issuer: caName, publicKey: server.spki, signingKey: ca.privateKey, ...dates,
            extensions: [
                extension('2.5.29.19', true, sequence()), // Not a CA
                extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)), // digitalSignature
                extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))), // serverAuth
                extension('2.5.29.35', false, sequence(der(0x80, ca.id))),
                extension('2.5.29.17', false, sequence(
                    ...addresses.map((address) => der(0x87, Buffer.from(address.split('.').map(Number)))),
                    ...names.map((name) => der(0x82, Buffer.from(name))),
                )),
            ],
        }),
        ca: certificate({
            subject: caName, issuer: caName, publicKey: ca.spki, signingKey: ca.privateKey, ...dates,
            extensions: [
                extension('2.5.29.19', true, sequence(TRUE, der(0x02, Buffer.from([0])))), // CA, no sub-CAs
                extension('2.5.29.15', true, bits(Buffer.from([0x04]), 2)), // keyCertSign
                extension('2.5.29.14', false, octets(ca.id)),
            ],
        }),
    };
}

/** The saved certificate, or a new one if there is none, it has expired, or `renew` is set. */
export function loadIdentity(file, { renew = false, ...details }) {
    if (!renew) {
        try {
            const saved = JSON.parse(readFileSync(file, 'utf8'));
            if (Array.isArray(saved.addresses) && Date.parse(new X509Certificate(saved.cert).validTo) > Date.now()) {
                return saved;
            }
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn(`Replacing unreadable ${file}: ${error.message}`);
        }
    }
    const identity = createIdentity(details);
    save(file, identity);
    return identity;
}

/** Remember that a phone has opened the encrypted page, so it must have the certificate. */
export function markInstalled(file, identity) {
    if (identity.installed) return;
    identity.installed = true;
    save(file, identity);
}

function save(file, identity) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(identity, null, 2), { mode: 0o600 });
    chmodSync(file, 0o600); // `mode` does not change a file that exists already.
}

/** What Android shows as the "SHA-256 fingerprint". */
export const fingerprint = (pem) => new X509Certificate(pem).fingerprint256;
