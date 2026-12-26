# Phone Trackpad

Use your phone as a trackpad for a Windows PC. The PC runs a small server; the phone only needs a browser.
There is nothing to install beyond [Node.js](https://nodejs.org) 20 or later.

## Start it

1. On the PC, double-click `start.cmd` (or run `node phone-trackpad/server.js`).
2. On your phone, on the same network, scan the QR code with the camera. That opens the page and pairs the phone.

You only pair once per phone. Each code works once; press Enter in the PC window to show one for another phone.
Without a camera, open the address it prints, such as `http://192.168.1.50:8770`, and type the 6-digit code.

In Chrome on Android, use **⋮ → Add to Home screen** to keep it handy. Close the PC window to stop.

## Gestures

| Touch | Mouse |
|---|---|
| Drag one finger | Move |
| Tap | Left click |
| Tap twice | Double-click |
| Tap, then touch again and drag | Drag |
| Drag two fingers | Scroll |
| Tap two fingers | Right click |
| Hold **Left** or **Right** below the pad | Hold that button; drag on the pad with another finger |

A tap holds the button for about 0.2 s, in case it turns into a drag. The **Left** button has no such delay.
Pointer speed, scroll speed and scroll direction are under **Settings** on the phone.

## Options

| Command | Effect |
|---|---|
| `node server.js --port 9000` | Use another port (default 8770) |
| `node server.js --forget` | Unpair every phone; restart the server afterwards |
| `node server.js --dry-run` | Print mouse actions instead of doing them |

## Limits

- **Administrator windows:** Windows ignores this input in programs running as administrator, unless you also
  start the trackpad as administrator. It never works on the lock screen or on "Do you want to allow this app"
  prompts.
- **The phone's screen can time out** while you are not touching it, because browsers only allow pages to keep the
  screen on over HTTPS. The page reconnects when you wake the phone.
- **The PC's address can change.** If the page stops opening, check the address in the PC window. A new address
  needs pairing again; reserving an address for the PC in your router avoids this.
- **Can't connect at all?** Check that both devices are on the same network (not guest Wi-Fi), and that Windows
  Firewall allows Node.js on private networks.

## Security

Anyone who can connect can control the PC, so:

- Pairing codes work once, and five wrong guesses turn pairing off until you restart.
- Only private network addresses are accepted, and other web sites cannot connect through your browser.
- The PC stores only hashes of the pairing keys, in `.phone-trackpad` in your user folder.

Traffic is **not encrypted** (plain HTTP). Someone able to capture traffic on your network could take a pairing key,
so use this on a network you trust, not on public Wi-Fi.

## How it works

`public/gestures.js` turns touches into mouse actions → `public/app.js` sends them over a WebSocket →
`server.js` checks and forwards them → `injector.cs` calls Windows' `SendInput`.
The server starts `injector.cs` through Windows PowerShell, which compiles it on the fly. `panel.js` and `qr.js`
draw the pairing screen.

Tests: `tests/unit/phone-trackpad-*.test.js` and `tests/e2e/phone-trackpad.test.js`.
