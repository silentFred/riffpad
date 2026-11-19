# Security

riffpad is a tool for one person on a network they trust. Here is what that means in practice.

## What riffpad opens up

- **A web server on your network.** The hub listens on every network interface (port 7420, and 7443 for HTTPS) so the iPad can reach it. Set `riffpad config host 127.0.0.1` to close that, at the cost of the iPad.
- **One access token.** Every page, file, API call and socket needs the token from `~/.riffpad/config.json`. The iPad link carries it once and then keeps it in a cookie. Anyone with the token can read and change the whole board. Treat the link like a password. Do not post it, and do not forward the port to the internet.
- **Pairing codes for the iPad app.** `riffpad pair` (or the agent's `riffpad_connect`) makes a 6-digit code that the riffpad iPad app trades for the token, at the one address that needs no token, `POST /api/pair`. A code works once, lives 2 minutes, and is gone after 5 wrong tries; wrong codes in all are limited to 10 a minute. Someone on your network could use that limit to keep you from pairing for a while, but cannot get the token without a code from your computer.
- **An announcement on your network.** The hub tells the local network it is there (Bonjour), with its name and port and a short id that is a hash of the token, never the token itself. `riffpad config bonjour off` stops it. The `riffpad://` link that `riffpad url` prints carries the token, like the other links.
- **Plain HTTP by default.** On a home network or Tailscale that is a reasonable trade. On a shared network, use the HTTPS link.
- **A local certificate authority.** For HTTPS, riffpad makes its own CA in `~/.riffpad/tls/`. If you trust it on the iPad, anyone who gets the CA key from your computer could sign certificates the iPad accepts. Keep that folder private. Remove the profile from the iPad when you stop using riffpad.

## Agents that act on a Send

Showing things and reading feedback is passive. Three features go further, and all are off until an agent turns them on for one item:

- **Riff agents** start a headless Claude Code session in a project folder you choose, in permission mode `auto`. Each Send from the iPad becomes a prompt for it. That session can read and change files in that folder and run commands. Only start one on a folder where you would let an agent work unattended, and stop it when you are done (`riffpad_riff_agent` with `action: stop`, or the Stop button on the iPad).
- **Codex delivery** puts each Send into a Codex chat you named, with `codex queue`. With `codexWake` on, riffpad also resumes that chat if it is idle. Requests for approval inside such a woken turn are declined, never approved.
- **Claude Code channels** push a Send into a running session as a channel event.

In all three, what you write or say on the iPad becomes input to an agent. So the token protects more than the board: someone who can Send to your board can prompt your agent.

Notes are passed to other programs as arguments, never through a shell, and the token is never part of a queued message.

## Your data

Images, models, voice clips and transcripts stay on your computer in `~/.riffpad/`. riffpad sends nothing to a server of its own. Two parts talk to the outside:

- The Shapes model is downloaded once, and its SDK makes a licence check when it loads (an install ID, the app ID and the platform, never what you draw).
- When voice notes are transcribed on the iPad, the iPad downloads the Voz model from Hugging Face once, and that SDK makes the same kind of licence check. The audio itself is transcribed on the iPad and saved on your computer. It goes nowhere else.
- Whatever your agent does with the feedback is up to that agent and its provider.

## Reporting a problem

Please open a [private security advisory](https://github.com/silentFred/riffpad/security/advisories/new) instead of a public issue. Say what you found and how to reproduce it.
