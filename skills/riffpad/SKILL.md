---
name: riffpad
description: Connect this session to RiffPad, the shared Apple Pencil whiteboard on the user's iPad. Starts the hub, shows how to pair the iPad, puts something on the board and then acts on every Send. Use when the user types /riffpad, or asks to sketch, point at, mark up or review something on the iPad.
argument-hint: "[what to put on the board: a file path, a description, or nothing for a blank canvas]"
---

# RiffPad session

The user wants to work with you through RiffPad: you put something on their iPad, they draw on it with
the Pencil, say or type what they want, and tap **Send**. You get their marks, words and the exact spot.

What they asked for with this command: $ARGUMENTS

## 1. Check that you have the tools

The tools are named `riffpad_*` and come from the MCP server `riffpad`. If they are only listed as
deferred tools, load them first.

If there are no `riffpad_*` tools at all, the server is not registered with this agent, or this session
started before it was. Say so, and ask the user to run `riffpad setup` (it prints the one line that
registers the server) and then start a new session. Do not work around it: no calls to the hub's HTTP
API, no reading RiffPad's files, no starting a hub by hand.

## 2. Connect

Call `riffpad_connect`. It starts the hub if needed and tells you how many iPads are connected.

- **An iPad is connected:** say so in one line and go on.
- **No iPad:** show the user what the tool returned, as it is: the 6-digit pairing code for the RiffPad
  iPad app (in the app: the ⋯ next to "Connected", then pair with another computer; a fresh install asks
  for the code on its first screen) and the link for Safari. The code works once and expires after two
  minutes, so call `riffpad_connect` again if the user needs a new one. Then go on to step 3 without
  waiting: what you show is saved and appears as soon as the iPad connects.

## 3. Put something on the board

Decide from what the user asked for above:

- **A file path** to an image (png, jpg, webp, gif, svg): `riffpad_show_image`. To a 3D model (glb, stl,
  obj, ply): `riffpad_show_model`.
- **A description** of something in this project ("the main menu", "the level 2 map"): if there is a quick
  way to get a picture of it (an existing screenshot, a render, a tool this project already has), show
  that. If not, use a blank canvas with that title rather than spending minutes producing one.
- **Nothing:** `riffpad_blank_canvas`, and ask what they want to sketch.

Write the `message` as the question you want answered ("Circle what should move"), and give the item a
short title.

## 4. Listen, act, show, repeat

1. Call `riffpad_wait_for_feedback` with the longest timeout it allows.
2. When a Send arrives, look at the image first, then the strokes, pins, voice text and note.
3. Post a one-line plan with `riffpad_agent_update` within a minute, so the iPad shows you are on it.
4. Do the work in this project.
5. Show the result as a new version with a versioned title ("Main menu, v2") and a message that says what
   changed and what you still need to know. For a 3D model, send only the changed parts with
   `riffpad_update_model`.
6. Wait again.

A wait that ends with no Send is not a stop. Say once, in one line, that you are still listening, and wait
again. After three empty waits in a row, end your turn and tell the user to type `/riffpad` to pick it up.

Stop when the user says so, in chat or in a note on the board.

## Rules that keep it fast

- RiffPad is a black box. Do not read its source, test it, or check that something rendered: each tool
  result is the confirmation.
- Handle a Send before any unrelated work.
- The pairing link contains the hub's access token. Show it to the user only as the tool returned it, and
  never put it in a file, a commit or a message to anyone else.
