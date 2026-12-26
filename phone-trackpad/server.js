// Phone Trackpad: serves the trackpad page to a phone and turns its touches into
// mouse input on this PC. Run `node server.js` (or double-click start.cmd).
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pairingPanel } from './panel.js';
import { isWebSocketUpgrade, WebSocketConnection } from './websocket.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 8770;
const DEFAULT_DATA_FILE = join(homedir(), '.phone-trackpad', 'devices.json');
const MAX_WRONG_CODES = 5;
const MAX_CONNECTIONS = 16;

// Only these files are ever served, so a request path never reaches the file system.
const PAGES = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/gestures.js': ['gestures.js', 'text/javascript; charset=utf-8'],
};

const sha256 = (text) => createHash('sha256').update(String(text)).digest();
const sameSecret = (a, b) => timingSafeEqual(sha256(a), sha256(b));

/** Paired phones. Only hashes are stored, so the file cannot be used to connect. */
class DeviceStore {
    constructor(file) {
        this.file = file;
        this.devices = [];
        try {
            const saved = JSON.parse(readFileSync(file, 'utf8'));
            if (Array.isArray(saved)) this.devices = saved;
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn(`Ignoring unreadable ${file}: ${error.message}`);
        }
    }

    add() {
        const token = randomBytes(32).toString('base64url');
        this.devices.push({ hash: sha256(token).toString('hex'), pairedAt: new Date().toISOString() });
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, JSON.stringify(this.devices, null, 2), { mode: 0o600 });
        return token;
    }

    has(token) {
        const hash = sha256(token).toString('hex');
        return this.devices.some((device) => device.hash === hash);
    }
}

export function isLocalAddress(address = '') {
    const parts = address.replace(/^::ffff:/, '').split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
        || (a === 169 && b === 254);
}

/** Refuse names we do not answer to: a hostile site can point its own domain at this PC. */
export function isAllowedHost(host = '') {
    const name = host.replace(/:\d+$/, '').toLowerCase();
    const own = hostname().toLowerCase();
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || ['localhost', own, `${own}.local`].includes(name);
}

/** Limit and round a movement; returns null for anything that is not a number. */
function toCounts(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y].map((n) => Math.round(Math.max(-3000, Math.min(3000, n))));
}

/**
 * @param {(line: string) => void} inject receives injector.cs commands
 * @param {() => void} onPaired called when a phone has paired, which replaces the pairing code
 */
export function createTrackpadServer({
    inject,
    dataFile = DEFAULT_DATA_FILE,
    log = console.log,
    onPaired = () => {},
    idleTimeoutMs = 5000,
    authTimeoutMs = 5000,
}) {
    const store = new DeviceStore(dataFile);
    const connections = new Set();
    // Who is holding each button. Shared, so one phone (or a stale connection from the same phone
    // timing out) never lets go of a button that another connection still holds.
    const holders = { l: new Set(), r: new Set() };
    let wrongCodes = 0;
    let pairingCode = newCode();

    function newCode() {
        return String(randomInt(0, 1_000_000)).padStart(6, '0');
    }

    function press(button, connection) {
        if (holders[button].size === 0) inject(`d ${button}`);
        holders[button].add(connection);
    }

    function release(button, connection) {
        if (holders[button].delete(connection) && holders[button].size === 0) inject(`u ${button}`);
    }

    function pair(code) {
        if (wrongCodes >= MAX_WRONG_CODES) return { reason: 'locked' };
        if (!sameSecret(code, pairingCode)) {
            wrongCodes++;
            if (wrongCodes >= MAX_WRONG_CODES) {
                log('Too many wrong codes: pairing is off until you restart. Paired phones still work.');
                return { reason: 'locked' };
            }
            return { reason: 'wrong-code' };
        }
        wrongCodes = 0;
        pairingCode = newCode();
        const token = store.add();
        log('Phone paired.');
        onPaired();
        return { token };
    }

    const server = createServer((req, res) => {
        const page = PAGES[req.url.split('?')[0]];
        if (!isLocalAddress(req.socket.remoteAddress) || !isAllowedHost(req.headers.host)) {
            res.writeHead(403).end('Forbidden');
        } else if (!page || req.method !== 'GET') {
            res.writeHead(404).end('Not found');
        } else {
            res.writeHead(200, {
                'Content-Type': page[1],
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
                'X-Content-Type-Options': 'nosniff',
            }).end(readFileSync(join(HERE, 'public', page[0])));
        }
    });

    server.on('upgrade', (req, socket, head) => {
        const host = req.headers.host;
        // The Origin check stops other web pages, on any device, from using this socket.
        if (!isLocalAddress(req.socket.remoteAddress) || !isAllowedHost(host)
            || req.headers.origin !== `http://${host}` || !isWebSocketUpgrade(req)
            || connections.size >= MAX_CONNECTIONS) {
            socket.on('error', () => socket.destroy());
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }

        let trusted = false;

        const accept = (reply) => {
            trusted = true;
            clearTimeout(authTimer);
            connection.send(reply);
            log('Phone connected.');
        };
        const refuse = (reason) => {
            connection.send({ t: 'denied', reason });
            connection.close();
        };

        const connection = new WebSocketConnection(req, socket, head, {
            onMessage(text) {
                let message;
                try { message = JSON.parse(text); } catch { return connection.close(1003); }
                if (!message || typeof message !== 'object') return connection.close(1003);

                if (!trusted) {
                    if (message.t === 'auth') {
                        return store.has(message.token) ? accept({ t: 'ready' }) : refuse('unknown-device');
                    }
                    if (message.t === 'pair') {
                        const { token, reason } = pair(message.code);
                        return token ? accept({ t: 'ready', token }) : refuse(reason);
                    }
                    return connection.close(1008);
                }

                const button = message.b === 'l' || message.b === 'r' ? message.b : null;
                if (message.t === 'move' || message.t === 'scroll') {
                    const counts = toCounts(message.x, message.y);
                    if (counts) inject(`${message.t === 'move' ? 'm' : 's'} ${counts.join(' ')}`);
                } else if (message.t === 'down' && button) {
                    press(button, connection);
                } else if (message.t === 'up' && button) {
                    release(button, connection);
                } else if (message.t === 'ping') {
                    connection.send({ t: 'pong' });
                }
            },
            onClose() {
                clearTimeout(authTimer);
                connections.delete(connection);
                // Wi-Fi dropped mid-drag: let go, or the PC is left with a stuck button.
                for (const button of Object.keys(holders)) release(button, connection);
                if (trusted) log('Phone disconnected.');
            },
        });
        const authTimer = setTimeout(() => connection.close(1008), authTimeoutMs);
        connections.add(connection);
        connection.start();
    });

    // Phones ping every second or so; silence means the link is dead.
    const idleTimer = setInterval(() => {
        for (const connection of connections) {
            if (Date.now() - connection.lastSeen > idleTimeoutMs) connection.socket.destroy();
        }
    }, Math.min(1000, idleTimeoutMs / 2));

    return {
        server,
        get pairingCode() { return pairingCode; },
        listen: (port, host = '0.0.0.0') => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => resolve(server.address().port));
        }),
        close: () => new Promise((resolve) => {
            clearInterval(idleTimer);
            for (const connection of connections) connection.socket.destroy();
            server.close(resolve);
            server.closeAllConnections();
        }),
    };
}

