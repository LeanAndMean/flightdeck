# Tasks

Short list of current and next work. Git history records what was done.

Last steer: none.

## Current state (2026-12-01)

Flightdeck 0.149.1; the last release v0.145.0 (2026-12-01). 0.146.0 passed the journey against a 2.461.0 build in Chromium (both schemes), Firefox and WebKit; 0.147.0 also in Chromium's dark scheme, Firefox and WebKit, 0.148.0 in Chromium and Firefox, light scheme, and 0.149.1 against the installed 2.466.0 in Chromium (both schemes), Firefox and WebKit (a 2.461.0 build for the earlier ones: `git clone ~/repos/scramjet-rs /tmp/sj-src` and `CARGO_TARGET_DIR=/tmp/sj-target cargo build --release --offline` there, leaving scramjet-rs untouched; the installed one is now 2.466.0). `README.md` says what it does. Verified by `scripts/try.py browser` (scripted model) on 2026-12-01: at 0.145.0 against Scramjet 2.457.0 in headless Chromium in both schemes and with the far machine on this PC's Windows under WSL (Scramjet 2.457.0's release from `scripts/fetch-scramjet.sh x86_64-windows DIR`: scramjet-rs's MinGW build is too old for the journey); with the page split into files against 2.454.0 in Chromium, Firefox 153 and WebKit (below), light scheme. A session of 2000 calls reopens in about 3 s, also with Chromium slowed four times as a phone. Once with a real model on a small task. The install scripts were run from the README's one-liners against v0.103.3 and v0.144.1 (x86_64 Linux in a scratch home; this PC's Windows into a scratch `FLIGHTDECK_INSTALL_DIR` with `FLIGHTDECK_NO_MODIFY_PATH`), `install.sh` also against v0.144.2 and v0.145.0, `flightdeck update` from 0.103.2, 0.103.3, 0.144.1 and 0.144.2. On 2026-12-03 the release workflow's rehearsal installed v0.145.0 with `install.sh` and updated it to 0.148.0 on x86_64 and aarch64 Linux and aarch64 and x86_64 macOS (`scripts/upgrade.py`), and smoke-tested the x86_64 macOS archive for the first time. Untried: `install.ps1` writing the user Path (it changes this PC's real Path), a real Safari, a real Firefox.

Releases: each only at the author's ask (the steer of 2026-12-01, dropping the leave of 2026-11-30 to release for the install scripts unasked).

## Current focus

Stage 7, the move out of alpha (`docs/DESIGN.md`, agreed 2026-12-03). Features are frozen: only fixes, and keeping up with what a newer Scramjet's screen or `scramjet acp` changes. In order:

1. The author's own real use for a few days; fix what it finds.
2. The stable release: the README's Status saying stable, what stable covers (a machine on `127.0.0.1`, an SSH tunnel, `peers.json`) and what 1.0.0 promises, with what was never tried listed (Tailscale Serve and a phone, real Safari, `install.ps1` writing the Path, whatever the runners cannot cover); `Cargo.toml` at 1.0.0; the tag at the author's ask. `release.yml` already publishes a full release, titled without `(alpha)`, for a version from 1.0.0 (its publish step runs only on a tag, so a rehearsal cannot show it).

## Standing facts

