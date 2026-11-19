# Handover: should riffpad have a native iPad app?

Written 19 November 2026 for the agent that takes riffpad over on the Mac. The question to answer is whether a native iPadOS app would serve better than the web app in `web/`. This file gives you what exists, what hurts, and a cheap way to find out.

Read first: [README](../README.md) for what riffpad is, [REFERENCE](REFERENCE.md) for the tools, [AGENT-GUIDE](AGENT-GUIDE.md) for what agents send and receive, `CLAUDE.md` for the code layout.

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
