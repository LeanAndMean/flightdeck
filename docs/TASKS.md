# Tasks

Short list of current and next work. Git history records what was done.

Last steer: none.

## Current state (2026-11-19)

Flightdeck 0.30.0. One program per machine holds a `scramjet acp` and serves the page: starting, reopening, finding and deleting sessions; prompts with images; the stream with tool cards, diffs and Markdown; approvals, questions and next steps; the model, level and autopilot; Scramjet's typed commands (`/tree`, forks, `/compact`, `!`, `/usage`, `/mcp`, `/sandbox`, `/login`, `@` files and others); notifications; several machines through home's relay (`peers.json`), one machine shown at a time; an overview of every machine's open sessions, with terminals' and other ACP clients' sessions followed read-only (`watch`). Verified by `scripts/try.py browser` (headless Chromium, scripted model), with the far machine on this PC's Windows under WSL, and once with a real model on a small task.

## Current focus

None. `/darkstar:develop <focus>` records a user-given focus here until it is finished.

## Next candidates

Roughly in priority order; reorder freely as the user's needs become clearer.

1. **The shell's design** (`docs/DESIGN.md`, Stages 1), for the author to agree at a steer before it is built: how to get to and from running sessions on every machine at once (rather than a header choosing one), what waits for the user always in sight, the overview as a place of its own rather than an empty view, starting work on any machine, and where usage, MCP, the sandbox and sign-in live instead of dialogs. Propose it with sketches (screenshots of a prototype page, phone and desktop) and what was turned down; build nothing of it until signed off.
2. **The session view against the full screen** (Stages 2): run Scramjet's full screen and Flightdeck on the same session side by side and list every difference (transcript blocks, tool calls, the editor, status line, footer, dialogs, keys); close those Flightdeck can, put the ones needing data ACP does not send under Needs Scramjet.
3. **The shell built** to the agreed design (Stages 3).
4. **An `https://` peer behind Tailscale Serve,** and a phone reaching it: waits for the user to install Tailscale (it needs `sudo`).
5. **A real provider's sign-in from the page** (ChatGPT's or Copilot's device code): the user enters the code; ask at a steer.
6. Scramjet's commands still refused from the page, each waiting for a need: `/settings`, `/scoped-models`, `/hotkeys`, `/keybindings`, `/release-notes`, `/import`.

## Needs Scramjet

What `scramjet acp` lacks, for the author to take to Scramjet; Flightdeck builds around each meanwhile.

- Driving a session a terminal holds, and a watched reply's text and a call's output before they are saved: both need a way into the terminal's process (Scramjet's `docs/RPC.md`, section 12).

## Open questions

- The `Choice:` trailers in Flightdeck's history not yet reviewed by the author: 77 in cf46f41..56f7571 (`git log --format='%h %s%n%(trailers:key=Choice)'`). The shell's design may supersede many of them.

## Retired

Flightdeck's tasks were item 61 of `~/repos/scramjet-rs/docs/TASKS.md` until 2026-11-19 (read it there at 93b418c). A note there pointing here is approved (2026-11-19) but not yet made: that file had another session's uncommitted work.
