// Phone Trackpad: serves the trackpad page to a phone and turns its touches into
// mouse and keyboard input on this PC. Run `node server.js` (or double-click start.cmd).
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { fingerprint, loadIdentity, markInstalled } from './certificate.js';
import { pairingPanel, setupPanel } from './panel.js';
import { isWebSocketUpgrade, WebSocketConnection } from './websocket.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PORT = 8770;
const DATA_DIR = join(homedir(), '.phone-trackpad');
const DEFAULT_DATA_FILE = join(DATA_DIR, 'devices.json');
const CERTIFICATE_FILE = join(DATA_DIR, 'certificate.json');
const TLS_HANDSHAKE = 0x16; // The first byte of every HTTPS connection, and of no HTTP request.
const MAX_WRONG_CODES = 5;
const MAX_CONNECTIONS = 16;

// Only these files are ever served, so a request path never reaches the file system.
const PAGES = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/style.css': ['style.css', 'text/css; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/gestures.js': ['gestures.js', 'text/javascript; charset=utf-8'],
    '/typing.js': ['typing.js', 'text/javascript; charset=utf-8'],
};

/** Changes whenever a page file does, so a page left open on a phone can tell that it is outdated. */
function pageVersion() {
    const hash = createHash('sha256');
    for (const [file] of Object.values(PAGES)) hash.update(readFileSync(join(HERE, 'public', file)));
    return hash.digest('hex').slice(0, 16);
}

// Over plain HTTP there is only what a phone needs before it trusts the certificate.
const SETUP_PAGES = { '/': ['setup.html', 'text/html; charset=utf-8'], '/style.css': PAGES['/style.css'] };

const KEYS = new Set(['enter', 'tab', 'backspace', 'delete', 'esc', 'left', 'up', 'right', 'down', 'home', 'end', 'win']);
const MODIFIERS = { ctrl: 'c', alt: 'a', shift: 's', win: 'w' };
const MAX_KEY_REPEAT = 5000;

const PASTE_KINDS = new Map([['text/plain', 'text'], ['image/png', 'image']]);
const MAX_PASTE_BYTES = 32 * 1024 * 1024; // Also in public/app.js

const sha256 = (text) => createHash('sha256').update(text).digest();
const sameSecret = (a, b) => timingSafeEqual(sha256(a), sha256(b));

/**
 * Paired phones. Only hashes are stored, so the file cannot be used to connect. It is read every
 * time, because `--forget` may have removed it since.
 */
class DeviceStore {
    constructor(file) {
        this.file = file;
    }

    read() {
        try {
            const saved = JSON.parse(readFileSync(this.file, 'utf8'));
            // Before HTTPS the file was a bare list. Those keys crossed the network unencrypted, so
            // they no longer count.
            if (Array.isArray(saved?.devices)) return saved.devices;
        } catch (error) {
            if (error.code !== 'ENOENT') console.warn(`Ignoring unreadable ${this.file}: ${error.message}`);
        }
        return [];
    }

    add() {
        const token = randomBytes(32).toString('base64url');
        const devices = [...this.read(), { hash: sha256(token).toString('hex'), pairedAt: new Date().toISOString() }];
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(this.file, JSON.stringify({ devices }, null, 2), { mode: 0o600 });
        return token;
    }