- Scramjet's `CHANGELOG.md` is read to 2.466.2 (checked again 2026-12-03, nothing newer;2.455.0–2.466.2 change nothing over ACP; 2.462.0's `--mcp-config` is a launch flag the page does not use; 2.463.0's banner trail is drawn in 0.149.0): read on from there. Older Scramjets send none of 2.450.0–2.453.0's fields; the page shows what it did without each.
- `scripts/compare.py CASE` shows one scripted case in the full screen (under tmux, drawn as `term.png`) and in the page (`page.png`); add cases to its `CASES`, a case's project files to `FILES`; `--phone`, `--light`, `--bottom NAME`, `--banner NAME [--rows N --top]`, `--wait N`; `ALLOW` names the cases whose first approval each side answers with allowing all. Every case was matched by 2026-12-01.
- Chromium: Playwright's cached headless shell (1234) denies notifications and fails the journey, and the Playwright uv resolves wants a headless shell (1255) not downloaded: `FLIGHTDECK_CHROMIUM` at the full `~/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome` passes. It rejects the network's TLS-inspecting proxy's certificate (curl is fine): a look at a public GitHub page needs a context with `ignore_https_errors=True`.
- Firefox: `FLIGHTDECK_BROWSER=firefox PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 uv run --native-tls --no-project --with 'playwright==1.62.0' python scripts/try.py --scramjet PATH browser` (`markdown` too), after `playwright install firefox` with that version (`firefox-1538`, Firefox 153, still built for Ubuntu 20.04; 1.65's needs a newer libstdc++ and NSS). 1.44's Firefox 125 has Juggler bugs (a fill or key refused mid-journey, Back after a reload doing nothing): don't use it. Headless it has no pointer, so `launch` sets `ui.primaryPointerCapabilities` for a mouse; it shows no notification, and its `ClipboardEvent` constructor drops a `DataTransfer`'s data, so the journey's pastes set `clipboardData` on the event.
- WebKit: `FLIGHTDECK_BROWSER=webkit PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 uv run --native-tls --no-project --with 'playwright==1.44.0' python scripts/try.py --scramjet PATH browser` (`markdown` too). Playwright 1.65 has no WebKit for this Ubuntu 20.04; 1.44's WebKit (`webkit-2003`, Safari 17.4's engine) runs once eight libraries are unpacked without `sudo`: `apt-get download libwoff1 libwebpdemux2 libenchant-2-2 libsecret-1-0 libflite1 libevdev2 libgles2 gstreamer1.0-libav`, `dpkg -x` each, their `usr/lib/x86_64-linux-gnu/*.so*` copied into `~/.cache/ms-playwright/webkit-2003/minibrowser-wpe/sys/lib` (its launcher sets its own `LD_LIBRARY_PATH`). That WebKit has no undo, notifications, clipboard reading or JPEG encoder, so the journey leaves those to Chromium; it lays a row out a whole pixel high (18 px for 18.9).
- The Windows smoke test can run here with a scratch Windows Python: `uv.exe python install 3.12` with `UV_PYTHON_INSTALL_DIR` under Windows' temp, the archive, `smoke.py` and `fetch-scramjet.sh x86_64-windows`'s Scramjet copied there (it also writes `C:\Users\<user>\.local\bin\python3.12.exe`: remove both after).
- Scramjet's gallery photographs its looks: `cd ~/repos/scramjet-rs && uv run --offline scripts/gallery.py /tmp/OUT --looks panels,tinted --bottoms pi,bar --themes scramjet-dark,scramjet-light --binary $PWD/target/release/scramjet` (output under /tmp only; scramjet-rs stays unedited).
- GitHub's anonymous API answers a shared runner's address 403 once its hourly allowance is spent (x86_64 Linux and macOS on 2026-12-03): the workflow reads releases through the signed-in `gh` and hands `install.sh` the version.
- The x86_64 Linux release build (`scripts/build-linux.sh`) installs gcc in an `ubuntu:20.04` image from `archive.ubuntu.com`, which timed out for about 90 minutes on 2026-12-01 (ARM uses `ports.ubuntu.com`; `azure.archive.ubuntu.com` answered): when it fails so, `gh run rerun ID --failed` once the archive answers. On 2026-12-01 the tag's macOS job waited 15 minutes for a runner and was cancelled with no step run; the same rerun passed.
- Just after a `session/load`, `scramjet acp` was still running 2 s after a SIGTERM, so the journey kills it with SIGKILL. Playwright's `expect` misses within its 5 s what a 0.1 s `evaluate` poll finds at once on the 2000-call page (42,000 nodes).

## Next candidates

Roughly in priority order; under Stage 7's freeze only what is a fix, or keeping up with Scramjet, is taken.

