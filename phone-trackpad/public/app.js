import { GestureEngine, Outbox } from './gestures.js';

const TOKEN_KEY = 'phone-trackpad-token';
const SETTINGS_KEY = 'phone-trackpad-settings';
const PING_MS = 1500;
const DEAD_LINK_MS = 5000;
const MAX_BUFFERED_BYTES = 2048;

const $ = (id) => document.getElementById(id);
const pad = $('pad');

// A scanned QR code opens the page as /#123456. Drop the code from the address right away: it works
// only once, so it should not end up in a bookmark or Home screen shortcut.
let linkCode = /^#(\d{6})$/.exec(location.hash)?.[1];
if (location.hash) history.replaceState(null, '', location.pathname);

const settings = { speed: 2.5, scrollSpeed: 1, natural: true, ...readJson(SETTINGS_KEY) };

function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; }
}

// --- Connection ---------------------------------------------------------------------------------

let socket = null;
let connected = false;
let retryMs = 500;
let retryTimer = null;
let lastHeard = 0;

function setStatus(state, text) {
    $('status').dataset.state = state;
    $('status').textContent = text;
}

function send(message) {
    if (connected && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

/** Connect with the saved token, or with a pairing code the first time. */
function connect(code) {
    clearTimeout(retryTimer);
    const token = localStorage.getItem(TOKEN_KEY);
    if (!code && !token) return connectFirstTime();
    if (socket) {
        socket.onclose = null;
        socket.close();
    }
    connected = false;
    setStatus('connecting', 'Connecting…');

    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/`);
    socket = ws;
    lastHeard = Date.now();
    ws.onopen = () => ws.send(JSON.stringify(code ? { t: 'pair', code } : { t: 'auth', token }));
    ws.onmessage = (event) => {
        lastHeard = Date.now();
        const message = JSON.parse(event.data);
        if (message.t === 'ready') {
            if (message.token) localStorage.setItem(TOKEN_KEY, message.token);
            connected = true;
            retryMs = 500;
            outbox.clear();
            $('pairing').hidden = true;
            setStatus('connected', 'Connected');
        } else if (message.t === 'denied') {
            ws.onclose = null;
            if (message.reason !== 'unknown-device') return showPairing(message.reason);
            localStorage.removeItem(TOKEN_KEY);
            connectFirstTime();
        }
    };
    ws.onclose = () => {
        const wasConnected = connected;
        connected = false;
        releaseEverything();
        if (code && !wasConnected) return showPairing('unreachable');
        setStatus('offline', 'Can’t reach the PC. Retrying…');
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, 5000);
    };
}

/** Use the scanned code if there is one; otherwise ask for it. */
function connectFirstTime() {
    const code = linkCode;
    linkCode = undefined;
    if (code) connect(code);
    else showPairing();
}

function showPairing(reason) {
    const messages = {
        'wrong-code': 'That code didn’t match. Check the trackpad window on your PC and try again.',
        locked: 'Too many wrong codes. Restart the trackpad on your PC to get a new one.',
        unreachable: 'Can’t reach the PC. Check that the trackpad is running and you’re on the same network.',
    };
    if (messages[reason]) $('pairing-message').textContent = messages[reason];
    setStatus('offline', 'Not paired');
    $('pairing').hidden = false;
    $('code').value = '';
    $('code').focus();
}

$('pairing').addEventListener('submit', (event) => {
    event.preventDefault();
    connect($('code').value);
});

setInterval(() => {
    if (!connected) return;
    // A phone that changes network can keep a dead socket "open" for minutes.
    if (Date.now() - lastHeard > DEAD_LINK_MS) connect();
    else send({ t: 'ping' });
}, PING_MS);

// --- Touch --------------------------------------------------------------------------------------

const outbox = new Outbox(send, settings);
const gestures = new GestureEngine({
    move: (dx, dy) => { outbox.move(dx, dy); scheduleFlush(); },
    scroll: (dx, dy) => { outbox.scroll(dx, dy); scheduleFlush(); },
    down: (button) => { outbox.down(button); navigator.vibrate?.(8); },
    up: (button) => outbox.up(button),
});

let frame = null;
function scheduleFlush() {
    frame ??= requestAnimationFrame(() => {
        frame = null;
        // On a slow link, merge movement instead of queueing it up behind the cursor.
        if (socket && socket.bufferedAmount > MAX_BUFFERED_BYTES) scheduleFlush();
        else outbox.flush();
    });
}

pad.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pad.setPointerCapture(event.pointerId);
    $('hint').hidden = true;
    gestures.touchStart(event.pointerId, event.clientX, event.clientY, event.timeStamp);
});
pad.addEventListener('pointermove', (event) => {
    gestures.touchMove(event.pointerId, event.clientX, event.clientY, event.timeStamp);
});
pad.addEventListener('pointerup', (event) => gestures.touchEnd(event.pointerId, event.timeStamp));
pad.addEventListener('pointercancel', () => gestures.cancel());

// The on-screen buttons act instantly: hold one while dragging on the pad to drag on the PC.
const mouseButtons = [...document.querySelectorAll('[data-button]')];
function releaseButton(element) {
    if (!element.classList.contains('held')) return;
    element.classList.remove('held');
    outbox.up(element.dataset.button);
}
for (const element of mouseButtons) {
    element.addEventListener('pointerdown', (event) => {
        element.setPointerCapture(event.pointerId);
        gestures.finishTap();
        element.classList.add('held');
        outbox.down(element.dataset.button);
        navigator.vibrate?.(8);
    });
    element.addEventListener('pointerup', () => releaseButton(element));
    element.addEventListener('pointercancel', () => releaseButton(element));
}

function releaseEverything() {
    gestures.cancel();
    mouseButtons.forEach(releaseButton);
}

document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseEverything();
    else if (!connected && $('pairing').hidden) connect();
});

// --- Settings -----------------------------------------------------------------------------------

function bindSetting(id, key, property) {
    const input = $(id);
    input[property] = settings[key];
    input.addEventListener('input', () => {
        settings[key] = property === 'checked' ? input.checked : Number(input.value);
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    });
}
bindSetting('speed', 'speed', 'value');
bindSetting('scroll-speed', 'scrollSpeed', 'value');
bindSetting('natural', 'natural', 'checked');

$('settings-toggle').addEventListener('click', () => {
    const panel = $('settings');
    panel.hidden = !panel.hidden;
    $('settings-toggle').setAttribute('aria-expanded', String(!panel.hidden));
});

$('fullscreen').hidden = !document.fullscreenEnabled; // Not available on iPhones, for example.
$('fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
    $('fullscreen').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
});

connect();
