import { GestureEngine, Outbox } from './gestures.js';
import { TypedText } from './typing.js';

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
    down: (button) => { resetTyping(); outbox.down(button); navigator.vibrate?.(8); },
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
        resetTyping();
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
    stopRepeat();
    setModifiers([]);
    resetTyping();
}

document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        releaseEverything();
        password.value = '';
    } else if (!connected && $('pairing').hidden) connect();
});

// --- Keyboard -----------------------------------------------------------------------------------

// Phone keyboards report text, not keys, and rewrite words as they correct them. So the field keeps
// what was typed, and every change to it is repeated on the PC.
const MAX_CHARACTERS = 150; // Per message; the server accepts 1 KB.
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 50;
const REPEATING_KEYS = ['left', 'right', 'up', 'down', 'delete'];

const field = $('typed');
const typed = new TypedText();
const modifierButtons = [...document.querySelectorAll('[data-modifier]')];

/** Start afresh whenever the PC's cursor may have moved: corrections would hit the wrong text. */
function resetTyping() {
    field.value = typed.reset();
}

const armedModifiers = () => modifierButtons.filter((b) => b.ariaPressed === 'true').map((b) => b.dataset.modifier);
function setModifiers(names) {
    for (const button of modifierButtons) button.ariaPressed = String(names.includes(button.dataset.modifier));
}

function sendKey(key, modifiers = [], count = 1) {
    gestures.finishTap();
    send({ t: 'key', k: key, m: modifiers, n: count });
}

function sendText(text) {
    gestures.finishTap();
    const characters = Array.from(text);
    for (let i = 0; i < characters.length; i += MAX_CHARACTERS) {
        send({ t: 'text', s: characters.slice(i, i + MAX_CHARACTERS).join('') });
    }
}

field.addEventListener('input', () => {
    const { backspaces, text } = typed.update(field.value);
    const modifiers = armedModifiers();
    setModifiers([]);
    if (modifiers.length && !backspaces && text.length === 1) {
        // Ctrl then C is a shortcut, not a letter. The phone may have capitalised it.
        sendKey(text === '\n' ? 'enter' : text.toLowerCase(), modifiers);
        return resetTyping();
    }
    if (backspaces) sendKey('backspace', text ? [] : modifiers, backspaces);
    if (text) sendText(text);
    if (!connected || text.endsWith('\n') || typed.needsReset) resetTyping();
});

let repeatTimer = null;
function stopRepeat() {
    clearTimeout(repeatTimer);
    repeatTimer = null;
}
for (const element of document.querySelectorAll('[data-key]')) {
    element.addEventListener('pointerdown', (event) => {
        element.setPointerCapture(event.pointerId);
        stopRepeat();
        const modifiers = armedModifiers();
        setModifiers([]);
        resetTyping();
        navigator.vibrate?.(8);
        const press = (delay) => {
            sendKey(element.dataset.key, modifiers);
            if (REPEATING_KEYS.includes(element.dataset.key)) repeatTimer = setTimeout(press, delay, REPEAT_MS);
        };
        press(REPEAT_DELAY_MS);
    });
    element.addEventListener('pointerup', stopRepeat);
    element.addEventListener('pointercancel', stopRepeat);
}
for (const element of modifierButtons) {
    element.addEventListener('click', () => {
        const name = element.dataset.modifier;
        const armed = armedModifiers();
        resetTyping();
        if (!armed.includes(name)) return setModifiers([...armed, name]);
        setModifiers(armed.filter((other) => other !== name));
        if (name === 'win' && armed.length === 1) sendKey('win'); // Twice: the key by itself.
    });
}

// A password is typed out of sight and sent in one go. The password field also tells the phone's
// keyboard not to learn it.
const password = $('password');
function showPassword(show) {
    password.value = '';
    password.hidden = !show;
    $('password-send').hidden = !show;
    field.hidden = show;
    $('password-toggle').ariaPressed = String(show);
}
function sendPassword() {
    if (!connected || !password.value) return; // Offline: keep it, the status says why.
    sendText(password.value);
    showPassword(false);
    resetTyping();
    field.focus();
}
$('password-send').addEventListener('click', sendPassword);
password.addEventListener('keydown', (event) => { if (event.key === 'Enter') sendPassword(); });
$('password-toggle').addEventListener('click', () => {
    showPassword(password.hidden);
    (password.hidden ? field : password).focus();
});

// Touching the pad or a button must not take the focus, which would close the phone's keyboard.
for (const area of [pad, $('buttons'), $('keys')]) {
    area.addEventListener('mousedown', (event) => event.preventDefault());
}

$('keyboard-hide').addEventListener('click', () => $('keyboard-toggle').click());
$('keyboard-toggle').addEventListener('click', () => {
    const open = $('keyboard').hidden;
    $('keyboard').hidden = !open;
    $('keyboard-toggle').ariaExpanded = String(open);
    setModifiers([]);
    resetTyping();
    showPassword(false);
    if (open) field.focus();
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
