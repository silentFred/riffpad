# Handover: should RiffPad have a native iPad app?

Written 19 November 2026 for the agent that takes RiffPad over on the Mac. The question to answer is whether a native iPadOS app would serve better than the web app in `web/`. This file gives you what exists, what hurts, and a cheap way to find out.

Read first: [README](../README.md) for what RiffPad is, [REFERENCE](REFERENCE.md) for the tools, [AGENT-GUIDE](AGENT-GUIDE.md) for what agents send and receive, `CLAUDE.md` for the code layout.

## What exists

```
agent ──stdio/MCP──▶ bridge (src/mcp.js) ──HTTP──▶ hub (src/hub.js) ◀──WebSocket── iPad web app (web/)
```

- **Hub**: Node.js, one per machine, HTTP 7420 and HTTPS 7443, state in `~/.riffpad/`. One access token guards everything.
- **Tablet client**: about 2,100 lines of plain ES modules. three.js for 3D, three-mesh-bvh for Pencil raycasts, a 2D canvas for images.
- **Tests**: `npm test`, 14 files, each on its own scratch board. Never test against a live board (`RIFFPAD_HOME=<empty dir> RIFFPAD_PORT=7431`).

**A native app is a second client of the hub. The hub, the bridge and every MCP tool stay as they are.** That keeps the scope small and lets both clients live side by side.

## The contract a client must speak

Auth: send the token as header `x-riffpad-token`, or open `/?t=<token>` once to get a cookie. The token is in `~/.riffpad/config.json`.

WebSocket (same origin, authenticated the same way):

| Direction | `type` | Meaning |
|---|---|---|
| hub → client | `hello` | `version` of the web app, `voice` side (`browser`, `hub`, `off`) |
| hub → client | `items` | The whole board: items, their feedback, model patches, riff agent state |
| hub → client | `focus` | Open this item now |
| hub → client | `activity` | Agent progress entries (the Agent panel) |
| hub → client | `waiting` | An agent is blocked waiting for feedback |
| hub → client | `control` | Remote control from an agent: open, view, fit, ui, toast, reload, snapshot |
| client → hub | `hello` | Device info |
| client → hub | `active` | The user did something (routes remote control to the latest device) |
| client → hub | `opened`, `rendered` | Receipts: the item is open, the model or patch is drawn (`revision`, `ok`, `ms`). Agents wait on these. |
| client → hub | `reply` | Answer to a `control` message, with a snapshot image when asked |

HTTP that the client uses:

| Call | Purpose |
|---|---|
| `GET /api/items`, `GET /files/<name>` | Board and assets (images, GLB, patches) |
| `POST /api/feedback` | A Send: `itemId`, `note`, annotated `image` (data URL), `strokes`, `pins`, `voice`, and for 3D the `camera` |
| `POST /api/items` | User-started thread: sketch, photo or model |
| `POST /api/transcribe` | Voice clip. The hub answers 501 `browser: true` when the tablet must transcribe, then takes `{ audio, transcript }` |
| `GET /api/activity`, `GET /api/links` | Agent panel history, connection links |

The feedback shape is the product. Read the Send path in `web/app.js` and `export()` in `web/stage2d.js` and `web/stage3d.js`, then `docs/AGENT-GUIDE.md`. For 3D, strokes and pins carry model-space points (`points3d`, `bbox3d`, `onSurface`) and the camera (`position`, `target`, `up`, `fov`, `aspect`). Agents select geometry from these (`tools/glb-riff.mjs pick`), so a native client must produce the same numbers.

Large models: the hub compresses GLBs over 4 MB with meshopt. Agents change a loaded model with patches (`modelPatches`, `removeNodeIds`, `extras.riffpadNodeId`), and the client must apply them in place without losing the camera or the draft marks. See `web/model-patches.js`.

## What hurts in the web app

These are the reasons to look at native. Each is observed, not guessed.

