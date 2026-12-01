# RiffPad trailer

A 48 s, 1920x1080, 60 fps trailer in the Desert Ant Labs look (desertant.com: cream paper, Inclusive Sans,
JetBrains Mono, sand tablet bezel). Everything on the tablet is the real app on an isolated board:

- the agent's moves are real RiffPad API calls (show a model, progress updates, an in-place model patch),
- the Pencil is real pen input with pressure (Chrome DevTools `Input.dispatchMouseEvent`, `pointerType: pen`),
- Desert Ant Shapes snaps the strokes in the page (hold still for 0.55 s),
- the spoken note goes through Chromium's fake microphone to Desert Ant voz on the hub.

## Make it

```bash
blender -b --python trailer/lamp.py -- trailer/out/model   # lamp v1 + v2 patch
elevenlabs music compose --json - --params '{"output_format":"mp3_44100_192"}' -o trailer/out/music/take-3.mp3 < trailer/music.json
python3 -I trailer/record.py --preview     # 30 fps, quick check (about 2 min)
python3 -I trailer/record.py               # trailer/out/picture.mp4 (about 4 min on a desktop GPU)
python3 -I trailer/mix.py                  # trailer/out/riffpad-trailer.mp4
```

Audio inputs in `trailer/out/` (gitignored, regenerate with the ElevenLabs CLI):
`audio/note.mp3` (text-to-speech, stock voice "Sarah", "Make the shade wider, and hang it a bit lower."),
`audio/note-48k.wav` (the same, delayed 0.3 s and padded with 12 s of silence so the fake mic never loops),
and `sfx/{scratch,snap,tap,chime}.mp3` (text-to-sound-effects).

## How it works

- `stage.html` is the frame: the RiffPad app in an iframe inside the bezel, the text column, a Pencil sprite,
  tap ripples, title and end cards. The recorder serves it on the hub's own origin (a Playwright route), so the
  app's sign-in cookie works inside the iframe.
- `record.py` runs the timeline `S` frame by frame under Playwright's fake clock with GPU WebGL (Vulkan ANGLE):
  events (pen strokes, taps, API calls) fire on their frame, real-time work (model loads, voz) happens between
  frames, then one screenshot per frame goes to ffmpeg. Scene changes sit on the music's sections
  (99.4 bpm; energy steps at about 10, 20, 29.5 and 39 s).
- `mix.py` puts every sound on its timeline time, ducks the music under the voice and normalises to -14 LUFS.

Claims on screen are true for riffpad: Shapes has 13 kinds of shape and runs in the browser; voz covers 25
languages with word timings. The site's "<10 ms" and "2 s for 10 minutes" figures are for native devices, so
they are left out.
