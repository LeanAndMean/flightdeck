# Flightdeck

A browser dashboard for [Scramjet](https://github.com/LeanAndMean/scramjet) agents, on one machine or several, from a desktop or a phone. Flightdeck runs on each machine beside Scramjet, which it starts as `scramjet acp`. One page lists every machine's sessions and what waits for you on any of them, and shows each session's conversation as Scramjet's own screen draws it, so you can follow, answer and prompt from wherever you are.

Scramjet's screen lives in one terminal on one machine. When agents run on your desktop, a laptop and a server at once, or while you are away from the keyboard, Flightdeck is the one place that shows which of them is waiting for an approval, a question or its next step, and lets you answer it there.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/desktop-dark.png">
    <img src="docs/screens/desktop.png" alt="The rail lists a session waiting on the laptop, one working and one done on the desktop; the done one is shown, its edit's diff and the tests passing" width="760">
  </picture>
</p>

> **Before you start:** whoever holds a machine's token controls its agent, which runs commands as you. Flightdeck listens on `127.0.0.1` only, so only that machine reaches it, and every request but the sign-in needs the token. The agent's tool calls run without asking unless you choose otherwise: `flightdeck -- --ask` asks before each one (you answer in the page), and `flightdeck -- --sandbox workspace-write` lets its commands change only the project (on Linux and macOS). The [threat model](docs/DESIGN.md#threat-model) says what protects the token and what is not covered.

## Status

Alpha: each release is a prerelease until called stable. Tried with Scramjet 2.457.0, the newest when this was written (an older one may lack some of what the page shows), in headless Chromium, Firefox and WebKit (Safari's engine) against a scripted model, once with a real model on a small task, and by its author: two Flightdecks on one Linux machine, and a Linux one relaying to another on the same PC's Windows (WSL). The ARM Linux and macOS builds (Apple silicon and Intel) are checked only on GitHub's runners, by each release's workflow: a smoke test (it starts, serves the page and relays one turn), then `install.sh` installing the last release, which `flightdeck update` takes to the new build. The install scripts were also tried by hand against v0.144.1 on x86_64 Linux and on Windows (there with the Path left alone), `install.sh` also against v0.144.2 and v0.145.0, and `flightdeck update` from v0.144.2 to v0.145.0 on x86_64 Linux. Not yet tried: a phone, or another machine, reaching Flightdeck through Tailscale Serve (below).

## Install

Install [Scramjet](https://github.com/LeanAndMean/scramjet) first, and sign in to a model with its `/login` (or later from the page). Then, on Linux or macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/LeanAndMean/flightdeck/master/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/LeanAndMean/flightdeck/master/install.ps1 | iex
```

Each takes the newest release, prereleases included, over HTTPS only, checks its archive against the release's `SHA256SUMS` and the program's version against the release's, installing nothing when either differs, and puts the program in `~/.local/bin` (on Windows `%LOCALAPPDATA%\Programs\flightdeck`, put first on your user Path). `FLIGHTDECK_INSTALL_DIR` names another directory and `FLIGHTDECK_VERSION` another release (`0.103.3`); on Windows `FLIGHTDECK_NO_MODIFY_PATH` leaves the Path alone. Nothing else is changed: when the directory is not on your `PATH`, `install.sh` shows the line to add.

By hand instead: download your platform's archive from the [releases](https://github.com/LeanAndMean/flightdeck/releases) (`flightdeck-VERSION-PLATFORM.tar.gz`, for `x86_64-linux` and `aarch64-linux` with glibc 2.31 or later, `aarch64-macos`, `x86_64-macos` and `x86_64-windows`) with that release's `SHA256SUMS`, check it and unpack the program into a directory on your `PATH`:

```sh
sha256sum --ignore-missing -c SHA256SUMS    # macOS: shasum -a 256 --ignore-missing -c SHA256SUMS
tar -xzf flightdeck-*-x86_64-linux.tar.gz -C ~/.local/bin flightdeck
flightdeck --version
```

On Windows, `tar` in a terminal unpacks it too, naming `flightdeck.exe`. Beside the program each archive holds `flightdeck-licenses/`, with Flightdeck's license and its dependencies' notices. From source instead: `cargo build --release`, the program in `target/release/flightdeck`.

## First steps

In a project's directory:

```sh
flightdeck -- --ask
```

It says where it listens (`http://127.0.0.1:7717/`). Open that address, and paste what `flightdeck token` prints on the same machine into the page: the browser keeps it in a cookie, so you sign in once. Then the machine's `+` in the rail starts a session in that project, or in another directory you type; type a prompt and press Enter. Options after `--` go to `scramjet acp`; `flightdeck --help` lists Flightdeck's own (`--listen`, `--project`, `--scramjet`, `--allow-host`).

## What it does

### The rail and what waits for you

The rail lists first what waits for you on any machine, with what each asks (`Allow: cargo test login`, a question, a next step), then each machine's sessions under their projects: each project's branch and open pull request, a `+` to start there, its newest saved sessions dimmed to reopen, each saying how it ended, a working session's second line saying what it does now, and a finished one's its last reply's first line. On a desktop it stands beside every page, and beside it at `#/` are a form to start a session on any machine and every machine's saved sessions under their projects, each with its last reply's first line, searched together; on a phone it is the page's home, reached by the bar's back or its `? N` when anything waits, and a session shows above its status line the first other session waiting for you. The browser can notify you when an agent finishes or waits, without the agent's words. Its foot holds this browser's settings and sign-out.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screens/phone-dark.png">
    <img src="docs/screens/phone.png" alt="On a phone, a session on the laptop asks to run cargo test login, with Allow, Allow all calls this session and Deny" width="300">
  </picture>
</p>

### A session

A session's view is Scramjet's own screen as a page draws it: the stream with tool cards, diffs, Markdown and thinking, the status line and footer. Approvals, questions and next steps take the message box's place, as they do in the terminal, while the rail and other sessions stay usable. You can send prompts, images, `@` file references, paths completed by Tab, `!` commands and Scramjet's commands (`/model`, `/effort`, `/compact`, `/tree` to go back or fork, `/fork`, `/resume`, `/status`, `/usage`, `/mcp`, `/sandbox`, `/login`, `/export`, `/copy`, `/hotkeys`, `/system-prompt`, `/release-notes` (Flightdeck's own) and others), queue messages while the agent works (Alt+Enter for when it would stop), recall earlier ones with Up, and interrupt with Escape. Its panel (`Session ▸`, or `⋯` on a phone) has its tokens, cost and context, Compact, Rename and Export, its MCP servers and its sandbox. Each machine and session has its own address (`#/`, `#/m/<machine>`, `#/m/<machine>/s/<session>`), so back, reload and bookmarks go to it.

### A machine's place

A machine's name in the rail opens its place: a form to start a session there, its saved sessions (searched, threaded or by date, renamed and deleted), its usage, its providers' sign-ins and API keys, its Scramjet and Flightdeck versions, and Reload settings. ChatGPT's sign-in from the page is its device code, which OpenAI's page takes only once device code sign-in is on in ChatGPT's Security settings; `/login` in Scramjet's terminal on the same machine signs its Flightdeck in too.

### Several machines

Run Flightdeck on each machine, and on the one your browser opens ("home") list the others in `~/.config/flightdeck/peers.json` (`chmod 600`: it holds their tokens):

```json
{"peers": [{"name": "laptop", "url": "http://127.0.0.1:7718", "token": "…"}]}
```

Each token is what `flightdeck token` prints on that machine, and each URL one home reaches. Home relays to each peer with its token; the browser talks to home only and never holds the peers' tokens. A machine that cannot be reached is listed with why.

Under WSL with mirrored networking (`networkingMode=mirrored` in `.wslconfig`), WSL and Windows share `127.0.0.1`, so each lists the other as `http://127.0.0.1:PORT` on its own port; under WSL's default NAT, Windows reaches WSL on `localhost`, but WSL reaches Windows only at an address Windows listens on beyond loopback. On Windows Flightdeck reads `%USERPROFILE%\.config\flightdeck`.

For a phone or another machine over [Tailscale](https://tailscale.com) (not yet tried): `tailscale serve --bg 7717` on that machine, then start Flightdeck with `--allow-host <machine>.<tailnet>.ts.net` and open, or list as a peer, `https://<machine>.<tailnet>.ts.net/`. Flightdeck itself still listens on `127.0.0.1` only; Tailscale brings the tailnet's devices to it over HTTPS.

### Sessions in terminals and other clients

The rail also lists the sessions running in Scramjet's terminals and in other ACP clients such as Zed on each machine. Pressing one shows its conversation as it goes on, read-only: you answer and type in the terminal.

### Updates

`flightdeck update` replaces the program with the newest release, prereleases included, after checking it against the release's `SHA256SUMS` and its version; it replaces nothing when a check fails. Once a day each Flightdeck looks for a newer release and the page shows it beside the machine.

## Updating, uninstalling and troubleshooting

**Updating:** run `flightdeck update` on each machine, then restart Flightdeck there. A running Flightdeck keeps its version until restarted, and restarting ends its `scramjet acp`: its sessions stay saved, listed with Reopen. The first session a browser starts after home's update opens with What's new, the changes since the version it last showed.

**Uninstalling:** delete the program (and on Windows its directory's entry in your user Path, if the installer put it there), `~/.config/flightdeck` (its token and `peers.json`) and `~/.local/state/flightdeck` (the update check's note). Sessions are Scramjet's and stay in Scramjet's own directories.

**Troubleshooting:**

- `Address already in use`: another program, or another Flightdeck, holds port 7717; start it with `--listen 127.0.0.1:PORT`.
- `That is not this machine's token`: each machine has its own; run `flightdeck token` on the machine whose address you opened. To make a new token, delete `~/.config/flightdeck/token` and restart; every browser signs in again.
- `Could not start scramjet` when starting a session: Scramjet is not on Flightdeck's `PATH`; install it or give `--scramjet PATH`.
- `This server does not answer to that host` at a name other than `127.0.0.1` or `localhost`: Flightdeck answers only to its own addresses, against DNS rebinding; add the name with `--allow-host`. Home's rail says a peer `does not answer to the host in its URL` for the same reason, and `refuses the token this machine has for it` when `peers.json` holds an old token.
- Something Scramjet's screen shows is missing from the page: update Scramjet; the page follows what `scramjet acp` sends, and older versions send less.

## Try it without a model

`scripts/try.py` runs two Flightdecks in a scratch home with a scripted model. `serve` prints the address and token and waits; `browser` drives headless Chromium through a journey and saves screenshots:

```sh
cargo build
uv run --no-project --with playwright python scripts/try.py --scramjet "$(which scramjet)" serve
```

Under WSL, `--windows-peer PATH/scramjet.exe` runs the journey's other machine on Windows, with `scripts/build-windows.sh --release`'s `flightdeck.exe`. `scripts/screens.py` takes this page's screenshots the same way.

## How it's built

For whoever forks it. One Rust program (`src/`) runs one `scramjet acp` and serves a page with no build step: the files under `web/` are embedded as they are (`FILES` in `src/web.rs`) under a Content Security Policy that allows only the page's own scripts and styles. Everything the agent sends is shown as text, never as HTML (`docs/DESIGN.md` has the threat model).

- **The server:** `agent.rs` keeps the agent's process and numbers what it sends into a log a browser catches up from; `web.rs` has the API (`/api/rpc` passes a request to the agent, `/api/stream` streams the log, `/api/history` gives a session's, `/api/answer` answers what the agent asked) and the checks on every request; `peers.rs` relays another machine's API under `/m/NAME/`; `highlight.rs`, `paths.rs`, `place.rs` and `pull.rs` give code colors, path completions, a session's place and its pull request; `update.rs` is `flightdeck update`.
- **The page:** `web/index.html` loads its scripts in order, ordinary scripts sharing one scope, each starting with what it holds: `markdown.js` (replies' Markdown made into elements); `base.js` (shared state, the API); `places.js` (addresses, machines, the stream); `conversation.js` (the events into a session's view); `calls.js` (tool calls, outputs, diffs, subagents); `rail.js` (the rail, a machine's place, the session lists); `session.js` (the shown session's status line, footer and sign-ins); `asks.js` (approvals, questions, next steps, notifications); `commands.js` (the built-in commands and pickers); `reports.js` (what `/status`, `/usage`, `/hotkeys` and others show); `tree.js` (`/tree`); `panel.js` (the session's panel: usage, MCP servers, sandbox); `prompt.js` (the message box and keys, then the page's start). `app.css` is the look, `sw.js` only shows notifications.
- **The protocol:** ACP v1 as Scramjet speaks it (Scramjet's `docs/RPC.md`): `session/new`, `load`, `list`, `prompt`, `cancel`, `close`, `delete` and `set_config_option`; `session/update`'s chunks, tool calls, usage, commands and options; `session/request_permission`, `elicitation/create` and `authenticate`. Scramjet's extensions, named `_io.github.leanandmean.scramjet/…`, give the rest: `tree`, `fork`, `navigate_tree`, `compact`, `rename`, `bash`, `usage`, `mcp`, `sandbox`, `next_step`, `queued`, `display` and others.
- **Where to change what:** the look in `app.css`; how something the agent sends is shown in `conversation.js` (its `update`) and `calls.js`; a built-in command in `commands.js` (`BUILTINS`, `typedAction`); a key in `prompt.js`. `scripts/try.py browser` plays a journey against a scripted model and screenshots it, the check that the page still works.

## License

Apache License 2.0. The licenses of the crates Flightdeck is built from are in `THIRD_PARTY_NOTICES`, and in each release archive.