1. **Voice needs a certificate ritual.** Safari opens the microphone only on HTTPS, so the user must install and trust a local CA on the iPad (four steps in the README). A native app asks for the microphone once.
2. **Voice on the iPad is heavy in a browser.** The Voz browser SDK downloads a 350 MB model and holds about 1.2 GB. In headless Chromium on CPU the first note took 52 s. It has never been tested on a real iPad. Desert Ant ships Swift SDKs that run on Core ML (`desertant info voz` lists `swift: import Voz`), which is the natural fit.
3. **Big models strain a browser tab.** The house model is 98 MB as GLB and 1.8 million triangles. Safari reloads tabs under memory pressure, and the voice model in the same tab makes that worse.
4. **Pencil input goes through pointer events.** No PencilKit latency tricks, no hover, no squeeze or double-tap on the Pencil, no predicted touches.
5. **The local network is fragile.** The app is a page on `http://<pc>:7420`. It breaks when the PC address changes, and it has no discovery. Native can use Bonjour and remember the hub.
6. **No background life.** The page gets no push when an agent answers while the iPad shows something else.

## What the web app does well

Do not lose these by accident.

- **Zero install.** Open a link, done. This is the whole "get started" story in the README.
- **One codebase that the hub serves.** A web change needs only a page reload. Agents can even reload the tablet.
- **It works on any tablet, phone or laptop**, which also makes it testable with headless Playwright. A native app needs a different test story.
- **three.js is mature** for GLB, meshopt, BVH picking, wireframe and the water material extension.

## Options

| Option | What it is | Gains | Costs |
|---|---|---|---|
| A. Stay web | Keep improving `web/` | Nothing new to build | Items 1 to 6 stay |
| B. Native shell | A small Swift app with a `WKWebView` on the existing web app, plus native bridges for the microphone, Voz on Core ML, Bonjour and notifications | Fixes 1, 2, 5, 6 with little code. The web app stays the single UI. | Does not fix 3 and 4. Needs App Store or TestFlight distribution. |
| C. Full native | SwiftUI + PencilKit for 2D, RealityKit or SceneKit (or Metal) for 3D | Fixes all six | Rewrites the 3D stage, surface picking, patches and the feedback math. Two clients to keep in step. |

My recommendation is to test B first, and to treat C as a later step for the 3D stage only if B shows that memory and Pencil feel are still the limit. I have not measured anything on a real iPad, so this is a judgement, not a result.

## A cheap experiment

Aim for an answer in days, not a product.

1. **Measure the web app on the real iPad first.** Load the house model, record a voice note with `riffpad config voice browser`, and note load time, tab reloads and the delay from Pencil to ink. Without these numbers, native cannot be compared with anything.
2. **Spike B.** A `WKWebView` that loads the hub URL, finds the hub with Bonjour (the hub would need to advertise itself, which is a small change in `src/hub.js`), records audio natively and transcribes with the Voz Swift SDK, then posts `{ audio, transcript }` to `/api/transcribe`. That endpoint already accepts a client transcript.
3. **Spike the hard part of C in isolation.** Load the 98 MB house GLB in RealityKit, orbit it, and ray-pick a Pencil stroke onto the surface. If that is not clearly better than three.js, C is not worth it.
4. **Decide** from the three measurements.

## Spike B: where it stands (19 November 2026)

The shell from step 2 exists in [`ios/`](../ios/README.md), on the branch `native-shell-spike`. What changed outside `ios/`:

- `src/hub.js` announces the hub with Bonjour (`_riffpad._tcp`, setting `bonjour`, on by default; no token in the announcement), and `/api/transcribe` takes a client transcript in any voice mode except `off`. Tested in `test/voice.mjs`.
- `web/app.js` uses `window.webkit.messageHandlers.riffpadNative` for recording and transcription when the app provides it, and saves drafts when the page unloads (a reload within 400 ms of typing lost the note). In a browser nothing else changes.

Measured in the iPad Pro 13-inch (M5) Simulator against a scratch hub on the Mac. The Simulator runs Core ML on the Mac's CPU, so these numbers say the pieces work, not how fast an iPad is:

| What | Result |
|---|---|
| Find the hub by Bonjour, pair with the link | Works. The hub showed up in the list without typing an address. |
| Board over plain HTTP | Loads in 1.2 s and connects. The page reports `secureContext: false`. |
| Microphone over plain HTTP | Records (`recording: true` in the snapshot). No certificate, no HTTPS. |
| Voz download and first load | 49 s (download plus Core ML preparation) |
| Transcription | 2.6 s of speech in 0.48 s. The agent got the note, the clip and word timings, `by: native`. |