/** Start the Windows mouse helper; resolves to a function that takes command lines. */
export function startInjector({ onExit }) {
    const source = join(HERE, 'injector.cs').replaceAll("'", "''");
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference='Stop'; Add-Type -Path '${source}'; [TrackpadInjector]::Run()`],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });

    child.stdin.on('error', () => {}); // Reported through 'exit'.
    child.on('exit', onExit);
    return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', () => reject(new Error('The mouse helper stopped before it was ready.')));
        child.stdout.once('data', () => resolve({
            inject: (line) => child.stdin.write(`${line}\n`),
            stop: () => child.stdin.end(),
        }));
    });
}

function lanAddresses() {
    return Object.entries(networkInterfaces())
        .filter(([name]) => !/vEthernet|WSL|VirtualBox|VMware|Loopback/i.test(name))
        .flatMap(([, addresses]) => addresses)
        .filter((a) => a.family === 'IPv4' && !a.internal && isLocalAddress(a.address)
            && !a.address.startsWith('169.254.'))
        .map((a) => a.address);
}

async function main() {
    const { values } = parseArgs({
        options: {
            port: { type: 'string', default: String(DEFAULT_PORT) },
            'dry-run': { type: 'boolean', default: false },
            forget: { type: 'boolean', default: false },
        },
    });
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port: ${values.port}`);

    if (values.forget) {
        rmSync(DEFAULT_DATA_FILE, { force: true });
        console.log('Forgot all paired phones.');
        return;
    }

    let stopping = false;
    let inject = (line) => console.log(`[dry run] ${line}`);
    if (!values['dry-run']) {
        if (process.platform !== 'win32') throw new Error('Mouse control needs Windows. Use --dry-run to try the page.');
        const helper = await startInjector({
            onExit: () => {
                if (stopping) return;
                console.error('The mouse helper stopped. Start the trackpad again.');
                process.exit(1);
            },
        });
        inject = helper.inject;
    }

    const showPanel = () => console.log(`\n${pairingPanel({
        addresses: lanAddresses(),
        port,
        code: trackpad.pairingCode,
        columns: process.stdout.isTTY ? process.stdout.columns : undefined,
    })}\n`);
    const interactive = process.stdin.isTTY && process.stdout.isTTY;
    const trackpad = createTrackpadServer({
        inject,
        onPaired: () => (interactive ? console.log('Press Enter to show a code for another phone.') : showPanel()),
    });
    // Closing the connections releases any held button before the mouse helper goes.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
        process.on(signal, async () => {
            stopping = true;
            await trackpad.close();
            process.exit(0);
        });
    }
    try {
        await trackpad.listen(port);
    } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        throw new Error(`Port ${port} is in use. Is the trackpad already running? Otherwise try --port ${port + 1}`);
    }

    showPanel();
    // A code works once, so the panel goes stale after pairing; Enter draws a current one.
    if (interactive) process.stdin.on('data', showPanel);
}

const isMain = process.argv[1]
    && realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
