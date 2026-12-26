// The pairing panel shown in the PC's terminal: QR code on the left, instructions beside it.
import { encodeQr, renderQr } from './qr.js';

const GAP = 3;
const bold = (text) => `\x1b[1m${text}\x1b[0m`;
const dim = (text) => `\x1b[2m${text}\x1b[0m`;
const visibleLength = (text) => text.replace(/\x1b\[[\d;]*m/g, '').length;

/**
 * @param {string[]} addresses this PC's network addresses; the QR code uses the first
 * @param {number} [columns] terminal width; leave out when the output is not a terminal
 */
export function pairingPanel({ addresses, port, code, columns }) {
    const urls = addresses.map((address) => `http://${address}:${port}`);
    if (!urls.length) return 'No local network found. Connect this PC to your network and restart.';
    if (!columns) return `Open on your phone: ${urls.join(' or ')}\nPairing code: ${code}`;

    const text = [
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
        dim('Ctrl+C to stop'),
    ];
    // The code goes after the #, which browsers never send over the network.
    const qr = renderQr(encodeQr(`${urls[0]}/#${code}`)).split('\n');
    const qrWidth = visibleLength(qr[0]);
    const textWidth = Math.max(...text.map(visibleLength));

    if (columns < qrWidth + GAP + textWidth) return [...qr, '', ...text].join('\n');
    const top = Math.max(0, Math.floor((qr.length - text.length) / 2));
    return Array.from({ length: Math.max(qr.length, top + text.length) }, (_, i) => (
        `${qr[i] ?? ' '.repeat(qrWidth)}${' '.repeat(GAP)}${text[i - top] ?? ''}`.trimEnd()
    )).join('\n');
}
