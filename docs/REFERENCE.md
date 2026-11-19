# riffpad reference

The details behind the [README](../README.md). Agents that use riffpad read [AGENT-GUIDE.md](AGENT-GUIDE.md) instead.

## MCP tools

| Tool | Purpose |
|---|---|
| `riffpad_connect` | Start the hub, return iPad links + QR image, connected device count, and a one-time code for the riffpad iPad app |
| `riffpad_show_image` | Push png/jpg/webp/gif/svg from `path`, `url` or `data_base64`, with a title, message and optional marks |
| `riffpad_show_model` | Push glb/stl/obj/ply (self-contained gltf). `up_axis` y or z (z is the default for stl/ply) |
| `riffpad_blank_canvas` | Ask the user to sketch |
| `riffpad_annotate` | Agent draws on an item: `arrow`, `circle`, `rect`, `text`, `path`, `pin` (2D, normalized 0..1), `pin` with `position` and `line3d` (model space) |
| `riffpad_wait_for_feedback` | Block until the user sends. Returns the annotated image, note, strokes, pins, and for 3D the camera and model bbox |
| `riffpad_agent_connection` | Connect/disconnect one item to an existing Codex chat, inspect receipts, retry failed delivery |
| `riffpad_read_feedback` | Read and acknowledge one exact feedback ID from a queued message |
| `riffpad_get_feedback` | Same, without waiting |
| `riffpad_list_items` | Board contents |
| `riffpad_ipad_snapshot` | See the tablet right now: the current view (pan/zoom or 3D camera) including unsent marks, plus UI state |
| `riffpad_ipad_control` | Drive the tablet, then snapshot: `open` an item, `view` (2D zoom/center; 3D preset front/back/left/right/top/bottom/iso, yaw/pitch orbit, zoom, camera position/target), `fit`, `ui` (sidebar, tool, colour, width, agent marks, finger draw, callout), `toast`, `reload` |

The existing `ui.callout` control now opens or closes the unified Agent panel. Snapshots expose `agentPanel` (current request, relevant progress, status, unread and listening state); `calloutCollapsed` and `agentActivity` remain compatible.

Feedback is consumed once read.

Remote control goes to the most recently active tablet. The hub forwards the command over the tablet's WebSocket and waits for its reply. Tablets reload themselves when the web app on disk is newer than the copy they run. The full-resolution image path is in `image_path`.

## Agent panel

The **Agent** button combines the review request and live progress. Open it to see the current item’s request pinned above a timestamped timeline. The timeline includes updates for that item plus board-wide updates; other items’ updates stay with their own item. When closed, the button shows a short status and an unread dot. New messages do not reopen the panel, move the camera or interrupt drawing. Your note, voice and Send controls remain in the bottom composer. On iPad, the drawing palette and composer share one bottom baseline; the palette scrolls horizontally when space is tight. Phone layouts use two full-width rows.

Agents post progress with `riffpad_agent_update`. Updates arrive over WebSocket and persist across reconnects and hub restarts; the board retains the latest 200 entries. Unread state is remembered separately for each item on the device. Reading older progress preserves your scroll position, and the review request stays visible.

```json
{ "agent": "Design", "item_id": "…", "message": "Checking the rounded wall finish.", "status": "working" }
```

Statuses are `working`, `waiting`, `done`, and `error`. Reuse `update_id` with the same agent and item to replace a status as it changes; omit it to append a transcript entry. This feed contains public updates explicitly sent by the agent. It does not automatically read a Codex/Claude conversation or expose private reasoning.

## Riff agents

The fastest loop: give one board item its own small agent. The user's main agent calls `riffpad_riff_agent` with a project folder and a brief. The hub starts a dedicated Claude Code session for the item (headless, only the riffpad tools, model `sonnet` by default, permission mode `auto`). Each Send goes straight to it: the iPad shows "Got your Send" at once, then the agent's one-line plan and progress as it works, and a Stop button. New versions keep the same agent. Measured on a small image project: 6-9 s from Send to the next version.

It uses the Claude Code CLI on the hub machine. To pick the Claude account, set `claudeConfigDir` in `~/.riffpad/config.json` (or `RIFFPAD_CLAUDE_CONFIG_DIR`).

## Push delivery

A Send should start the agent at once, without the agent polling.

