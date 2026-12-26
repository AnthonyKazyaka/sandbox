// Touch gestures -> mouse actions. No DOM here, so tests can drive it with a fake clock.

export const TAP_MS = 220;        // A touch longer than this is not a tap.
export const TAP_SLOP = 8;        // A touch that travels further than this (CSS px) is not a tap.
export const TAP_DRAG_MS = 180;   // After a tap, how long a new touch still continues it as a drag.
const WHEEL_UNITS_PER_PX = 2.4;   // 120 units (one wheel notch) for each 50 px of finger travel.

/**
 * One finger moves, a tap clicks, tap-then-touch drags, two fingers scroll or right-click.
 *
 * A tap presses the button at once but releases it TAP_DRAG_MS later. If a finger returns in that
 * time the button is simply still down, so the drag is one single press. Sending a full click first
 * would make the drag's press a double-click, which maximizes windows and selects whole words.
 *
 * @param out {move(dx,dy), scroll(dx,dy), down(button), up(button)}
 */
export class GestureEngine {
    constructor(out, { setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (id) => clearTimeout(id) } = {}) {
        this.out = out;
        this.setTimer = setTimer;
        this.clearTimer = clearTimer;
        this.touches = new Map();
        this.releaseTimer = null; // Set while a tap's button-up is being held back.
        this.gesture = null;
    }

    touchStart(id, x, y, time) {
        if (this.touches.size === 0) {
            this.gesture = {
                startTime: time, fingers: 0, moved: false, pendingX: 0, pendingY: 0, axis: null,
                holding: this.releaseTimer !== null,
            };
            this.stopReleaseTimer();
        }
        this.touches.set(id, { x, y, startX: x, startY: y });
        const g = this.gesture;
        g.fingers = Math.max(g.fingers, this.touches.size);
        g.pendingX = g.pendingY = 0;
        if (g.fingers > 1 && g.holding) {
            g.holding = false;
            this.out.up('l');
        }
    }

    touchMove(id, x, y, time) {
        const touch = this.touches.get(id);
        if (!touch) return;
        const g = this.gesture;
        g.pendingX += (x - touch.x) / this.touches.size;
        g.pendingY += (y - touch.y) / this.touches.size;
        touch.x = x;
        touch.y = y;

        if (!g.moved) {
            if (Math.hypot(x - touch.startX, y - touch.startY) > TAP_SLOP) {
                g.moved = true;
            } else {
                // Still possibly a tap: keep the cursor steady so the click lands where it was aimed.
                // Once it is too long for a tap, small movements count, for fine positioning.
                if (time - g.startTime > TAP_MS) {
                    g.moved = true;
                    g.pendingX = g.pendingY = 0;
                }
                return;
            }
        }

        const dx = g.pendingX;
        const dy = g.pendingY;
        g.pendingX = g.pendingY = 0;
        // After a scroll, a finger that lifts late must not nudge the cursor.
        if (g.fingers === 1) {
            this.out.move(dx, dy);
        } else if (g.fingers === 2 && this.touches.size === 2) {
            // Stay on the axis the scroll began on, so pages do not wobble sideways.
            g.axis ??= Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
            this.out.scroll(g.axis === 'x' ? dx : 0, g.axis === 'y' ? dy : 0);
        }
    }

    touchEnd(id, time) {
        if (!this.touches.delete(id) || this.touches.size > 0) return;
        const { startTime, fingers, moved, holding } = this.gesture;
        const isTap = !moved && time - startTime <= TAP_MS;
        this.gesture = null;

        if (holding) this.out.up('l');
        if (!isTap) return;
        if (fingers === 1) {
            this.out.down('l');
            this.releaseTimer = this.setTimer(() => this.finishTap(), TAP_DRAG_MS);
        } else if (fingers === 2) {
            this.out.down('r');
            this.out.up('r');
        }
    }

    /** Send a held-back button-up now. */
    finishTap() {
        if (this.releaseTimer === null) return;
        this.stopReleaseTimer();
        this.out.up('l');
    }

    /** Abandon everything and let go of the button, e.g. when Android takes the touch away. */
    cancel() {
        this.finishTap();
        if (this.gesture?.holding) this.out.up('l');
        this.touches.clear();
        this.gesture = null;
    }

    stopReleaseTimer() {
        if (this.releaseTimer !== null) this.clearTimer(this.releaseTimer);
        this.releaseTimer = null;
    }
}

/**
 * Batches movement into one message per frame and applies the speed settings. Fractions are carried
 * over, so slow movement is not lost to rounding, and buttons always follow the movement before them.
 */
export class Outbox {
    constructor(send, settings) {
        this.send = send;
        this.settings = settings;
        this.clear();
    }

    clear() {
        this.moved = { x: 0, y: 0 };
        this.scrolled = { x: 0, y: 0 };
    }

    move(dx, dy) {
        this.moved.x += dx * this.settings.speed;
        this.moved.y += dy * this.settings.speed;
    }

    scroll(dx, dy) {
        // Natural: content follows the fingers. The wheel's +y is up and +x is right.
        const units = WHEEL_UNITS_PER_PX * this.settings.scrollSpeed * (this.settings.natural ? 1 : -1);
        this.scrolled.x -= dx * units;
        this.scrolled.y += dy * units;
    }

    down(button) {
        this.flush();
        this.send({ t: 'down', b: button });
    }

    up(button) {
        this.flush();
        this.send({ t: 'up', b: button });
    }

    flush() {
        for (const [type, total] of [['move', this.moved], ['scroll', this.scrolled]]) {
            const x = Math.trunc(total.x);
            const y = Math.trunc(total.y);
            if (x === 0 && y === 0) continue;
            total.x -= x;
            total.y -= y;
            this.send({ t: type, x, y });
        }
    }
}
