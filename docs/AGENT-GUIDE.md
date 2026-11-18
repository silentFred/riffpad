# Driving riffpad: a guide for agents

riffpad is a shared whiteboard between you and the user's iPad (Apple Pencil). You put an image, a blank canvas or a 3D model on the board. The user draws, pins, types or talks, then taps **Send**. You get the annotated image plus structured data, and you answer with a new version, your own marks, or by moving their view. This guide is what you need to run that loop well. It was written from real sessions on 15 Nov 2026.

## Speed and trust (read this first)

The user is waiting on the iPad, so every round should be quick.

- **riffpad is a black box.** Do not read its source or docs beyond this guide, test it, or check that it rendered. Each tool result is the confirmation: show and update calls wait for the iPad and say "Rendered on the iPad in 2.3 s", or give the error. riffpad reports its own failures.
- **Handle a Send before unrelated work** in the same chat. Better still, keep one chat per review job. A chat that also does other tasks makes every step slower, and queued Sends wait for its current turn.
- **Post a one-line plan within a minute** of reading a Send (`riffpad_agent_update`), then work.
- **Push the smallest change:** `riffpad_update_model` with only the changed parts of a GLB, not a whole new model.
- **Check your own design once at most** (for example one `riffpad_ipad_snapshot` from the user's angle), not riffpad.

### Hand an item to a riff agent (fastest loop)

For quick back-and-forth on one item, call `riffpad_riff_agent { item_id, action: "start", cwd, brief }`. The hub then runs a small dedicated agent for that item: each Send goes straight to it, it edits files in `cwd`, pushes the next version and streams its progress to the iPad. A round takes seconds to a minute, because it carries only your brief, not this chat. Write the brief so a fresh agent can work alone: what the item is, the exact files and commands that produce it, how to export and push an update, units and coordinates, and what it must not touch. Use `model: "opus"` or a higher `effort` for harder edits. While it is active, do not wait for feedback on that item yourself; check `action: "status"` or stop it with `action: "stop"` when the user wants to return to this chat.

### How a Send reaches you

- **Codex, connected item** (`riffpad_agent_connection`): the Send is queued in your chat. If the chat is idle, riffpad wakes it and the turn starts within a second; if you are mid-turn, you get it at your next stopping point.
- **Claude Code with channels on:** a Send on an item you showed arrives as `<channel source="riffpad" feedback_id="…">`. Call `riffpad_read_feedback` with that ID. Use `riffpad_follow` for items another session showed.
- **Otherwise:** `riffpad_wait_for_feedback` (blocking) or `riffpad_get_feedback`.

## 0. Check the setup

- The tools are named `riffpad_*`. They come from the MCP server `riffpad`. If they are missing, ask the user to run `riffpad setup`, which prints the line that registers it with their agent, and then to restart the session.
- Call `riffpad_connect` first. It starts the hub if needed and reports `Connected iPads`. If the count is 0, ask the user to open riffpad on the iPad (the Home Screen icon, or the HTTPS link that `riffpad_connect` prints). Do not continue a feedback loop with no iPad connected: your waits will only time out.
- HTTPS matters: the microphone (voice notes) only works on the HTTPS link (port 7443). The iPad already trusts the riffpad certificate.

## 1. The loop

1. **Show** something:
   - `riffpad_show_image` `{ path, title, message, marks? }` for png, jpg, webp, gif or svg.
   - `riffpad_show_model` `{ path, title, message, up_axis?, marks? }` for glb, stl, obj or ply.
   - `riffpad_blank_canvas` `{ title, message }` asks the user to sketch.

   The tablet switches to the new item. Write `message` as the question you want answered ("Is this the right wall? Circle what should move.").
2. **Receive:** if automatic delivery was requested, connect this item to the current Codex chat as described below. Otherwise **wait:** `riffpad_wait_for_feedback` `{ item_id?, timeout_seconds }`. It blocks until the user sends (up to 3600 s) and returns one or more feedback blocks. Without `item_id` it also returns threads the user started on the iPad.
3. **Read** the feedback (section 2). Look at the image first, then use the numbers.
4. **Answer:** make the change, then show a new version with a versioned title ("Kitchen window, v2") and a message that says exactly what changed and what you still need to know. Optionally move their camera to the same angle (section 4).
5. Repeat.

### Automatic delivery to this Codex chat

When the user asks for ongoing feedback without prompting you to check, call `riffpad_agent_connection` with `action:"connect"`, `item_id`, and the **explicit current Codex thread UUID** (`CODEX_THREAD_ID` when available). Do not guess a chat name or route all shared-board items to yourself. Connect each new version you create; incremental model patches keep the existing item's connection. This schedules existing unread sends for that item as well as future Sends.

Each Send then enters the existing chat's queue, even when no riffpad tool call is waiting. The queued message tells you to call `riffpad_read_feedback {feedback_id}`. Read that ID, inspect its image/marks/camera, acknowledge with `riffpad_agent_update`, and continue the work. **Already read** means check the conversation for existing work; do not repeat an edit. Reading is an acknowledgement, not completion. Keep public progress accurate and post `done` when the actual work is verified.

`riffpad_agent_connection {action:"status", item_id}` reports the destination and each Send's delivery receipt. `queued` means the Codex CLI accepted the message; it does **not** prove the host woke an idle chat. Verify automatic pickup on the actual host before promising unattended replies. This bridge deliberately does not launch a second Codex daemon/agent to force a turn into a chat owned by the desktop. If it stays queued, report that host limitation rather than claiming to be listening. For non-Codex clients, use the wait/get loop.

Definite launch failures retry automatically. `needs_attention` means inspect the queue before `action:"retry", feedback_id`. Repeated uncertain submissions may enqueue a second reminder; the stable feedback ID and already-read check prevent repeating work. `action:"disconnect"` pauses sends that have not entered Codex; already queued/in-flight messages remain there. Reconnect resumes paused sends. To change chats, disconnect explicitly first.

If MCP tools are not registered, the package includes a one-shot CLI:

```bash
node /path/to/riffpad/bin/riffpad.js call riffpad_agent_connection '{"action":"status","item_id":"…"}'
```

No background consuming waiter is needed with automatic delivery. Tool reads still consume once; do not run a second waiter in another session to simulate push.

### Rules that bite

- **Feedback is consumed once read**, and the board is shared by every agent session on this machine. Only one waiter at a time. Never leave a background `riffpad_wait_for_feedback` running when you hand off or stop, or it will swallow the next Send.
- `riffpad_get_feedback` is the non-blocking version. Use it when the user says "I sent something".
- Waits of any length are fine (the bridge long-polls in 4-minute rounds).

## Live progress while you work

Use `riffpad_agent_update` to keep the iPad informed between review rounds. Send a short public update when starting a step, finding something relevant, finishing a check, or waiting for the user. Send actions and results, not private reasoning, secrets, or raw tool logs. The feed is explicit; it does not automatically mirror the host conversation.

```json
{ "agent": "Design", "item_id": "…", "message": "The curved brick courses now line up. Checking the reverse view.", "status": "working" }
```

Omit `item_id` for board-wide work. Status is `working` (default), `waiting`, `done`, or `error`. Finish with an honest `waiting`/`done` status so a stale working message does not suggest a background agent is still active. Use a stable `update_id` to replace one message while streaming or changing its status; it is scoped to the agent name and cannot move between items. Omit it for separate transcript entries. The latest 200 entries persist and replay on reconnect. Posting progress does not switch items, move cameras, consume feedback, or discard drafts. `riffpad_ipad_snapshot` includes `agentPanel`: the current request, item-scoped progress plus board-wide updates, status, unread indicator and whether the panel is open. The navigation bar shows one Agent button; the review request stays pinned above the progress timeline. New updates do not open the panel. `agentActivity` remains available for the complete board feed.

## Keeping the board tidy

The board keeps every item until it is archived or deleted. `riffpad_manage_items` pins, unpins, archives, restores or deletes items by `item_ids`, or tidies by age with `older_than_days` (archive takes active items untouched that long; delete takes archived items untouched that long). Age-based tidying skips pinned items, items with unread feedback and items an agent waits on. Archive is reversible and keeps files and feedback; delete removes the item, its feedback, its activity and its files for good. Archive your own superseded versions when you post a new one; delete only what the user asked to remove. The hub archives items untouched for 7 days by itself (`RIFFPAD_AUTO_ARCHIVE_DAYS`, config `autoArchiveDays`, 0 = off). `riffpad_list_items` hides archived items unless `include_archived` is true. On the iPad the sidebar has Active / Archived views, a ⋯ menu per item (pin, archive or restore, delete) and Select for several at once.

Feedback sent on an older version stays on that version. When the user mentions additional notes, check the relevant prior item IDs as well as the current version; do not consume unrelated sessions' feedback.

## 2. What feedback contains

```
note            typed text, plus transcripts of voice notes (appended)
image_path      JPEG of what they saw, marks included (also sent as an image)
voice[]         { text, durationSec, audio_path, words: [[start, end, word], ...] }
timeline[]      speech and marks in order, in seconds:
                { at, to, say } | { at, to, stroke: n } | { at, pin: n, label }
strokes[]       n, tool (pen|marker), color, shape?, and positions:
                2D: points + bbox, normalized 0..1, origin top-left
                3D: points3d + bbox3d in model coordinates, onSurface (0..1)
pins[]          n, label, at (2D normalized) or position (3D model coordinates)
camera          3D only: position, target, up, fov, aspect, in model coordinates
view            2D: width/height. 3D: format, upAxis, modelBox {min,max}
```

- **Model coordinates** are the file's own coordinates: whatever the GLB, STL or PLY uses, before riffpad rotates it for display. For GLB that is glTF (y up).
- **`onSurface`** is the fraction of a stroke that landed on the mesh. Strokes drawn around a part (a loop around a leg) are often partly off the surface (0.5 is normal). Points that miss sit on a plane facing the camera.
- **`shape`**: if the user snapped a stroke (hold the Pencil still, or auto-snap), you get its kind (line, curve, arrow, rectangle, ellipse, triangle, diamond, pentagon, hexagon, star, heart, cloud). In 2D you also get normalized geometry (corners, center, radii, arrow Bézier, which end has the head). Treat a snapped rectangle as "this region", and an arrow as "move this from there to here".
- **`timeline`** lines up speech and drawing. "Make this thicker" said during stroke 2 means stroke 2 marks "this".
- Tiny taps that miss the model are dropped. A stray short mark in empty space is usually an accident.

## 3. Drawing your own marks

`riffpad_annotate` `{ item_id, marks, replace?, message? }`. 2D coordinates are normalized 0..1 from the top left:

```json
{ "type": "arrow", "from": [0.2, 0.8], "to": [0.45, 0.55], "label": "this glow?" }
{ "type": "circle", "center": [0.5, 0.5], "radius": 0.12, "label": "too big" }
{ "type": "rect", "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.2, "label": "crop here" }
{ "type": "pin", "at": [0.6, 0.3], "label": "1" }
```

For 3D items, use `{ "type": "pin", "position": [x, y, z], "label": "…" }` and `{ "type": "line3d", "points": [[x,y,z], …] }` in model coordinates.

**Put 3D pins on the surface.** A pin inside the mesh (for example the centre of a loop) is drawn faded as hidden. Take a point from the user's `points3d`, a vertex of the part you changed, or a raycast hit.

## 4. Driving the iPad view

`riffpad_ipad_snapshot` returns what the user sees right now: the image at their current zoom or camera, including marks they have not sent yet, plus UI state (open item, tool, colour, draft counts, unsent note, `secureContext`, 3D camera).

`riffpad_ipad_control` changes the view, then returns a snapshot:

| action | arguments |
|---|---|
| `open` | `item_id` |
| `view` | 2D: `zoom` (relative to fit), `center` [x, y] normalized. 3D: `preset` front/back/left/right/top/bottom/iso/fit, `yaw`/`pitch` degrees, `zoom` (>1 closer), `position` + `target` (model coordinates) |
| `fit` | |
| `ui` | `sidebar`, `show_agent_marks`, `finger_draw`, `tool`, `color`, `width`, `callout` (true opens the unified Agent panel, false closes it), `wireframe` (3D model as wireframe or shaded; the user has the same toggle at the top left of the 3D view) |
| `toast` | `text`: a short notice on screen |
| `reload` | reloads the page, for example after riffpad itself changed |

Good habits:
- After pushing a new version, show the same angle the user drew from: `view` with `position` and `target` from their feedback `camera`.
- Then orbit (`yaw`) to show the part you changed from a second side.
- `toast` is a cheap acknowledgement ("Got it, working on v3") while you work.
- Use `riffpad_ipad_snapshot` before asking "do you see X?".

## 5. Turning a drawn loop into geometry

`docs/examples/paint-loop.mjs` does this for PLY files and is the method to copy for other formats:

1. Project the stroke's `points3d` through the feedback `camera` to get a polygon in screen space.
2. Seed with faces whose centroid falls inside the polygon and that are visible from the camera (a raycast hits them first).
3. Flood-fill to connected faces that are also inside the polygon. This takes in the far side of a leg, but not parts that only lie behind the loop.

Then recolour, select, cut or move those faces. Run it from the riffpad folder (it uses riffpad's three.js):

```bash
node docs/examples/paint-loop.mjs in.ply out.ply <feedback-id> [stroke-index] [#hex]
```

Push the result. If you need to see it, use one `riffpad_ipad_snapshot` from the user's angle.

### GLB review edits in seconds: `tools/glb-riff.mjs`

For a GLB whose nodes carry `riffpadNodeId`, this tool turns a mark into a small patch without any project pipeline. It suits riff agents.

```bash
node /path/to/riffpad/tools/glb-riff.mjs pick current.glb --feedback <feedback-id> [--stroke N | --pin N]
node /path/to/riffpad/tools/glb-riff.mjs edit current.glb --op recolor:#9caf88 [--nodes id1,id2] [--whole-node]
```

`pick` selects the triangles visible inside a closed stroke (from the feedback camera), or the surface under an open stroke or pin, and lists the nodes it touched with names and materials. `edit` applies `recolor:#rrggbb`, `remove`, `move:dx,dy,dz` or `scale:f` to the selection, writes `patch-N.glb`, updates `current.glb` for the next round, appends to `changes.jsonl`, and prints the exact `riffpad_update_model` arguments. On a 1.8 million triangle house: pick 0.7 s, edit 0.8 s. These are review edits on the exported model, not changes to the project source: use `changes.jsonl` to apply approved ones there.

## 6. Model files

- Formats: glb, gltf (only if self-contained), stl, obj, ply. PLY keeps per-vertex colours, which makes it easy to show colour changes.
- **The file must be self-contained.** A GLB that references external texture files loads without them, or fails. Embed textures, or push a geometry-only file.
- `up_axis`: y is the default for glb, gltf and obj, and z for stl and ply (Blender/CAD exports). If the model lies on its side, push it again with the other axis.
- Size: tens of MB work (BVH keeps Pencil raycasts fast). `show_model` uploads a complete version. For quick changes inside a large model, use incremental updates below; otherwise push a cropped part.

### Fast updates inside an existing model

Export stable IDs in GLB `node.extras.riffpadNodeId` (unique strings of letters, digits, `_ . : -`, max 160 characters). IDs must survive your exports; display names need not be unique.

1. `riffpad_get_model_nodes { item_id, query?, offset?, limit? }` returns node IDs, names, nearest identified parents, and current revision (initially 0).
2. Export **only changed parts** as a self-contained GLB. Each scene root needs an ID. Use original **model-space transforms**, including the complete original parent transform; patches are appended in the model frame, not under the removed parent. Keep the base model's units/up-axis. Embedded textures are required.
3. Call `riffpad_update_model { item_id, expected_revision, path?, remove_node_ids, title?, message? }`. Include old IDs for replacements/removals; new IDs add parts. Omit path for removal-only edits. Removing a parent removes its descendants. Reusing an existing ID requires removing it first. A revision conflict means inspect the latest model before retrying.
4. Read the result: it says whether the iPad rendered the revision (and how long it took), that the item is not open on the iPad (it applies when opened), or the error. No snapshot is needed. Camera, Pencil marks, typed/voice drafts and the item stay in place. Existing annotations retain their original model coordinates when geometry moves.

Updates persist and replay when opening/reconnecting. Only the changed GLB is downloaded by an already-open viewer; base geometry and textures remain loaded. Failures leave the previous scene visible with an error toast; reconnect or a later item update retries the unapplied patch. Maximum 50 MiB per patch and 100 patches per item; consolidate into a new version for a fresh review checkpoint. A completely new model/version still belongs in `riffpad_show_model`.

## 7. Other tablet features you will see in feedback

- **Voice notes**: transcribed on this machine by Desert Ant `voz`. Expect small mishearings ("Tasting, testing").
- **Shape snapping**: Desert Ant Shapes in the browser. A triangle with a strongly bowed side may not snap, which is the model's choice.
- **The user starts threads**: "+ Sketch / Photo / 3D" items have `item_from: "user"` and arrive through a wait without `item_id`.

## 8. When something is off

- `riffpad_connect` shows the hub's links and voice/shape status. Hub log: `~/.riffpad/hub.log`. Restart: `riffpad restart` (or `riffpad stop`; the next tool call starts it again).
- iPad page shows a certificate warning: the riffpad CA is not trusted. `TLS ... certificate unknown` lines in the hub log confirm it.
- A control call says "tablet did not answer": the iPad is asleep, or runs an old page. Ask the user to wake it, or send `reload`.

## Optional water material metadata

For horizontal, world-Y-up water surfaces, export a standard glTF physical material (transmission, IOR around 1.333, restrained thickness, low roughness), with material `extras.riffpadSurface = {version:1,type:"water"}`. Riffpad adds animated world-metric normals and a small planar reflection of the actual scene. `type:"water-bed"` animates the material’s `map` as a grayscale, non-colour caustic pattern over its base colour; supply continuous metric UVs for fallback in other viewers. These are recognized data tags, never embedded shader code. Existing glTF materials remain the fallback outside Riffpad.

Water animation is limited to 30 fps and sleeps when no tagged surface is visible or the document is hidden. Reflections are 512 × 512 and update at 5 Hz. The exported thickness controls screen-space refraction distance; it is not a construction depth. Keep it small enough to avoid sampling coping from outside a basin. The effect assumes world-Y-up horizontal water and does not support tilted or animated water geometry. Incremental patches install/remove effects without replacing the stage or drafts.