1. **The session view against the full screen** (Stages 2, done 2026-12-01). Still different, each kept or waiting on Scramjet:
   - `/model`'s picker: no output rate after a model's id (the full screen's from its own measurements; `usage_update` gives only the current model's); no scope or Tab (`enabledModels` does not reach the page), so always `Select model` over every provider's.
   - A reasoning model with no level set shows `• default` in the footer, where the full screen shows none (so the list can be reached).
   - A call's heading whose tool name takes half the width or more: its title's later rows go back under the output (`design.rs`'s `indent_of`); the full screen places the whole first row after the name and cuts it at its edge. For the author to take to Scramjet if wanted.
   - `/status`: no Messages counts; its tokens the session's on every branch, not the current conversation's.
   - `/mcp`: `Command:` names the program alone (`mcp` withholds the arguments); with no servers it says `the settings`, the settings file's path not reaching the page.
   - `/usage`: no `Costliest session` or `(down N% on the 30 before)`; of the details only Today, Last 30 days and the 30 days by provider and model; a provider's tab shows Today and This week only when it alone answered in the last 30 days; `No responses saved in the last 30 days.` where the full screen may show older spending.
   - The `/` list leaves out the 8 built-ins the page refuses; `/exit` is listed as `Close this session (it stays saved)`; Tab in an empty box stays the browser's (the keyboard's one way out); `/mcp reconnect `'s servers are the session's, not the settings'; always five rows (`autocompleteMaxVisible` does not reach the page); descriptions dropped below 11 columns of room.
   - `/context` is refused by `scramjet acp` (declined by Scramjet in #15). `/export`'s download says `(downloaded)`; `/reload` names no keybindings or themes.
   - `/login`: `/logout` lists no saved API key; Local models only on Scramjet's screen; no `auth.json` path, no model count for a key. Saving a key for a built-in provider makes Scramjet ask that provider for its models even under `SCRAMJET_OFFLINE=1`: a try saves `scripted`'s.
   - `/sandbox`: subagents' `same as the main agent` never `(set here)`, their list's way back always the same sentence; Ctrl+S and Ctrl+R taken only while the screen has the focus.
   - The page's own, kept: each call's `Input` toggle and folding (`▸` for the rule's first `─`), `Copy` under a reply, `show all` for `(Ctrl+O to expand)`, the session's name and autopilot on the footer's first line, the prompts' buttons (Allow, Deny, Decline, Dismiss, Close) rather than `y/N/a`, Escape denying an approval; a request naming no session (a sign-in from a machine's place) stays a dialog over the page. A selection copies its markdown, an item or heading selected whole with its mark.
   - `/hotkeys` lists the page's own keys and has no Enter (Scramjet's keybindings file does not reach the page); the message box grows to 30% (`editorMaxHeightPercent` does not reach it).
   - The banner: a Claude Code plugin's commands stay under their set; no `[Providers]`; `card`'s `loaded` counts no agents and only the commands `available_commands_update` lists.
   - A next step's thinking level: only the session's model's levels (`thought_level` lists the current model's).
   - `/tree`: it opens on the default filter and `/tree N` numbers that filter's rows (`treeFilterMode` does not reach the page); the page's buttons kept; Ctrl+D/T/U/L/A are the browser's, so the filters are a list, Tab and Ctrl+O (`Tab filters` in its keys); PgUp/PgDn page; Shift+T's label times wait on Scramjet.
   - Keys: Alt+Up waits on Scramjet; Up recalls every branch's prompts and `!` commands (a `!!` as `!`), then those of the sessions this page showed before, until it reloads; Ctrl+P stays the browser's print (agreed 2026-11-19); the Emacs keys and Ctrl+Z/Ctrl+Y are the browser's, undo in its own steps.
   - The machine place's Saved against `/resume`: no path (Ctrl+P); a session a terminal holds cannot be renamed; the filter reads the name or first prompt and id only (`session/list` sends no text); Ctrl+N's list is `Show all · named`.
   - A hyphenated word is kept whole at a row's end in Chromium and Firefox. In WebKit (since 0.144.2) a lone one is a box of its own, so text after one wider than its row starts below it, and one split across elements breaks after its hyphen.
   - A phone's 8 px margins leave its cards about two columns fewer than a 48-column terminal's.
2. **A real provider's sign-in from the page** (ChatGPT's or Copilot's device code): agreed 2026-11-23 as one short try with whichever account the author uses, deferred by the author the same day. ChatGPT's failed on the author's account's device-code setting on 2026-11-29 (issue #4: the page says what the setting is, with New code and the terminal's `/login` as ways on); Copilot's is untried. It needs the author there: ask first, never try it alone. `scripts/try.py` runs Scramjet with `SCRAMJET_OFFLINE=1` in a scratch config, so the try drops that flag (the sign-in lands in a scratch `auth.json`).
3. **An `https://` peer behind Tailscale Serve,** and a phone reaching it: deferred by the author (2026-11-23, again 2026-12-01: not to be proposed again until the author raises it). When taken up: Tailscale on Windows rather than in WSL (one tailnet device serving both this PC's Flightdecks, WSL's reached through mirrored networking's shared loopback; it needs Windows' admin rights, not `sudo`). First check that Serve on Windows reaches the Flightdeck in WSL.
4. Scramjet's commands still refused from the page, each waiting for a need: `/settings` (and `/config`), `/scoped-models`, `/keybindings`, `/import` and `/theme` (the page takes the browser's scheme, and says so).
5. **Long sessions:** what remains is the replay's own time and the page's 42,000 nodes for 2000 calls; look again if a real session feels slow, measuring with the journey's `write_long_session` and CDP's `Emulation.setCPUThrottlingRate`.

## Needs Scramjet

What `scramjet acp` lacks, for the author to take to Scramjet; Flightdeck builds around each meanwhile. Bundles A–C (Scramjet #6–#8, 2026-11-23) and #12–#16 (2026-11-30) were taken and closed; what Scramjet delivered is built. What it declined ("a new issue if still needed") is below; one goes back to Scramjet only at the author's ask (none re-raised at the steer of 2026-11-30).

- **A. The looks** but `tinted` and `panels` (`classic`, `rails`, `margin`, `cards`, `ribbons`, `outline`, `timeline`, `mono`), drawn as `tinted`: not built until the author says otherwise (the steer of 2026-11-30 after 0.134.1). `pi`'s `, auto` waits on `compaction.enabled`.
- Driving a session a terminal holds, and a watched reply's text and a call's output before they are saved: both need a way into the terminal's process (Scramjet's `docs/RPC.md`, section 12); out of scope in `docs/DESIGN.md`.
- `/goal` and `/loop`: refused as built-ins, so the page says they run only on Scramjet's own screen; the footer's `loop every 5m` waits on them too.
- Restoring queued messages to the box (Alt+Up): no call takes queued prompts back.
- A label's time in `tree` (Shift+T).
- The settings' `treeFilterMode`, which `/tree` opens on and `/tree N` numbers by.
- A reopened session's window before its context is known (the full screen's `?/200k (?%)`, the page's `?`).
- The footer's `auto` while compaction runs by itself.
- `/status`'s message counts and tokens over the current conversation; `/context`'s sizes.
- ChatGPT's browser sign-in with its local port, for a page on the agent's own machine (issue #4).
- The session list's prompts' text, for the filter.
- A model's measured output rate in `/model`'s list; `mcp`'s server arguments without secrets; `/usage`'s costliest sessions and older rows; `/logout` of a saved key; `sandbox` saying where subagents' lists come from.
- The start's `! Claude Code's files are here but not read (…)`: the full screen's own, not sent over ACP.

## Open questions

- The `Choice:` trailers not yet reviewed by the author (`git log --format='%h %s%n%(trailers:key=Choice)'`): 455 in the history, 56 reviewed at the steers of 2026-11-19 to 2026-12-02 (0.144.3 to the v0.145.0 release's 7 all kept on 2026-12-02), so 399 wait. Not blocking, Stage 7's release included (the author, 2026-12-03, reviewing none then). Next time, newest first in these groups: 0.146.0–0.148.0 (5); 0.135.0 to the v0.144.2 release (33, four reviewed; 0.140.0's What's new per browser, 0.141.0's `/exit` stopping a turn, 0.142.0's rename through `session/resume` and 0.144.1's record told by its text were kept); 0.126.0–0.134.1 (24; 0.128.0's payload rebuilt, 0.130.0's `/model NAME` as `exact`, 0.131.0's hidden key field, 0.133.0's `/fork` picker kept); 0.108.1–0.125.0 (54); then 0.107.0's other seven and 0.108.0's three, the rail's 13 (0.101.0, 0.102.0), the rest since 0.100.0; 0.92.0–0.99.0 (0.99.0's nine on prompts in the box; 0.92.0's and 0.93.0's dialog choices likely gone with issue #1); 0.65.0–0.91.0 (the tinted work); the shell's 0.55.0–0.64.0 as one sweep (deferred by the author on 2026-11-23); 0.24.0–0.54.0 (many made against panels and pi and superseded: sort those out for one confirmation); 0.1.0–0.23.0 (its foundations are the agent's own decisions in `docs/DESIGN.md`); and 16 on docs-only commits.

## Retired

Flightdeck's tasks were item 61 of `~/repos/scramjet-rs/docs/TASKS.md` until 2026-11-19 (read it there at 93b418c). A note there pointing here was approved that day, but `CLAUDE.md` forbids edits to scramjet-rs (2026-11-19): it is the author's to make.
