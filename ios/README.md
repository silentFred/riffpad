# RiffPad for iPad

An iPad app around the web app the hub already serves. The page stays the one UI for the board, the tools and the Agent panel, and the app adds what a Safari tab cannot do. The background is in [the handover notes](../docs/NATIVE-IOS-HANDOVER.md).

- **Voice without the certificate ritual.** The app records with the iPad microphone over plain HTTP, and transcribes with the Desert Ant Voz Swift SDK on the Neural Engine. The web app asks the app to do this through a small bridge, `window.webkit.messageHandlers.riffpadNative`, and works as before in a browser.
- **Finds your computer by itself.** The hub announces itself on the local network (Bonjour, `_riffpad._tcp`). You pair once with a 6-digit code from `riffpad pair`, a link or the QR code. The app keeps the token in the Keychain and finds the hub again when its address changes.
- **Native drawing on images and sketches.** PencilKit draws, erases, pans and zooms behind the page, which turns transparent over the stage. The page still owns the tools, undo, pins and what a Send contains, so agents get the same data. Hold the Pencil still at the end of a stroke to snap it to a clean shape, as on the web canvas. Double-tap or squeeze the Pencil for the eraser. 3D models still use the page's own stage.
- **A menu of its own.** The ⋯ next to "Connected" in the sidebar shows which computer the iPad is paired with, and lets you reload the board or pair with another computer.
- **Counts tab crashes.** When iOS ends the web content process (usually for memory, with big models), the app reloads it and counts it, so the native question has a number.

Not in the app yet: notifications when an agent answers, and native 3D.

## Build

You need a Mac with Xcode 26 or newer and [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```bash
cd ios
xcodegen
open RiffPad.xcodeproj
```

Pick your team under Signing & Capabilities, choose your iPad and run. From the command line:

```bash
xcodebuild -project RiffPad.xcodeproj -scheme RiffPad -destination 'platform=iOS,name=<your iPad>' \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> PRODUCT_BUNDLE_IDENTIFIER=<your bundle id> build
```

The iPad needs Developer Mode (Settings > Privacy & Security). With a free Apple team, also trust the developer under Settings > General > VPN & Device Management, and expect to reinstall after 7 days.

### Desert Ant API key

Voice notes and shape snapping use the Desert Ant SDKs (6.0 or newer). They run without a key while you try things out; for regular use the Desert Ant licence asks for a free key from [platform.desertant.com](https://platform.desertant.com). Give it to the app in one of two ways:

- On the computer: `riffpad config desertAntKey dal_...`. The app takes it from the hub when it connects, and remembers it.
- In the build: create `ios/Secrets.xcconfig` with one line, `DAL_API_KEY = dal_...`. That file is not in git. A key in the build wins over the hub's.

### The icon

`npm run build:icon` draws the logo (`scripts/build-icon.mjs`) and writes the web icons and `ios/Assets.xcassets`: the app icon in light, dark and tinted, and the logo for the launch and pairing screens. Change the drawing there, not the PNG files.

## Use

1. Start RiffPad on your computer (`riffpad start`).
2. Open the app on the iPad. Your computer shows up under **Your computer**.
3. Run `riffpad pair` on the computer, or ask your agent to connect the iPad, and type the 6-digit code. This happens once.

Other ways, for when the iPad cannot see the computer by name (Tailscale, some office networks):

- **Paste a link.** Copy the link from `riffpad url` on a Mac and tap **Paste** on the iPad (Universal Clipboard).
- **Open the app link.** `riffpad url` also prints a `riffpad://` link. Open it on the iPad from AirDrop, Messages or Notes and the app pairs with it.
- **Scan the QR code** from `riffpad setup` or `riffpad url`.

The app finds the computer again by a fixed id, even if its address or name changes.

The first voice note downloads the Voz model and prepares it for the Neural Engine. The app starts this when it opens, so it is usually ready by the time you record.

## Testing in the Simulator

The Simulator has no Pencil, and its microphone is the Mac's. A debug build can replace the recording with a file:

```bash
xcrun simctl launch booted <bundle id> -RiffPadFakeAudio /path/to/clip.wav -RiffPadForget
```

`-RiffPadForget` clears the saved hub first. `-RiffPadWebInk YES` keeps the page's own canvas for 2D items, to compare it with the native one. Turn on **Draw with finger** in the palette to draw in the Simulator. Run a scratch hub for this, never the live board: `RIFFPAD_HOME=<empty dir> RIFFPAD_PORT=7432 node bin/riffpad.js serve`.

The app logs to the unified log under the subsystem `io.github.silentfred.riffpad`: board load time, Voz load time, how long after the tap a recording started, and each transcription's speed.
