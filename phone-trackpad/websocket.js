// The small part of RFC 6455 the trackpad needs: short, unfragmented text messages.
// Anything else closes the connection.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 1024;
const OP = { TEXT: 1, CLOSE: 8, PING: 9, PONG: 10 };

export function isWebSocketUpgrade(req) {
    return String(req.headers.upgrade).toLowerCase() === 'websocket'
        && req.headers['sec-websocket-version'] === '13'
        && /^[A-Za-z0-9+/]{22}==$/.test(req.headers['sec-websocket-key'] || '');
}

function encodeFrame(opcode, payload) {
    const header = payload.length < 126
        ? Buffer.from([0x80 | opcode, payload.length])
        : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
    return Buffer.concat([header, payload]);
}

export class WebSocketConnection {
    constructor(req, socket, head, { onMessage, onClose }) {
        this.socket = socket;
        this.onMessage = onMessage;
        this.buffer = head;
        this.closing = false;
        this.lastSeen = Date.now();

        const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID).digest('base64');
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
            + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
        socket.setNoDelay(true);
        socket.setTimeout(0);
        socket.on('error', () => socket.destroy());
        // HTTP sockets stay half-open by default, which would hide a phone that has gone.
        socket.on('end', () => socket.destroy());
        socket.on('close', () => { this.closing = true; onClose(); });
        socket.on('data', (chunk) => {
            this.lastSeen = Date.now();
            this.buffer = Buffer.concat([this.buffer, chunk]);
            this.readFrames();
        });
    }

    /** Begin parsing; separate from the constructor so the caller holds the connection first. */
    start() {
        this.readFrames();
    }

    send(message) {
        if (!this.closing) this.socket.write(encodeFrame(OP.TEXT, Buffer.from(JSON.stringify(message))));
    }

    close(code = 1000) {
        if (this.closing) return;
        this.closing = true;
        this.socket.end(encodeFrame(OP.CLOSE, Buffer.from([code >> 8, code & 0xff])));
        // Do not wait forever for a peer that never closes its side.
        setTimeout(() => this.socket.destroy(), 1000).unref();
    }

    readFrames() {
        while (!this.closing && this.buffer.length >= 2) {
            const [first, second] = this.buffer;
            const opcode = first & 0x0f;
            let length = second & 0x7f;
            let offset = 2;
            if (length === 126) {
                if (this.buffer.length < 4) return;
                length = this.buffer.readUInt16BE(2);
                offset = 4;
            }
            if (length > MAX_PAYLOAD) return this.close(1009);
            // Require: final fragment, no extension bits, masked (as all clients must).
            if ((first & 0xf0) !== 0x80 || !(second & 0x80)) return this.close(1002);
            if (this.buffer.length < offset + 4 + length) return;

            const mask = this.buffer.subarray(offset, offset + 4);
            const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + length));
            for (let i = 0; i < length; i++) payload[i] ^= mask[i & 3];
            this.buffer = this.buffer.subarray(offset + 4 + length);

            if (opcode === OP.TEXT) this.onMessage(payload.toString('utf8'));
            else if (opcode === OP.PING) this.socket.write(encodeFrame(OP.PONG, payload));
            else if (opcode === OP.CLOSE) return this.close();
            else if (opcode !== OP.PONG) return this.close(1003);
        }
    }
}
