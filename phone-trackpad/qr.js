// A small QR encoder: byte mode, error correction level L, versions 1-5 (up to 106 bytes).
// That covers a short link, and keeps every code to a single error-correction block.
//
// The arithmetic and the format bits follow Project Nayuki's QR Code generator, used under this license:
//
//   Copyright (c) Project Nayuki. (MIT License)
//   https://www.nayuki.io/page/qr-code-generator-library
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of
//   this software and associated documentation files (the "Software"), to deal in
//   the Software without restriction, including without limitation the rights to
//   use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
//   the Software, and to permit persons to whom the Software is furnished to do so,
//   subject to the following conditions:
//   - The above copyright notice and this permission notice shall be included in
//     all copies or substantial portions of the Software.
//   - The Software is provided "as is", without warranty of any kind, express or
//     implied, including but not limited to the warranties of merchantability,
//     fitness for a particular purpose and noninfringement. In no event shall the
//     authors or copyright holders be liable for any claim, damages or other
//     liability, whether in an action of contract, tort or otherwise, arising from,
//     out of or in connection with the Software or the use or other dealings in the
//     Software.

const DATA_CODEWORDS = [19, 34, 55, 80, 108];
const ECC_CODEWORDS = [7, 10, 15, 20, 26];

const MASKS = [
    (x, y) => (x + y) % 2 === 0,
    (x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0,
    (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

/** Multiply in GF(256) with the QR polynomial. */
function multiply(a, b) {
    let result = 0;
    for (let bit = 7; bit >= 0; bit--) {
        result = (result << 1) ^ ((result >> 7) * 0x11d);
        if ((b >> bit) & 1) result ^= a;
    }
    return result;
}

function errorCorrection(data, count) {
    const divisor = [...Array(count - 1).fill(0), 1];
    for (let i = 0, root = 1; i < count; i++, root = multiply(root, 2)) {
        for (let j = 0; j < count; j++) {
            divisor[j] = multiply(divisor[j], root) ^ (divisor[j + 1] ?? 0);
        }
    }
    const remainder = Array(count).fill(0);
    for (const byte of data) {
        const factor = byte ^ remainder.shift();
        remainder.push(0);
        divisor.forEach((d, i) => { remainder[i] ^= multiply(d, factor); });
    }
    return remainder;
}

function encodeData(bytes, capacity) {
    let bits = '0100' + bytes.length.toString(2).padStart(8, '0');
    for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
    bits += '0'.repeat(Math.min(4, capacity * 8 - bits.length));
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
    const data = bits.match(/.{8}/g).map((byte) => parseInt(byte, 2));
    for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);
    return data;
}

/** The standard's readability score; lower is better. */
function penalty(grid) {
    const size = grid.length;
    const lines = [...grid, ...grid.map((_, x) => grid.map((row) => row[x]))]
        .map((line) => line.map(Number).join(''));
    let score = 0;
    for (const line of lines) {
        for (const run of line.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
        score += 40 * (line.match(/(?=10111010000|00001011101)/g) ?? []).length;
    }
    for (let y = 1; y < size; y++) {
        for (let x = 1; x < size; x++) {
            const dark = grid[y][x];
            if (dark === grid[y - 1][x] && dark === grid[y][x - 1] && dark === grid[y - 1][x - 1]) score += 3;
        }
    }
    const darkShare = grid.flat().filter(Boolean).length / size ** 2;
    return score + 10 * Math.floor(Math.abs(darkShare - 0.5) * 20);
}

/** Returns rows of booleans, true meaning dark. `mask` is chosen automatically unless given. */
export function encodeQr(text, mask = null) {
    const bytes = new TextEncoder().encode(text);
    const version = DATA_CODEWORDS.findIndex((capacity) => bytes.length + 2 <= capacity) + 1;
    if (version === 0) throw new RangeError('Text is too long for this QR encoder.');

    const size = 17 + 4 * version;
    const grid = Array.from({ length: size }, () => Array(size).fill(null));
    const set = (x, y, dark) => { if (grid[y]?.[x] !== undefined) grid[y][x] = Boolean(dark); };

    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
        for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const ring = Math.max(Math.abs(dx), Math.abs(dy));
                set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
            }
        }
    }
    if (version > 1) {
        for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
                set(size - 7 + dx, size - 7 + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        }
    }
    for (let i = 8; i < size - 8; i++) {
        set(i, 6, i % 2 === 0);
        set(6, i, i % 2 === 0);
    }

    const drawFormat = (maskIndex) => {
        const data = (0b01 << 3) | maskIndex; // 01 = level L
        let remainder = data;
        for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >> 9) * 0x537);
        const bits = ((data << 10) | remainder) ^ 0x5412;
        for (let i = 0; i < 15; i++) {
            const dark = (bits >> i) & 1;
            if (i < 8) {
                set(8, i < 6 ? i : i + 1, dark);
                set(size - 1 - i, 8, dark);
            } else {
                set(i === 8 ? 7 : 14 - i, 8, dark);
                set(8, size - 15 + i, dark);
            }
        }
        set(8, size - 8, true);
    };
    drawFormat(0); // Reserves the space; redrawn below for the chosen mask.

    const data = encodeData(bytes, DATA_CODEWORDS[version - 1]);
    const codewords = [...data, ...errorCorrection(data, ECC_CODEWORDS[version - 1])];
    const cells = []; // Free cells in reading order: two columns at a time, right to left, zigzagging.
    for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
        if (right === 6) right = 5; // Skip the timing column.
        for (let i = 0; i < size; i++) {
            const y = up ? size - 1 - i : i;
            for (const x of [right, right - 1]) if (grid[y][x] === null) cells.push([x, y]);
        }
    }

    const draw = (maskIndex) => {
        drawFormat(maskIndex);
        cells.forEach(([x, y], i) => {
            const bit = ((codewords[i >> 3] ?? 0) >> (7 - (i & 7))) & 1;
            grid[y][x] = Boolean(bit) !== MASKS[maskIndex](x, y);
        });
        return grid;
    };
    const best = mask ?? MASKS.map((_, i) => [penalty(draw(i)), i]).sort((a, b) => a[0] - b[0])[0][1];
    return draw(best);
}

/** Draw for a terminal, two rows per line, always black on white whatever the terminal's theme. */
export function renderQr(grid, margin = 2) {
    const end = grid.length + margin;
    const dark = (x, y) => grid[y]?.[x] === true;
    const lines = [];
    for (let y = -margin; y < end; y += 2) {
        let line = '';
        for (let x = -margin; x < end; x++) {
            line += dark(x, y) ? (dark(x, y + 1) ? '█' : '▀') : (dark(x, y + 1) ? '▄' : ' ');
        }
        // The height is odd, so the last line is only half a line of white margin.
        lines.push(y + 1 < end ? `\x1b[38;5;16;48;5;231m${line}\x1b[0m` : `\x1b[38;5;231m${'▀'.repeat(line.length)}\x1b[0m`);
    }
    return lines.join('\n');
}
