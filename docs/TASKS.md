# Tasks

Short list of current and next work. Git history records what was done.

Last steer: none.

## Current state (2026-11-19)

Flightdeck 0.50.0. One program per machine holds a `scramjet acp` and serves the page: starting, reopening, finding and deleting sessions; prompts with images; the stream with tool cards, diffs and Markdown; approvals, questions and next steps; the model, level and autopilot; Scramjet's typed commands (`/tree`, forks, `/compact`, `!`, `/usage`, `/mcp`, `/sandbox`, `/login`, `@` files and others); notifications; several machines through home's relay (`peers.json`), one machine shown at a time; an overview of every machine's open sessions, with terminals' and other ACP clients' sessions followed read-only (`watch`). Verified by `scripts/try.py browser` (headless Chromium, scripted model), with the far machine on this PC's Windows under WSL, and once with a real model on a small task.

## Current focus

None. `/darkstar:develop <focus>` records a user-given focus here until it is finished.

## Next candidates

Roughly in priority order; reorder freely as the user's needs become clearer.

1. **The session view against the full screen** (Stages 2). First pass (2026-11-19): one scripted conversation (a command, Markdown, an edit, a write, a failed read, the `/` menu) in the full screen under tmux (`tmux capture-pane -e`, drawn to HTML) and in the page, desktop width, dark. Tool cards (name, output previews) closed in 0.31.0, Enter sending in 0.32.0, the status line's `Waiting for you 4s` in 0.33.0, a call's `✓`/`✗` glyph in 0.34.0, the footer's two lines in 0.35.0 (but for what waits on Scramjet, below, and `~` for the home directory: the page does not know it), code blocks' fences and syntax colors in 0.36.0 (home's `POST /api/highlight`, the full screen's grammars), a read's and a write's file in its language's colors in 0.37.0, a Markdown file read rendered as a document in 0.38.0 (always: the page does not know `markdown.toolDisplay`), tables in 0.39.0 (an HTML table drawn as the full screen's box: its lines a rule per row in the terminal, thinner here; a table too wide scrolls here, where the full screen wraps its cells or shows it as written). the status line's `Waiting for you Ns` while a turn waits on an approval or a question in 0.41.0 (timed from when the page learned of it: after a reload, from the reload), questions in 0.42.0 (the full screen's heading, the message rendered, the options listed with their descriptions; the full screen also puts the message in the transcript, which the page's tool card does already), next steps in 0.43.0 (numbered, `(fresh session)`, `[recommended]`, each command's session and the model chosen in the list; `scripts/compare.py suggest`), thinking in 0.44.0 (inline, italic, Markdown; `Hide the model's thinking` in `This browser` for Ctrl+T, which a browser keeps; the page does not know the user's `hideThinkingBlock`, so it shows thinking until hidden here; `scripts/compare.py thinking`, the scripted provider's `thinking` part), the status line while a turn works in 0.45.0 (spinner, `Thinking`/`Responding`/`Running`/Scramjet's `status` text, seconds, `(Esc to interrupt)`, Escape stopping; `scripts/compare.py --wait 3 stream`), compaction in 0.46.0 (`[compaction]`/`[branch]` and the full screen's heading, the summary's first 10 lines open, the footer's `?` context after it; `scripts/compare.py compact`, whose `THEN` sends `/compact` after the prompt; the page counts the summary's source lines where the full screen counts its wrapped rows), a suggested text step put in the message box when chosen in 0.47.0 (as the full screen's editor; only for the shown session's list, the page having no per-session drafts; `compare.py suggest`'s text step had no `reason`, which Scramjet requires of a listed step), `/tree`'s list in 0.48.0 (the full screen's layout, wording, filters, search, folding and position, checked against the cases in Scramjet's `src/agent_cli/tree.rs` tests; `scripts/compare.py tree`), a phone's width in 0.49.0 (`scripts/compare.py --phone`, 48 columns against 390 pixels: the banner's lists broken between names as `banner.rs`'s `flow`, the footer's place cut at its end; approvals, questions, next steps, edits and `/tree` otherwise as at desktop width), the message box's Up and Down and Alt+Enter in 0.50.0 (the session's prompts and `!` commands, not built-ins, from the first row and the last, measured as the box wraps; Alt+Enter's follow-up through `session/prompt`'s `_meta` `queue`). Still different, most useful first:
   - Approvals (`scripts/compare.py approve`): the full screen asks inline under the status line (the call's detail, `Run in …`, then `Allow? [y/N, a = allow all until exit]`); the page's dialog adds the kind (`execute`) and the arguments as JSON. Whether the page should drop the JSON is a choice for the shell's design.
   - A warning (an MCP server not available) is in the warning color there, dim here: waits on Scramjet (Needs Scramjet).
   - The opening banner (0.40.0) is the `header` one, the author's `banner` setting, whatever the user chose: the page does not know the setting; and has no `[Context]` (Needs Scramjet).
   - A next step's thinking level: the full screen's list cycles the chosen model's levels (Shift+Tab); the page offers the session's levels only, so none when its model has no levels, and cannot offer another model's (`thought_level` lists the current model's). The page's list has no `effort: off` line where the model has no levels.
   - The user's `hideThinkingBlock`: `scramjet acp` does not send it (Needs Scramjet, below).
   - The status line's `Preparing NAME` while the model writes a call: `scramjet acp` sends the call only once written (`progress`'s `StreamProgress::Call` sends nothing), so the page says `Responding` or `Working` meanwhile (Needs Scramjet).
   - A compaction's `kept the last N items`, and an automatic one's reason under the heading: `scramjet acp` sends neither (Needs Scramjet).
   - `/tree`: the full screen draws it in place of the message box, the page in a dialog that keeps its buttons (go back, fork, label, summarize: the full screen's Enter, `/fork`, Shift+L and its `Summarize branch?` question); Ctrl+D/T/U/L/A are the browser's, so the filters are a list and Ctrl+O; Left and Right move in the search box, so PgUp/PgDn page; Shift+T's label times wait on `tree` sending a label's time (Needs Scramjet).
   - Keys still different: Alt+Up (restore queued messages to the box) has no call in `scramjet acp` (Needs Scramjet); Up recalls only the prompts the page shows (the branch shown, this session), where the full screen's recall every branch's and those of each session the process opened; Shift+Tab (thinking level), Ctrl+P (model) and Ctrl+O (tool output) not bound yet: Shift+Tab and Ctrl+P are the browser's (focus, print), so each needs a choice of key or none; the editor's Emacs keys (Ctrl+A/E/K/U/W/Y) are the browser's and the system's.
   - Not compared yet: the other keys of lists and dialogs (next steps' Tab for a fresh session, the session list's Ctrl+R/D/S/N/P/X). `scripts/compare.py CASE` shows one scripted case on both sides (add cases to its `CASES`). Playwright's cached headless shell (1234) denies notifications and fails the journey there: `FLIGHTDECK_CHROMIUM` at the full `chromium-1234/chrome-linux64/chrome` passes.
2. **The shell built** to the agreed design (Stages 3), once signed off (Open questions).
3. **An `https://` peer behind Tailscale Serve,** and a phone reaching it: waits for the user to install Tailscale (it needs `sudo`).
4. **A real provider's sign-in from the page** (ChatGPT's or Copilot's device code): the user enters the code; ask at a steer.
5. Scramjet's commands still refused from the page, each waiting for a need: `/settings`, `/scoped-models`, `/hotkeys`, `/keybindings`, `/release-notes`, `/import`.

## Needs Scramjet

What `scramjet acp` lacks, for the author to take to Scramjet; Flightdeck builds around each meanwhile.

- Driving a session a terminal holds, and a watched reply's text and a call's output before they are saved: both need a way into the terminal's process (Scramjet's `docs/RPC.md`, section 12).
- The footer's Git branch, `auto` after the context while compaction runs by itself, and `+?` after a cost some of which is not priced: `scramjet acp` sends none of them (`usage_update` has the tokens, cost, context and rate; `acp.rs`, `fn usage_update`), so the page's footer leaves them out.
- A call being written (the full screen's `Preparing NAME` status): `scramjet acp` sends nothing for `StreamProgress::Call` (`acp.rs`, `fn progress`), so the page's status line cannot say it.
- The user's `markdown.toolDisplay`: `scramjet acp` does not send it, so the page renders every Markdown file read as a document (the default) even where the user chose `source`.
- The user's `hideThinkingBlock` (the full screen's Ctrl+T): `scramjet acp` does not send it, so the page shows thinking until `Hide the model's thinking` is checked in that browser.
- The context files (`AGENTS.md`, `CLAUDE.md`) a session loaded, and the `banner` setting: the full screen's banner lists the files under `[Context]`, but `scramjet acp` sends neither, so the page's banner leaves them out.
- A compaction's kept items and, for an automatic one, its reason: the full screen's heading says `The context was about 5.5k tokens; kept the last 1 items` and the reason under it, but `compaction_update` has only `tokensBefore` (`acp.rs`, `fn compacted`; the reason goes only into the agent message for clients without `session.compaction`), so the page says the size alone. Replayed, not even that: the page says `The earlier conversation is summarized`, as the full screen does.
- A label's time in `tree` (the full screen's Shift+T): `tree` sends a label's text only, so the page's tree cannot show when it was given.
- Restoring queued messages to the box (the full screen's Alt+Up): `scramjet acp` has no call that takes queued prompts back, so the page cannot offer it.
- A notice's severity as the full screen shows it: the core's notices (an MCP server not available) are in the warning color there, its next-step records muted, but `scramjet acp` sends both as `info` (`acp.rs`, `fn notice` and `fn next_step`), so the page shows both dim.

## Open questions

- **The shell's design** (Stages 1), proposed in `docs/DESIGN.md` ("The shell, proposed") with a prototype `docs/shell/shoot.py` photographs: the author's sign-off, or changes, before it is built (Stages 3). The session view (Stages 2) does not wait for it.
- The `Choice:` trailers in Flightdeck's history not yet reviewed by the author: the first 77 in cf46f41..56f7571, the rest since (`git log --format='%h %s%n%(trailers:key=Choice)'`). The shell's design may supersede many of them.

## Retired

Flightdeck's tasks were item 61 of `~/repos/scramjet-rs/docs/TASKS.md` until 2026-11-19 (read it there at 93b418c). A note there pointing here is approved (2026-11-19) but not yet made: that file had another session's uncommitted work.