- **Codex:** connect an item to a chat with `riffpad_agent_connection`. Each Send is queued with `codex queue`; if the chat is idle, the hub wakes it by resuming the thread in a short-lived `codex app-server`, and Codex drains its own queue. A chat that is mid-turn reads the Send at its next stopping point. Approval requests in a woken turn are declined, not approved. Set `RIFFPAD_CODEX_WAKE=0` to turn waking off.
- **Claude Code:** start the session with `claude --dangerously-load-development-channels server:riffpad` (channels are a research preview; Team and Enterprise organisations need `channelsEnabled: true` in managed settings). A Send on an item the session showed then arrives as a channel event.
- **Any other client:** `riffpad_wait_for_feedback`.

## Sending feedback to an existing Codex chat

An agent can connect a review item to the current chat with `riffpad_agent_connection`:

```json
{ "action": "connect", "item_id": "<review-item-id>", "thread_id": "<current-Codex-thread-UUID>" }
```

After this, **Send** persists the feedback and calls the installed `codex queue --thread … --message …` from the hub. No feedback waiter needs to stay running. Routes are explicit and per item; other sessions' items are untouched. Connect each new review version too. Connecting also schedules unread sends on that item. The hub and Codex CLI must run as the same user with access to that chat. Check `codex queue --help` for support; set `RIFFPAD_CODEX_BIN` on the hub if Codex is not on its PATH.

The Agent panel distinguishes **Saved on board**, **Delivering to agent**, **Queued in Codex**, and **Read by agent**. It shows delivery errors and a Retry button. Queue acceptance does **not** prove that an idle host has started an agent turn. Desktop wake-up depends on the Codex host: this bridge queues through the installed CLI and does not start a separate daemon or competing agent. Confirm idle delivery on your host before relying on unattended replies. Other MCP clients still use the explicit wait/get loop.

The queued message includes a stable feedback ID. `riffpad_read_feedback` reads that exact Send, including its annotated image, marks and camera. It does not consume another session's sends. Acceptance by Codex leaves the feedback unread. Re-reading an acknowledged ID returns an already-read receipt, so an agent must check its chat history instead of applying the edit twice.

Connections and delivery state survive hub restarts. Definite pre-launch failures retry up to five times with backoff. An interrupted or uncertain submission requires checking the chat queue before retrying; it is never blindly resent. `riffpad_agent_connection` actions `status`, `disconnect`, and `retry` inspect or manage delivery. Disconnect stops future delivery; an already queued or in-flight message cannot be retracted. Reconnecting resumes sends paused before submission. Already queued sends stay with their original chat.

## Shape snapping

Draw a shape with the Pencil and keep it still for half a second: it snaps to a clean line, curve, arrow, rectangle, ellipse, triangle, diamond, pentagon, hexagon, star, heart or cloud. The shapes button turns on auto-snap, which snaps every pen stroke that is a shape when you lift. In 3D the clean outline is projected onto the model. Feedback carries each shape's geometry (2D: normalized corners, center, radii, arrow Bézier and heads), so the agent knows you drew "a rectangle here", not just ink.

Recognition is [Desert Ant Labs Shapes](https://desertant.com/models/shapes/) (`@desert-ant-labs/shapes` with LiteRT.js), running in the browser on WebAssembly. The hub serves everything: `npm install` bundles the SDK into `dist/shapes/` (`npm run build:shapes`), the 46 MB WebAssembly goes out brotli-compressed (about 15 MB, cached by the tablet after the first load), and the 1 MB model is fetched once from the pinned Hugging Face revision into `~/.riffpad/models/`. It loads on the first Pencil stroke.

License: the SDK and model are under the Desert Ant Labs Source-Available License (https://license.desertant.com), not MIT. It is free below 100,000 monthly installs per model and platform, needs the attribution shown in the sidebar, and makes a license-check request when it loads (install ID, app ID and platform, never stroke content). riffpad does not bundle or redistribute the SDK or model: npm installs them, and the bundle is built locally. Remove `@desert-ant-labs/shapes` to turn shape snapping off.

## Incremental 3D updates

Agents can now change individual parts of a large model with `riffpad_get_model_nodes` and `riffpad_update_model`. Export stable `extras.riffpadNodeId` values, then send only changed geometry/materials as a self-contained GLB in the original model coordinates. The tablet keeps its camera, annotations and unsent notes. Revisions prevent stale changes, and patches replay after reconnects. See [the agent guide](docs/AGENT-GUIDE.md#fast-updates-inside-an-existing-model) for the export contract and limits.

## Water surfaces in 3D models

Models can opt into animated water through the material metadata documented in `docs/AGENT-GUIDE.md`. Riffpad keeps the standard glTF physical material and adds small moving ripples, animated caustic maps and a 512 px reflection of the surrounding model. Effects render at up to 30 fps while visible; reflections update at up to 5 Hz. Untagged models retain on-demand rendering. This is a realtime approximation, with screen-space refraction limits, rather than a fluid simulation.