    has(token) {
        if (typeof token !== 'string') return false;
        const hash = sha256(token).toString('hex');
        return this.read().some((device) => device.hash === hash);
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

/** Text as injector.cs reads it: always one line, and the same in every console encoding. */
const escapeText = (text) => text.replace(/[^ -~]|\\/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The injector command for a typing message, or null if it makes no sense. */
function toTyping({ t, s, k, m = [], n = 1 }) {
    if (t === 'text') {
        if (typeof s !== 'string') return null;
        // Only new lines and tabs have a meaning when typed; drop the other control characters.
        const text = s.replace(/\r\n?/g, '\n').replace(/[\0-\x08\x0b-\x1f\x7f]/g, '');
        return text ? `t ${escapeText(text)}` : null;
    }
    if (typeof k !== 'string' || !(KEYS.has(k) || /^[^\0-\x1f\x7f]$/.test(k))) return null;
    if (!Array.isArray(m) || !m.every((name) => typeof name === 'string' && Object.hasOwn(MODIFIERS, name))) return null;
    if (!Number.isInteger(n) || n < 1) return null;
    const key = k === ' ' ? '\\u0020' : escapeText(k);
    const modifiers = [...new Set(m)].map((name) => MODIFIERS[name]).join('') || '-';
    return `k ${key} ${modifiers} ${Math.min(n, MAX_KEY_REPEAT)}`;
}

/**
 * @param {(line: string) => void} inject receives injector.cs commands
 * @param {(kind: 'text' | 'image', content: Buffer) => Promise<boolean>} paste resolves to whether it worked
 * @param {{key: string, cert: string, ca: string}} identity from certificate.js
 * @param {() => void} onOpened called when a device has loaded the trackpad page over HTTPS
 * @param {() => void} onPaired called when a phone has paired, which replaces the pairing code
 */
export function createTrackpadServer({
    inject,
    paste = async () => false,
    identity,
    dataFile = DEFAULT_DATA_FILE,
    log = console.log,
    onOpened = () => {},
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
        if (typeof code !== 'string' || !sameSecret(code, pairingCode)) {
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

    /** Answer from the listed pages, or with what `special` returns for a path. */
    const serve = (pages, special = () => null) => (req, res) => {
        const path = req.url.split('?')[0];
        if (!isLocalAddress(req.socket.remoteAddress) || !isAllowedHost(req.headers.host)) {
            return res.writeHead(403).end('Forbidden');
        }
        const page = Object.hasOwn(pages, path) ? pages[path] : null;
        const { status = 200, headers, body } = (req.method === 'GET' && (page
            ? { headers: { 'Content-Type': page[1] }, body: readFileSync(join(HERE, 'public', page[0])) }
            : special(path, req))) || { status: 404, body: 'Not found' };
        res.writeHead(status, {
            'Cache-Control': 'no-store',
            'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
            'X-Content-Type-Options': 'nosniff',
            ...headers,
        }).end(body);
    };

    /** Take text or a picture to paste, which is too big for the trackpad connection. */
    async function receivePaste(req, res) {
        const answer = (status) => {
            res.writeHead(status, { 'Cache-Control': 'no-store', Connection: 'close' }).end();
            req.resume(); // Ignore the rest of a refused upload.
        };
        const { host, origin, authorization = '' } = req.headers;
        const kind = PASTE_KINDS.get(req.headers['content-type']?.split(';')[0]);
        if (!isLocalAddress(req.socket.remoteAddress) || !isAllowedHost(host) || origin !== `https://${host}`
            || !store.has(authorization.replace(/^Bearer /, ''))) return answer(403);
        if (!kind) return answer(415);

        const chunks = [];
        let size = 0;
        try {
            for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                if (size > MAX_PASTE_BYTES) return answer(413);
                chunks.push(chunk);
            }
        } catch {
            return res.destroy(); // The phone went away.
        }
        if (!size) return answer(400);
        answer(await paste(kind, Buffer.concat(chunks)) ? 204 : 502);
    }

    const servePages = serve(PAGES);
    const server = createHttpsServer({ key: identity.key, cert: identity.cert }, (req, res) => {
        if (req.method === 'POST' && req.url === '/paste') return receivePaste(req, res);
        servePages(req, res);
        if (req.url === '/' && res.statusCode === 200) onOpened();
    });
    const setupServer = createHttpServer(serve(SETUP_PAGES, (path, req) => {
        if (path === '/open') return { status: 302, headers: { Location: `https://${req.headers.host}/` } };
        if (path !== '/phone-trackpad.crt') return null;
        return {
            headers: {
                // Not the certificate type: Android would open it and only say to use Settings instead.
                'Content-Type': 'application/octet-stream',
                'Content-Disposition': 'attachment; filename="phone-trackpad.crt"',
            },
            body: identity.ca,
        };
    }));

    // One port for both, so an address typed without https:// still leads somewhere useful.
    const sockets = new Set();
    const front = createNetServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => socket.destroy());
        const silent = setTimeout(() => socket.destroy(), authTimeoutMs);
        socket.on('close', () => clearTimeout(silent));
        socket.once('data', (chunk) => {
            clearTimeout(silent);
            socket.pause();
            socket.unshift(chunk);
            const secure = chunk[0] === TLS_HANDSHAKE;
            (secure ? server : setupServer).emit('connection', socket);
            if (!secure) socket.resume();
        });
    });

    server.on('upgrade', (req, socket, head) => {
        const host = req.headers.host;
        // The Origin check stops other web pages, on any device, from using this socket.
        if (!isLocalAddress(req.socket.remoteAddress) || !isAllowedHost(host)
            || req.headers.origin !== `https://${host}` || !isWebSocketUpgrade(req)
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
                        return store.has(message.token) ? accept({ t: 'ready', version: pageVersion() }) : refuse('unknown-device');
                    }
                    if (message.t === 'pair') {
                        const { token, reason } = pair(message.code);
                        return token ? accept({ t: 'ready', version: pageVersion(), token }) : refuse(reason);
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
                } else if (message.t === 'text' || message.t === 'key') {
                    const command = toTyping(message);
                    if (command) inject(command);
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
        get pairingCode() { return pairingCode; },
        listen: (port, host = '0.0.0.0') => new Promise((resolve, reject) => {
            front.once('error', reject);
            front.listen(port, host, () => resolve(front.address().port));
        }),
        close: () => new Promise((resolve) => {
            clearInterval(idleTimer);
            for (const [button, holding] of Object.entries(holders)) {
                for (const connection of [...holding]) release(button, connection);
            }
            front.close(resolve);
            for (const socket of sockets) socket.destroy();
        }),
    };
}

/** Start the Windows input helper; resolves to functions that send it commands. */
export function startInjector({ onExit }) {
    const source = join(HERE, 'injector.cs').replaceAll("'", "''");
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference='Stop'; Add-Type -Path '${source}' -ReferencedAssemblies System.Windows.Forms, System.Drawing; [TrackpadInjector]::Run()`],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });

    child.stdin.on('error', () => {}); // Reported through 'exit'.
    child.on('exit', onExit);
    return new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', () => reject(new Error('The input helper stopped before it was ready.')));
        const waiting = []; // The helper answers pastes in order.
        const inject = (line) => child.stdin.write(`${line}\n`);
        createInterface({ input: child.stdout }).on('line', (line) => {
            if (line !== 'ready') return waiting.shift()?.(line === 'ok');
            resolve({
                inject,
                paste: (kind, content) => new Promise((done) => {
                    waiting.push(done);
                    inject(`p ${kind} ${content.toString('base64')}`);
                }),
                stop: () => child.stdin.end(),
            });
        });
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
            'new-certificate': { type: 'boolean', default: false },
        },
    });
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port: ${values.port}`);

    if (values.forget) {
        rmSync(DEFAULT_DATA_FILE, { force: true });
        console.log('Forgot all paired phones.');
        return;
    }

    const current = lanAddresses();
    if (!current.length) throw new Error('No local network found. Connect this PC to your network and start again.');
    const name = hostname();
    const identity = loadIdentity(CERTIFICATE_FILE, {
        renew: values['new-certificate'],
        addresses: current,
        names: /^[a-z0-9-]+$/i.test(name) ? [name, `${name}.local`] : [],
        label: name,
    });
    const addresses = current.filter((address) => identity.addresses.includes(address));
    if (!addresses.length) {
        // Not replaced automatically: the PC may only be visiting another network.
        throw new Error(`This PC's address is now ${current.join(' or ')}, but its certificate is for `
            + `${identity.addresses.join(' or ')}.\nTo make a new one, run: node server.js --new-certificate\n`
            + 'Phones then need to install it again.');
    }

    let stopping = false;
    let inject = (line) => console.log(`[dry run] ${line}`);
    let paste = async (kind, content) => {
        console.log(`[dry run] paste ${kind}, ${content.length} bytes`);
        return true;
    };
    if (!values['dry-run']) {
        if (process.platform !== 'win32') throw new Error('Controlling the PC needs Windows. Use --dry-run to try the page.');
        const helper = await startInjector({
            onExit: () => {
                if (stopping) return;
                console.error('The input helper stopped. Start the trackpad again.');
                process.exit(1);
            },
        });
        ({ inject, paste } = helper);
    }

    const columns = () => (process.stdout.isTTY ? process.stdout.columns : undefined);
    let settingUp = false;
    const showPairing = () => {
        settingUp = false;
        console.log(`\n${pairingPanel({ addresses, port, code: trackpad.pairingCode, columns: columns() })}\n`);
    };
    const showSetup = () => {
        settingUp = true;
        console.log(`\n${setupPanel({
            address: addresses[0], port, fingerprint: fingerprint(identity.ca), columns: columns(),
        })}\n`);
    };
    const interactive = process.stdin.isTTY && process.stdout.isTTY;
    const trackpad = createTrackpadServer({
        inject,
        paste,
        identity,
        // The phone being set up got through to the encrypted page: now it needs the code.
        onOpened: () => {
            markInstalled(CERTIFICATE_FILE, identity);
            if (settingUp) showPairing();
        },
        onPaired: () => (interactive ? console.log('Press Enter to show a code for another phone.') : showPairing()),
    });
    // Closing the connections releases any held button before the input helper goes.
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

    if (identity.installed) showPairing();
    else showSetup();
    // A code works once, so the panel goes stale after pairing; Enter draws a current one.
    if (interactive) {
        process.stdin.on('data', (typed) => (/^s/i.test(typed.toString().trim()) ? showSetup() : showPairing()));
    }
}

const isMain = process.argv[1]
    && realpathSync(process.argv[1]).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