Then on a real iPad (iPad Pro 12.9-inch, M1, iPadOS 26.6), same scratch hub:

| What | Result |
|---|---|
| Board, pairing, microphone over plain HTTP | Work as in the Simulator |
| Voz download and first load | 60 s, once. The app starts it when it opens. |
| Transcription | 3.8 s of speech in 0.21 s, 2.6 s in 0.20 s, and a real 37 s note about the house model in 0.93 s |
| Pencil on the page's own canvas, inside the app | Worse than Safari on the same iPad. See below. |

So items 1, 2 and 5 are fixed by the shell. One clip lost its first syllable ("Hello" became "Lo"): check whether the recorder starts late after the tap.

### The Pencil in a web view

In the first build, every second Pencil stroke did not show on screen, while Safari on the same iPad drew every stroke. What was measured:

- The page got every Pencil event within 10 to 15 ms at 120 Hz, with no cancelled touches. Input was never the problem.
- Every stroke was in the draft, in the Send and in the canvas pixels 300 ms after lifting. Only the screen was stale.
- Making the web view opaque and leaving its scroll view alone removed most of it. Reading one pixel back after each stroke (which makes WebKit flush the canvas) removed most of the rest. Both are in the code (`ios/Sources/BoardView.swift`, `up()` in `web/stage2d.js`), and neither is a proven cause.

This is the main finding against stopping at option B: the shell fixes voice and discovery, but the Pencil, which is the product, got worse before it got workarounds.

### Native 2D stage (first step of option C)

For image and sketch items the app now draws with PencilKit (`ios/Sources/Stage2DView.swift`). The page stays the model and the chrome:

- The native canvas sits behind the web view. The page turns transparent over the stage, and the web view lets touches through there, except where the page floats something (the palette, the Agent panel, a menu). `web/stage2d-native.js` reports those rectangles.
- PencilKit draws, erases, pans and zooms. Each stroke goes to the page as the same stroke data as before (document pixels, a pressure that reproduces the thickness), so undo, redo, clear, drafts, the annotated image and the Send are unchanged. Pins are placed natively and labelled by the page.
- A double-tap or squeeze on the Pencil switches to the eraser and back.
- 3D items still use the page's own stage. `-RiffPadWebInk YES` as a launch argument keeps the page's canvas for 2D too, to compare the two.

Checked in the Simulator with finger drawing: draw, erase, undo, a labelled pin, pinch zoom, a restored draft, an image with agent marks, and a Send whose strokes, pin and image match the screen.

On the iPad with the Pencil, the user's verdict was "way better results" than the page's canvas in the app. No numbers yet: latency, palm rejection and the eraser were not measured or reported one by one.

Shape snapping works on the native stage. A passive touch tracker on the canvas (`StrokeTracker` in `Stage2DView.swift`) follows each stroke without taking touches from PencilKit. When the Pencil stays still for 550 ms (the same rule as `holdDetector` in `web/snap.js`), it sends the points to the page. The page recognizes the shape with the Shapes SDK, the app shows it over the ink, and on lift the page swaps the stroke for the clean shape. Auto-snap after lifting uses the same path. The first stroke makes the page load the Shapes model. Checked in the Simulator: a hand-drawn rectangle snapped, and the Send carried `shape: { kind: "rectangle", corners }` as on the web canvas. On the iPad with the Pencil, the user reported "snaps fine".

Known gaps: the agent's marks are part of the picture under the ink (they blur when zoomed far in), and the exported image is drawn by the page, so its ink looks slightly different from PencilKit's.

### Pairing

