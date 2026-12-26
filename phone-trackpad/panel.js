// The panels shown in the PC's terminal: QR code on the left, instructions beside it.
import { encodeQr, renderQr } from './qr.js';

const GAP = 3;
const bold = (text) => `\x1b[1m${text}\x1b[0m`;
const dim = (text) => `\x1b[2m${text}\x1b[0m`;
const visibleLength = (text) => text.replace(/\x1b\[[\d;]*m/g, '').length;

function besideQr(link, text, columns) {
    const qr = renderQr(encodeQr(link)).split('\n');
    const qrWidth = visibleLength(qr[0]);
    const textWidth = Math.max(...text.map(visibleLength));

    if (columns < qrWidth + GAP + textWidth) return [...qr, '', ...text].join('\n');
    const top = Math.max(0, Math.floor((qr.length - text.length) / 2));
    return Array.from({ length: Math.max(qr.length, top + text.length) }, (_, i) => (
        `${qr[i] ?? ' '.repeat(qrWidth)}${' '.repeat(GAP)}${text[i - top] ?? ''}`.trimEnd()
    )).join('\n');
}

/**
 * Connect a phone that already has the certificate.
 * @param {string[]} addresses this PC's network addresses; the QR code uses the first
 * @param {number} [columns] terminal width; leave out when the output is not a terminal
 */
export function pairingPanel({ addresses, port, code, columns }) {
    const urls = addresses.map((address) => `https://${address}:${port}`);
    if (!columns) return `Open on your phone: ${urls.join(' or ')}\nPairing code: ${code}`;

    // The code goes after the #, which browsers never send over the network.
    return besideQr(`${urls[0]}/#${code}`, [
        bold('Phone Trackpad'),
        '',
        'Scan to connect your phone.',
        dim('It must be on the same network as this PC.'),
        '',
        dim('Or open'),
        ...urls,
        dim('and enter'),
        bold(code),
        '',
        dim('New phone? Type s and Enter. Ctrl+C to stop.'),
    ], columns);
}

/** Put the certificate on a phone. No pairing code here: this link is not encrypted. */
export function setupPanel({ address, port, fingerprint, columns }) {
    const url = `http://${address}:${port}`;
    if (!columns) return `First, on a new phone, open: ${url}\nCertificate fingerprint (SHA-256): ${fingerprint}`;

    return besideQr(url, [
        bold('Set up a phone (once)'),
        '',
        '1. Scan this and follow the steps.',
        dim(`   ${url}`),
        '2. Check that the certificate on the phone',
        '   has this SHA-256 fingerprint:',
        // 8 of the 32 bytes per line
        ...fingerprint.match(/(?:\w\w:?){8}/g).map((line) => `   ${bold(line)}`),
        '3. Open the trackpad on the phone.',
        '   Its pairing code then appears here.',
    ], columns);
}
