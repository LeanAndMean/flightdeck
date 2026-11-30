# Flightdeck

A browser dashboard for [Scramjet](https://github.com/LeanAndMean/scramjet) agents on one machine or several, from a phone or a desktop. Flightdeck runs on each machine beside Scramjet, which it starts as `scramjet acp`, and one page lists every machine's sessions and what waits for you on any of them, and shows each session's conversation as Scramjet's own screen draws it, to follow, answer and prompt from wherever you are.

On each machine it lets you start sessions in any of its projects (those it knows offered as buttons), reopen, find and delete them, send prompts, images and commands, complete `@` file references, run `!` commands in the project, compact a conversation, go back to an earlier message, fork from it or branch the whole conversation, see a session's tokens, cost and context in its panel (`Session ▸`, `/usage`), compact, rename or export it there, switch the model or autopilot by typing (`/model`, `/autopilot`, `/new`, `/resume`), see its file, tokens and provider's quota (`/status`), set the thinking level (`/effort`) or cycle it with Shift+Tab and open the model list with Ctrl+L, list the page's keys (`/hotkeys`), download it as a web page (`/export`), reload the agent's settings, see and reconnect its MCP servers (`/mcp`), change its sandbox (`/sandbox`, `/add-dir`), sign in to its providers or save their API keys (`/login`), follow the stream and each subagent a call starts, copy a reply or a code block (`/copy`), a selection in a reply as its markdown, queue messages while the agent works (Alt+Enter for when it would stop), recall earlier ones with Up, be notified when an agent finishes or waits for you, sign a browser out, and answer the agent's approvals, questions and next steps.

## Status

Alpha: each release is a prerelease until called stable. Tried with Scramjet 2.447.0, the newest when this was written (an older one may lack some of what the page shows), in headless Chromium against a scripted model and once with a real model on a small task: two Flightdecks on one Linux machine, and a Linux one relaying to another on the same PC's Windows (WSL). The ARM Linux and Apple silicon macOS builds are checked only by the release's smoke test (it starts, serves the page and relays one turn), the Intel macOS build not at all.

## Install

Flightdeck runs beside [Scramjet](https://github.com/LeanAndMean/scramjet), which it starts as `scramjet acp`: install Scramjet first. Then download your platform's archive from the [releases](https://github.com/LeanAndMean/flightdeck/releases) (`flightdeck-VERSION-PLATFORM.tar.gz`, for `x86_64-linux` and `aarch64-linux` with glibc 2.31 or later, `aarch64-macos`, `x86_64-macos` and `x86_64-windows`) with that release's `SHA256SUMS`, check it and unpack the program into a directory on your `PATH`:

```sh
sha256sum --ignore-missing -c SHA256SUMS    # macOS: shasum -a 256 --ignore-missing -c SHA256SUMS
tar -xzf flightdeck-*-x86_64-linux.tar.gz -C ~/.local/bin flightdeck
```

On Windows, `tar` in a terminal unpacks it too, naming `flightdeck.exe`. Beside the program each archive holds `flightdeck-licenses/`, with Flightdeck's license and its dependencies' notices. From source instead: `cargo build --release`, the program in `target/release/flightdeck`.

`flightdeck update` replaces the program with the newest release, prereleases included, after checking it against the release's `SHA256SUMS` and its version; it replaces nothing when a check fails. A running Flightdeck keeps its version until restarted, and restarting ends its `scramjet acp`: its sessions stay saved, listed with Reopen. Once a day each Flightdeck looks for a newer release and the page shows it beside the machine.

## Use

```sh
flightdeck --project ~/repos/myproject -- --ask
flightdeck token     # paste it into the page once
```

Open `http://127.0.0.1:7717/`. Options after `--` go to `scramjet acp` (`--ask` asks before each tool call, `--sandbox workspace-write` confines commands). `flightdeck --help` lists the rest.

ChatGPT's sign-in from the page is its device code, which OpenAI's page takes only once device code sign-in is on in ChatGPT's Security settings; `/login` in Scramjet's terminal on the same machine signs its Flightdeck in too.

From a phone, over [Tailscale](https://tailscale.com): `tailscale serve --bg 7717` on that machine, then start Flightdeck with `--allow-host <machine>.<tailnet>.ts.net` and open `https://<machine>.<tailnet>.ts.net/`. Why this, and what keeps the token safe: [docs/DESIGN.md](docs/DESIGN.md).

Several machines from one page: run Flightdeck on each, and on the one your browser opens ("home") list the others in `~/.config/flightdeck/peers.json` (`chmod 600`: it holds their tokens):

```json
{"peers": [{"name": "laptop", "url": "https://laptop.tailnet.ts.net", "token": "…"}]}
```

Each token is what `flightdeck token` prints on that machine, and each URL one home reaches (a peer behind Tailscale Serve is started with `--allow-host` its name). The rail lists what waits for you on any machine, with what each asks, then each machine's sessions under their projects (each project's branch and pull request, a `+` to start there, and its newest saved sessions, dimmed, to reopen), its open sessions including those running in terminals or other ACP clients such as Zed, a working one saying what it does now; pressing one opens it. On a desktop it stands beside every page, and `flightdeck` atop it leads to a form starting a session on any machine; on a phone it is the page's home, reached by the bar's back or its `? N` when anything waits, and a session shows, above its status line, the first other session waiting for you. Its foot holds this browser's settings and sign-out. Each machine's place (its name pressed in the rail) starts a session there and has its saved sessions, its usage, its providers' sign-ins and API keys, its versions, and reloads its settings. Pressing a terminal's session shows its conversation as it goes on, read-only: you answer and type in the terminal. Each machine and session has its own address (`#/`, `#/m/<machine>`, `#/m/<machine>/s/<session>`), so back, reload and bookmarks go to it.

On Windows, `scripts/build-windows.sh --release` builds `flightdeck.exe` on Linux (MinGW in Docker); it reads `%USERPROFILE%\.config\flightdeck`. Under WSL with mirrored networking (`networkingMode=mirrored` in `.wslconfig`) WSL and Windows share `127.0.0.1`, so each lists the other as `http://127.0.0.1:PORT` on its own port; under WSL's default NAT, Windows reaches WSL on `localhost`, but WSL reaches Windows only at an address Windows listens on beyond loopback.

## Try it without a model

`scripts/try.py` runs Flightdeck in a scratch home with a scripted model. `serve` prints the address and token and waits; `browser` drives headless Chromium through a journey and saves screenshots:

```sh
cargo build
uv run --no-project --with playwright python scripts/try.py --scramjet "$(which scramjet)" browser
```

Under WSL, `--windows-peer PATH/scramjet.exe` runs the journey's other machine on Windows, with `scripts/build-windows.sh --release`'s `flightdeck.exe`.

## License

Apache License 2.0. The licenses of the crates Flightdeck is built from are in `THIRD_PARTY_NOTICES`, and in each release archive.