The app pairs once, in one of four ways: a 6-digit code (`riffpad pair`, or the agent's `riffpad_connect`), a pasted link, a `riffpad://` link opened on the iPad, or the QR code. Codes are redeemed at `POST /api/pair`, the only route without a token (rules in SECURITY.md, test in `test/pair.mjs`). Pairing with the QR code is confirmed on the real iPad (1 December 2026, app 0.2); the 6-digit code, Paste and the `riffpad://` link from outside the app are checked in the Simulator only. Bluetooth was considered and left out: a Node hub cannot be a Bluetooth accessory without native add-ons, the hub may be in another room, and Bonjour already finds it.

Found along the way: the Mac's host name changed several times a day (`Someones-MacBook-Pro-65`, then `-1513`, …), and a killed hub stayed in the Bonjour list. The hub now uses the Mac's computer name, announces a fixed `id` (a hash of the token), and withdraws its announcement when it stops. The app matches its hub by that id. The app's list of computers also did not refresh until something else redrew the screen, which is why discovery looked slow in the Simulator; it now appears within seconds.

### The house model: app against Safari (item 3)

The current house model (99 MB as GLB, 1.6 million triangles, 736 meshes, 238 textures with 67 MB of image data), shown from a scratch hub on the Mac, on the same iPad Pro (M1):

| What | RiffPad app | Safari |
|---|---|---|
| First load, from the agent's show call to the render receipt | 5.5 s | not timed |
| Reload until the model is ready, four times | 4.2 to 4.3 s | 4.2 to 4.6 s |
| Web process ended by iOS, or tab reloaded on its own | 0 in seven loads | 0 in seven loads |

So on this iPad the web stage holds the house model in both, at the same speed. Item 3 does not reproduce here, and memory is no reason to rewrite the 3D stage for this device. What this did not cover: an iPad with less memory, a long session, a riff agent's model patches, and voice in the browser at the same time (in the app, Voz runs outside the web process). Drawing on the model with the Pencil in the app, on the page's own WebGL canvas, the user reported "marks show fine": the 2D skipping did not show up in 3D.

The snapshot now reports `pageLoads` (per tab) and, in the app, `nativeApp.webProcessCrashes`, so this can be repeated on another device.

Still to do:

- Put numbers on the native stage against Safari: latency, missed strokes, palm rejection.
- Step 3 (the house model in RealityKit) only if a smaller iPad or a longer session gives a reason: load time, memory and Pencil marks did not.
- Item 6 (notifications) is not started.

## 1 December 2026: SDK 6, the logo, and polish

- **Desert Ant SDK 6.0.0** everywhere (was 4.3.0): the Swift package in the app, and `@desert-ant-labs/shapes` and `voz` for the page. Shapes has a new model (weights v2.2.0, under `litert-int8/`), so the hub's model proxy now fetches that revision into its own cache folder, and the page knows the new kinds (check, bracket and zigzag on hold; cross and plus need two strokes). License 1.2 asks for a free API key in regular use: the `desertAntKey` setting, or `Secrets.xcconfig` for the app. Without a key everything still runs. Checked: a rectangle and a check mark recognized in headless Chromium through the hub, and in the Simulator app a hold-to-snap rectangle and a voice note on Voz 6.
- **The name and the logo**: the product is written RiffPad (the command, the settings, `riffpad://` links and the agent tools stay lowercase). The logo is a desert at dawn in Desert Ant's colours, made to look like a grainy photograph with soft gradients. A trail of light runs along the ridge of the front dune to a flare at the summit: desert and creation. It is drawn by `scripts/build-icon.mjs`. It is the app icon (light, dark, tinted), the launch and pairing screens, the web icon and the README.
- **In the app**: a ⋯ menu in the sidebar (which computer, reload, pair with another computer; there was no way back to pairing before). A voice note that waits for the model now says so ("Getting the voice model… 40%"). The recorder is prepared ahead: in the Simulator recording started 13 ms after the tap, which should cure the clipped first syllable, not yet confirmed on the iPad. The native stage has the page's dotted background.
- Still open from before: numbers for the Pencil against Safari, notifications, the agent's marks blurring when zoomed far in. New option: SDK 6 has a native Swift Shapes, which could replace the page's Shapes for the native stage (no LiteRT in the web view).

## Open items you inherit

- In-browser voice is the default now, and it is untested on a real iPad.
- The fallback from the iPad to the hub CLI is tested on the hub side only.
- Claude Code channel push is implemented and has never run against a real session.
- A woken Codex turn is untested in the Codex desktop app.
- `npm install` pulls about 550 MB, mostly the two Desert Ant browser SDKs and ONNX Runtime.
- The repository was public for about a day and is private now. The README still reads as a public project.
- `trailer/` holds the Desert Ant logo and brand look.

## Practical notes

- The live hub runs on the Linux PC. The house review model and its riff agent folder are there too, outside this repository.
- `riffpad doctor` shows what works on a machine. `riffpad config` shows every setting.
- iOS builds need the Mac. Nothing in this repository builds for iOS today.
