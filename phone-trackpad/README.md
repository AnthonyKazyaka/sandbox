# Phone Trackpad

Use your phone as a trackpad and keyboard for a Windows PC. The PC runs a small server; the phone only needs a browser.
There is nothing to install beyond [Node.js](https://nodejs.org) 20 or later.

## Start it

1. On the PC, double-click `start.cmd` (or run `node phone-trackpad/server.js`).
2. On your phone, on the same network, scan the QR code with the camera. The first time, it opens a page with the steps
   to install the PC's certificate (Android and Chrome). Compare the fingerprint as it says.
3. Tap **Open the trackpad**. The PC window then shows a pairing code: scan it or type it in.

You do this once per phone. From then on, the PC window starts with the pairing QR code, which pairs in one step. For
another phone, type `s` and press Enter in the PC window. Each pairing code works once; press Enter for a current one.
Without a camera, type the address shown, such as `https://192.168.1.50:8770`, and the 6-digit code.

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

## Typing

Tap **Keyboard** between the mouse buttons. What you type on the phone appears on the PC as you go, including
swiped words, corrections and emoji. Edit further back in the text box, and the PC's cursor moves there too. You can still
use the pad while the keyboard is open.

- **Ctrl**, **Alt**, **Shift** and **Win** apply to the next key: tap **Ctrl**, then type `c`, to copy.
- Tap **Win** twice to open the Start menu.
- Hold an arrow or **Del** to repeat it.

The phone's text box empties itself after Enter, a click or one of the keys above it, because the PC's cursor has
probably moved and later corrections would change the wrong text. Ctrl+Alt+Del is reserved by Windows and can't be sent.

**Paste** puts what you copied on the phone into the PC program in front. Chrome asks once whether the page may read the
clipboard. One line of text is typed, so the PC's own clipboard is left alone. Several lines, text with tabs, or a picture (up to 32 MB)
go through the PC's clipboard and Ctrl+V: they replace what was there, and Windows keeps them in its clipboard history if
you have that on. Long-pressing the text box to paste text works the same way.

**Photo** sends a picture from the phone's gallery instead. Use **Paste** or **Photo** for pictures, not the clipboard of
the phone's keyboard: Chrome does not let keyboards insert pictures into a page. Pictures are sent as PNG, and shrunk to
8 megapixels if they are larger.

**Passwords:** click the password box on the PC, tap **Password** on the phone, type, then tap **Send**. The text stays
hidden, reaches the PC in one go, and the phone's keyboard is told not to learn it. If Chrome offers to save it, decline.
If you copied it from a password manager, **Paste** works too.

## Options

| Command | Effect |
|---|---|
| `node server.js --port 9000` | Use another port (default 8770) |
| `node server.js --forget` | Unpair every phone; restart the server afterwards |
| `node server.js --new-certificate` | Replace the certificate; phones must install the new one |
| `node server.js --dry-run` | Print mouse and keyboard actions, passwords included, instead of doing them |

## Limits

- **Administrator windows:** Windows ignores this input in programs running as administrator, unless you also
  start the trackpad as administrator. It never works on the sign-in screen or on "Do you want to allow this app"
  prompts, so you can't type your Windows password there.
- **The phone's screen can time out** while you are not touching it. The page reconnects when you wake the phone.
- **The PC's address can change.** The certificate is only valid for the address it was made for, so you would need
  `--new-certificate` and another setup. Reserve an address for the PC in your router to avoid this.
- **The certificate lasts just over two years.** After that the trackpad makes a new one and shows the setup steps again.
- **Can't connect at all?** Check that both devices are on the same network (not guest Wi-Fi), and that Windows
  Firewall allows Node.js on private networks.

## Security

Anyone who can connect can control the PC, so:

- Pairing codes work once, and five wrong guesses turn pairing off until you restart.
- Only private network addresses are accepted, and other web sites cannot connect through your browser.
- The PC stores only hashes of the pairing keys, in `.phone-trackpad` in your user folder.
- Everything between the phone and the PC is encrypted (HTTPS), and the certificate lets the phone recognise your PC.

**The certificate.** Phones only trust a home-made certificate if you install its certificate authority, and an authority
could normally vouch for any web site. This one can't: its key is used once, for your PC's certificate, and never saved.
The setup page itself is not encrypted, so someone on your network could swap the certificate during setup. **Comparing
the fingerprint with the PC window is what rules that out.** To remove it from the phone, open Settings, search for
**Trusted credentials**, and look under **User**.

If Chrome ever warns about the trackpad's page, stop: either the certificate isn't installed, or that isn't your PC.

## How it works

`public/gestures.js` turns touches into mouse actions, and `public/typing.js` turns edits in the text box into
keystrokes → `public/app.js` sends them over a WebSocket →
`server.js` checks and forwards them → `injector.cs` calls Windows' `SendInput`. Long text and pictures to paste are
uploaded separately, because the WebSocket only takes short messages.
The server starts `injector.cs` through Windows PowerShell, which compiles it on the fly. `panel.js` and `qr.js`
draw the PC window, and `certificate.js` makes the certificate. The same port answers plain HTTP, but only with
`public/setup.html` and the certificate.

Tests: `tests/unit/phone-trackpad-*.test.js` and `tests/e2e/phone-trackpad.test.js`.
