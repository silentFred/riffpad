<img src="web/icon.png" width="96" alt="The RiffPad logo: a grainy photo of a desert at dawn, with a trail of light along the ridge of a dune">

# RiffPad

Point at things instead of describing them.

RiffPad puts whatever your AI agent is working on (a screenshot, a mock-up, a 3D model) on your iPad. You circle the part you mean with the Apple Pencil, say or write what you want, and tap **Send**. The agent gets your marks, your words and the exact spot you pointed at, and comes back with the next version. Then you do it again.

It works with any agent that speaks MCP: Claude Code, Codex, Cursor, Claude Desktop and others.

<img src="docs/demo.gif" width="760" alt="On an iPad, a rough Pencil circle around a 3D pendant lamp snaps to a clean ellipse, an arrow points down, a voice note says to make the shade wider and hang it lower, and after Send the lamp comes back changed">

## What you need

- A computer with [Node.js](https://nodejs.org) 20 or newer. This is where your agent runs.
- An iPad on the same Wi-Fi (or the same [Tailscale](https://tailscale.com) network). An Apple Pencil makes it better, but a finger works.

Nothing is installed on the iPad. It opens a web page that your computer serves.

There is also an iPad app you can build yourself with Xcode: see [ios/](ios/README.md). It finds your computer by itself, records voice notes without the certificate step below, and draws on images with PencilKit. It is optional, and the web page does everything else the same way.

## Get started

```bash
git clone https://github.com/silentFred/riffpad.git
cd riffpad
npm install
npm link          # gives you the `riffpad` command
riffpad setup
```

`riffpad setup` starts RiffPad and walks you through the two things left to do:

1. **Connect your agent.** It prints the one line to run for Claude Code and the snippet for Codex or any other MCP client.
2. **Open the link on your iPad.** Scan the QR code. Then use Share > **Add to Home Screen** so it opens full screen like an app.

Now ask your agent something like:

> Show me a blank canvas on RiffPad and wait for my sketch.

Draw, tap Send, and the agent takes it from there.

In Claude Code you can type `/riffpad` instead, with what you want on the board after it (`/riffpad the main menu`, or a file path). `riffpad setup` installs that command when it finds Claude Code. It connects, shows the pairing code if no iPad is attached, and then keeps acting on each Send until you say stop.

## What you can do on the iPad

| You | On an image | On a 3D model |
|---|---|---|
| Draw with the Pencil | Marks on the image | Marks stick to the model's surface |
| Drag with one finger | Pan | Orbit |
| Pinch | Zoom | Zoom toward your fingers |
| Double-tap with a finger | | Fly in on that spot |
| Hold the Pencil still | Your rough shape snaps clean | The same, on the surface |

There is a pen, a highlighter, pins with labels, an eraser, undo and redo. 3D models also get a wireframe view and a field-of-view slider, which helps inside rooms.

You can start a round yourself too: **+ Sketch**, **+ Image** (camera or Photos) or **+ 3D**.

The **Agent** button shows what the agent asked for and what it is doing right now, so you are not left staring at a still screen.

## Voice notes

Tap the mic, talk while you draw, tap again. Your words are turned into text on your own devices and sent with your marks. The agent even gets the timing, so "make *this* bigger" lands on the stroke you were drawing when you said it.

The speech recognition is [Desert Ant Voz](https://desertant.com), and it runs in one of two places:

- **On the iPad itself.** This is the default, and there is nothing to install: the iPad downloads a voice model of about 350 MB the first time you record, then keeps it. Expect that first note to take a minute. After that the model loads while you talk.
- **On your computer**, as the backup. If your iPad cannot run the model (an older iPad, not enough memory) and the Desert Ant CLI is installed on your computer ([desertant.com](https://desertant.com)), RiffPad quietly uses that instead.

`riffpad doctor` tells you what you have, and `riffpad config voice` lets you force one side or turn voice off.

In Safari one thing is needed either way: **HTTPS**, because Safari only opens the microphone on secure pages (the iPad app does not need this). RiffPad makes its own local certificate. You trust it once on the iPad:
  1. On the iPad, open `http://<your-computer>:7420/ca.crt` and allow the download.
  2. Settings > **Profile Downloaded** > Install.
  3. Settings > General > About > **Certificate Trust Settings** > turn on *RiffPad local CA*.
  4. Ask your agent for the HTTPS link (`riffpad_connect`) and add that one to the Home Screen.

Everything else works without this.

## Clean shapes

Hold the Pencil still at the end of a stroke and your wobbly circle becomes a clean one. The same goes for arrows, rectangles and a dozen other shapes. The agent then knows you drew "an arrow from here to there", not just some ink.

This uses [Desert Ant Labs Shapes](https://desertant.com/models/shapes/), which runs in the iPad's browser. It is free for small projects but it is not MIT licensed: see [Licence](#licence).

## Faster replies

By default your agent asks for feedback and waits. Two things make the loop quicker, and both are covered in the [reference](docs/REFERENCE.md):

- **Riff agents.** Give one item its own small, fast agent that answers each Send in seconds to a minute. Uses Claude Code.
- **Push delivery.** A Send wakes your Codex chat or Claude Code session by itself, so the agent does not have to sit and wait.

## Everyday commands

```bash
riffpad setup      # start riffpad and show how to connect
riffpad url        # the iPad link and QR code again
riffpad pair       # a code for the riffpad iPad app (it finds this computer by itself)
riffpad skill      # install or update the /riffpad command for Claude Code
riffpad doctor     # what works on this computer, and how to fix what does not
riffpad config     # every setting, and how to change it
riffpad stop       # stop riffpad (it starts again when your agent needs it)
```

You do not have to keep anything running. Your agent starts RiffPad when it needs it.

## Settings

The defaults work for most people. If port 7420 is taken or a program lives somewhere unusual, `riffpad config` lists every setting with a one-line explanation:

```bash
riffpad config port 7500
riffpad restart
```

The full list is in [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Is it safe?

RiffPad is made for your home network or Tailscale. The link holds an access token, and anyone who has it can see and change your board, so treat it like a password and never put RiffPad on the open internet. Your images, models and voice notes stay on your computer in `~/.riffpad/`.

Read [SECURITY.md](SECURITY.md) before you turn on riff agents, because they let a Send from the iPad start work on your computer.

## More

- [docs/AGENT-GUIDE.md](docs/AGENT-GUIDE.md): for agents. How to run the loop, what feedback looks like, recipes.
- [docs/REFERENCE.md](docs/REFERENCE.md): every MCP tool, the agent panel, delivery into Codex and Claude Code, 3D model updates.
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): settings and files.
- [CONTRIBUTING.md](CONTRIBUTING.md): run the tests, change the code.
- [ios/README.md](ios/README.md): the iPad app. How to build it and what it adds.
- [docs/NATIVE-IOS-HANDOVER.md](docs/NATIVE-IOS-HANDOVER.md): the working notes behind the iPad app, with measurements.

## Licence

RiffPad itself is [MIT](LICENSE). The Desert Ant Labs name, the ant mark and the dunes picture in the app's credit sheet (`web/desertant-dunes.jpg`) belong to Desert Ant Labs and are not part of that.

The optional parts from [Desert Ant Labs](https://desertant.com) have their own licence, the Desert Ant Labs Source-Available License ([license.desertant.com](https://license.desertant.com)): the Shapes model that cleans up your strokes, and Voz for voice notes (the `desertant` CLI, or the Voz SDK in the browser). In short, they are source-available, not open source. They are free up to 100,000 devices a month and need the credit that RiffPad shows in its sidebar. Building, testing and trying RiffPad needs no key. From SDK 6 on, regular use needs a free API key from [platform.desertant.com](https://platform.desertant.com): set it once with `riffpad config desertAntKey dal_...`, and the iPad page and the iPad app pick it up. The terms on that site are the ones that count, not this summary. The SDKs make a licence check when they load (an install ID, the app ID and the platform, never what you draw or say). RiffPad does not ship any of this: npm installs the SDKs and builds them on your computer, the models are downloaded on first use, and you install the CLI yourself. To leave them out, remove `@desert-ant-labs/shapes`, `@desert-ant-labs/voz` and `onnxruntime-web` from `package.json`.
