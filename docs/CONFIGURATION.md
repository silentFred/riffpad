# Configuration

RiffPad works without any configuration. Change a setting only when a default does not fit.

## Changing a setting

```bash
riffpad config                  # show every setting and its value
riffpad config port 7500        # change one
riffpad config port --unset     # back to the default
riffpad restart                 # settings apply when the hub starts
```

Settings are saved in `~/.riffpad/config.json`. Each one also has an environment variable. If the variable is set, it wins over the file. That is handy for a one-off run or a test.

| Setting | Environment variable | Default | What it does |
|---|---|---|---|
| `port` | `RIFFPAD_PORT` | `7420` | HTTP port of the hub |
| `host` | `RIFFPAD_HOST` | `0.0.0.0` | Address to listen on. `127.0.0.1` keeps RiffPad on this computer only (the iPad then cannot reach it). |
| `https` | `RIFFPAD_NO_HTTPS=1` turns it off | on | Serve HTTPS with a local certificate. The iPad microphone needs it. |
| `httpsPort` | `RIFFPAD_HTTPS_PORT` | `port` + 23 | HTTPS port |
| `autoArchiveDays` | `RIFFPAD_AUTO_ARCHIVE_DAYS` | `7` | Items you have not touched for this many days move to the archive. `0` turns this off. Nothing is deleted. |
| `compressModels` | `RIFFPAD_NO_COMPRESS=1` turns it off | on | Compress GLB models over 4 MB before they go to the iPad |
| `bonjour` | `RIFFPAD_NO_BONJOUR=1` turns it off | on | Announce the hub on the local network (Bonjour, `_riffpad._tcp`) so the RiffPad iPad app finds it, even when this computer's address changes. The announcement carries no token. |
| `codexWake` | `RIFFPAD_CODEX_WAKE=0` turns it off | on | Wake an idle Codex chat when a Send is queued for it |
| `voice` | `RIFFPAD_VOICE` | `auto` | Where voice notes become text. `auto`: on the iPad, and this computer steps in if the iPad cannot and the Desert Ant CLI is here. `browser` and `hub` force one side. `off` turns voice notes off. |
| `claudeConfigDir` | `RIFFPAD_CLAUDE_CONFIG_DIR` | not set | Claude Code config folder that riff agents use. Set it to choose a Claude account. |
| `claudeBin` | `RIFFPAD_CLAUDE_BIN` | `claude` | Claude Code CLI, for riff agents |
| `codexBin` | `RIFFPAD_CODEX_BIN` | `codex` | Codex CLI, for delivery into Codex chats |
| `desertAntKey` | `RIFFPAD_DAL_API_KEY` | not set | Your Desert Ant API key, for shape snapping and voice notes on the iPad. Keys are free at [platform.desertant.com](https://platform.desertant.com). Both work without a key while you try RiffPad out; the Desert Ant licence asks for one in regular use. The key goes to the iPad page and the iPad app, never to an agent. |
| `desertantBin` | `RIFFPAD_DESERTANT` | `desertant` | Desert Ant CLI, for voice notes |
| `opensslBin` | `RIFFPAD_OPENSSL` | `openssl` | Used once to make the local HTTPS certificate |

The four program settings are only needed when the program is not on your `PATH`.

Two more variables are for special cases and have no saved setting:

| Variable | What it does |
|---|---|
| `RIFFPAD_HOME` | Where RiffPad keeps everything (default `~/.riffpad`). Point it at an empty folder to get a separate, clean board, for example for tests. |
| `RIFFPAD_URL` | Makes the MCP server talk to a hub that already runs somewhere else, such as `http://127.0.0.1:7500`. It then never starts its own. |

## What is in `~/.riffpad`

| Path | Contents |
|---|---|
| `config.json` | Your settings and the access token |
| `state.json` | The board: items, feedback, agent activity |
| `files/` | Images, models, annotated snapshots and voice clips |
| `tls/` | The local certificate authority and server certificate |
| `models/`, `cache/` | The downloaded Shapes model and compressed assets. (The voice model for in-browser transcription lives in the iPad's browser cache, not here.) |
| `hub.log` | The hub's log. Look here first when something does not start. |

## The access token

The token is made the first time RiffPad runs. Every page, file and API call needs it. To get a new one, stop RiffPad, delete the `token` line from `config.json` and start it again. Old links stop working, so open the new link on the iPad.

## More than one agent

All your agent sessions share one hub and one board. That is on purpose: you can show something from one chat and pick up the feedback in another.

## Running without the iPad on the network

RiffPad needs the iPad to reach your computer. On a network that blocks devices from seeing each other (many office and guest networks do), use [Tailscale](https://tailscale.com) on both. `riffpad url` lists a link for every network it finds.
