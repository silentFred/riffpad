# Contributing

Thanks for wanting to make riffpad better. It is a small codebase on purpose: plain Node.js for the hub, plain ES modules for the iPad app, no build step for either.

## Find your way around

| Path | What lives there |
|---|---|
| `bin/riffpad.js`, `src/cli.js` | The `riffpad` command |
| `src/mcp.js` | The MCP server your agent launches. It starts the hub when needed. |
| `src/hub.js` | The hub: web server, WebSocket, board state |
| `src/config.js` | Settings. Every setting is one row in `SETTINGS`. |
| `web/` | The iPad app. The hub serves it straight from disk, so a page reload picks up your change. |
| `tools/glb-riff.mjs` | Fast edits on a GLB from riffpad marks (used by riff agents) |
| `docs/` | Guides for agents and people |
| `test/` | One file per area. Each starts its own temporary board. |

`CLAUDE.md` has denser notes for coding agents that work on this repo.

## Run it from your checkout

```bash
npm install
npm link
riffpad setup
```

Changes in `web/` show up after a reload on the iPad. Changes in `src/` need `riffpad restart`.

## Test

**Never test against your real board.** Every test starts a throwaway hub with its own folder, and you can do the same by hand:

```bash
RIFFPAD_HOME=/tmp/riffpad-scratch RIFFPAD_PORT=7431 RIFFPAD_NO_HTTPS=1 riffpad serve
```

```bash
npm run test:browsers   # once: the Chromium build for the pinned Playwright
npm test                # every test, each on its own temporary board (port 7431)
npm test -- delivery navigation   # only those
```

Manual smoke checks against a scratch board:

```bash
RIFFPAD_HOME=/tmp/rp RIFFPAD_PORT=7431 node test/smoke.mjs some.png some.stl
WAIT=600 RIFFPAD_HOME=/tmp/rp RIFFPAD_PORT=7431 node test/smoke.mjs   # wait for a Send
```

Delivery checks (isolated temporary boards; fake Codex, no real agent messages):

```bash
node test/delivery.mjs
node test/delivery-integration.mjs
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node test/agent-panel.mjs
```

## Before you open a pull request

- `npm test` passes.
- A new setting is in `SETTINGS` (`src/config.js`) and in `docs/CONFIGURATION.md`.
- A new MCP tool or a change in what agents receive is in `docs/AGENT-GUIDE.md`.
- No personal paths, tokens or network addresses in code, docs or test fixtures.
- The Desert Ant SDK and model files are not committed. npm and the hub fetch them.

## Ideas that are open

- Several boards, or one per agent session
- A history view that shows rounds side by side, and an image diff
- Agent marks that you can accept or move
