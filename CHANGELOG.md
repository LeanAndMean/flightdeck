# Changelog

Newest first. Versions follow SemVer (`CLAUDE.md`).

## Unreleased

## 0.152.1 — Quick Shift+Tab presses that land in order

### Fixed

- Several quick Shift+Tab presses set the thinking level they show: the page sends one level at a time, the newest after each answer, where each press's own request could reach the agent out of order and leave an earlier level set.

## 0.152.0 — The composer and boxed bottoms after Codex's and Gemini CLI's

### Changed

- The `composer` bottom follows Codex's composer: no edge down the message box's left, a bold `›` in the thinking level's color (the command color for `!`) at the band's edge, the text and a prompt in the box's place two columns in (Scramjet 2.473.0).
- The `boxed` bottom follows Gemini CLI's: the message box on the prompt's band with half a row of it above and below, after a `>` one column in, and the footer as labelled columns spread across the row (`workspace`, `session`, `/sandbox`, `/autopilot`, then `/model`, `context`, `output`, `cost`), on two rows where one is too narrow and the values alone, as before, where two are (Scramjet 2.476.0).

## 0.151.0 — Approvals in the call's block, models from A to Z

### Changed

- A call waiting for approval says `Waiting for approval` in its block, then `Allowed` or `Allowed all until exit` once answered, in every page open on it (Scramjet 2.478.0); a denied call's result says so as before.
- `/model`'s list puts each provider's models by id from A to Z, ignoring case (Scramjet 2.470.0).
- `/effort` and Shift+Tab say a model that reasons with no levels thinks at its own effort (Scramjet 2.468.0).

## 0.150.0 — Subagent cards and errors that say where they came from

### Changed

- A subagent call follows Scramjet 2.481.0–2.486.0's cards: its heading names the agent with its model and effort, or `parallel` or `chain` and how far they got, with the call's time; each of several children is under an inset rule with its model, effort and time (`waiting`, `not run`), then its task, its latest calls with how each went, its reply's first rows and its usage in words. A running child's time, and its running call's, count from when the page sees them start.
- A provider's error body shows its message and type in place of its JSON (Scramjet 2.482.0), on the error line, a retry's notice and a failed subagent's card; Ctrl+O shows it as it came.

## 0.149.1 — The banner's trail exactly its cells in WebKit

### Fixed

- In WebKit the `header` banner's trail ended a third of a column past where it should, its `▶` drawn wider than a cell; it now takes a column per glyph.

## 0.149.0 — The header banner's trail under its name

### Changed

- The `header` banner's trail moved under the name and version, as wide as they are with `▶` just past them, fading in from the background itself, as Scramjet 2.463.0 draws it.

### Added

- The release workflow installs the newest published release with `install.sh` on Linux x86_64 and aarch64 and macOS aarch64 and x86_64, and has it update itself to the new build with `flightdeck update` (`scripts/upgrade.py`); the x86_64 macOS archive is smoke-tested on an Intel Mac too.

## 0.148.0 — `/tree N`

### Added

- `/tree N` goes to the Nth entry of the tree as it opens, without a summary, as the full screen's; `/tree 0` or a number past its end says so in Scramjet's words.

### Fixed

- Going back in `/tree` to where the conversation already ends says `Already at this point`, as the full screen does, rather than words of the page's own.

## 0.147.0 — Keys that queue

### Changed

- Ctrl+S queues a follow-up during a turn and sends between turns, beside Alt+Enter, as Scramjet 2.460.0's; during a turn Tab does too when it completes no path. An empty box's Tab still leaves it.
- In `/tree`, Tab and Shift+Tab go to the next and previous filter, beside Ctrl+O and Ctrl+Shift+O, and its keys say `Tab filters`.
- `/hotkeys` lists Tab and the follow-up's keys under Other, in the full screen's order and words.

## 0.146.0 — The header banner's trail

### Changed

- The `header` banner's name row starts with Scramjet 2.461.0's contrail: 16 `━` from near the background through the headings' color to the accent, then `▶`, as the full screen draws it. A copy of the banner leaves it out, and a row too narrow for it shows the name alone.

## 0.145.0 — A page easy to fork

### Changed

- For whoever forks it: the page's script is in a dozen files by what each part does, still served as written with no build step, and the README says how Flightdeck is built ("How it's built").

## 0.144.3 — Firefox

### Fixed

- In Firefox, a machine's connection shows as up as soon as its stream opens; with no event yet to send it had shown as down for up to 15 seconds, as after a machine came back.
- In Firefox, a reload no longer brings back what was typed in the page's boxes before it (a project directory, a filter, the message box) or a choice left in its lists, which could start a session in the project typed last rather than the one remembered.
- In Firefox, the conversation stays at its end when the tree or a list takes the message box's place; it had stopped following the end there.
- In Firefox, `/tree` opens with its chosen entry in sight, and keeps it there as the window changes size.
- In Firefox, a session another page reopens says `Reopening…` while it loads, as in other browsers.

## 0.144.2 — Safari's engine

### Fixed

- In WebKit, Safari's engine and every iPhone browser's (tried in Playwright's WebKit, Safari 17.4's), a folded tool card was drawn as an empty block of its open height and could not be opened again; it is drawn folded, a row or two, and opens when pressed.
- The message box grows a row at a time with what is typed, to 30% of the window, in browsers whose CSS cannot size it by itself (no `field-sizing`, as that WebKit); there it had stayed two rows high.
- A hyphenated word at a row's end no longer sticks out past the edge in WebKit, which breaks it mid-word under the trick Chromium follows: there it is kept whole as a box of its own, and a word split across colors or emphasis breaks after its hyphen, as the browser breaks it.
- On a phone, the bar atop a session puts a space between the `›` after the machine's name and the session's, which was lost.

## 0.144.1 — A next step's record as the full screen's

### Fixed

- The record a next-step list leaves in the conversation (`Next step (from …):` or `Agent-suggested next step:`, its steps and the one chosen or `Cancelled`) is drawn as the full screen draws it, muted at the first column, a step's wrapped rows under its text; it was drawn as any of Scramjet's messages, dim and two columns in.

## 0.144.0 — Autopilot's countdown as the full screen's

### Changed

- Autopilot's countdown before a command's recommended next step runs is said as the full screen says it, `auto-selects in 3s` at the end of the list's keys (alone on a touch screen), and any key or click in the list stops it, as there; until now only Hold, a changed model, level or session did, so moving through the list with the arrow keys let the recommended step run meanwhile. Hold stays beside Dismiss while it counts.

## 0.143.0 — `/usage`'s details

### Added

- `/usage`'s details, as the full screen's: `d` (or `Details`) shows them on every provider's tab until pressed again, and `/usage details` opens on them. They hold what `scramjet acp` sends: today's and the last 30 days' requests, input, output, cached share and cost, then the last 30 days by provider and by model; the full screen's other periods, charts, speeds and sessions are not sent, so not shown.

## 0.142.0 — Renaming a saved session

### Added

- A machine's saved sessions can be renamed, as Ctrl+R in the full screen's `/resume` renames one: `Rename` beside `Delete` puts the session's name in a box (empty when it has none given), Enter saving it and Escape leaving it. The session is opened on its machine for the rename alone and closed again, unseen by any page.

## 0.141.0 — `/exit`

### Added

- `/exit` (and `/quit`) typed in a session closes it, as quitting Scramjet's full screen ends its session: a turn running is stopped, the session leaves the rail and stays saved to reopen. It is listed in the `/` list, where it was refused as running only on Scramjet's own screen.

## 0.140.0 — What's new after an update

### Added

- What's new, as the full screen's after an update: the first session a browser starts after Flightdeck's version changed opens with the versions newer than the one it last showed there, as `/release-notes` shows them (`d` their titles alone). A browser's very first start only records the version.

## 0.139.0 — `/release-notes`

### Added

- `/release-notes` (and `/changelog`) shows Flightdeck's changelog as the full screen shows Scramjet's: `Changelog` in the conversation's place, every released version whole as a reply is drawn, `d` (or Titles and Details) switching to their titles alone and back. `scramjet acp` leaves Scramjet's own release notes to its screen.

### Fixed

- A report's keys (`/usage`, `/system-prompt`) say `Up/Down/PgUp/PgDn scroll`, as the full screen's, where they said `↑↓ PgUp/PgDn scroll`.

## 0.138.0 — `/sandbox` in Windows' words

### Changed

- `/sandbox`'s screen on a Windows machine says what the full screen says there, which has no sandbox for the main agent: `Can change` is `anything (Windows has no sandbox)`, a reach kept to the project `(read, grep and find only)` with why, `Network` `on (nothing confines it on Windows)`, Enter on it saying `Nothing confines commands on Windows: they reach the network` rather than turning it off, and subagents' `Can change` `nothing (on Windows they only read)`. The panel's sandbox shows the network and the reach so too. Each machine's `/api/state` now says its system (`system`).

## 0.137.0 — `/mcp`'s MCP Servers

### Changed

- `/mcp` prints the full screen's `MCP Servers` block in the conversation, where it opened the session's panel: each server's name and state, then its `Command:` or `URL:`, `About:`, `Tools:` and `Offered:`, or its `Error:`, the disabled ones last. `/mcp reconnect`, `enable` and `disable` say what they did there in the full screen's words (`Reconnected to notes (1 tool)`, `Disabled MCP server notes`, `… is already enabled`, `Error: no MCP server named …`), and a wrong `/mcp` its usage. `mcp` withholds a server's arguments, as they may hold a key, so `Command:` names the program alone. The panel keeps its servers and buttons, opened from the footer or `Session ▸`.
## 0.136.0 — `/usage`'s report

### Changed

- `/usage` (and `/cost`, `/stats`) shows the full screen's report in the conversation's place, where it opened the session's panel: `Usage · All` and a tab for each provider, opening on the session's provider, each with its quotas, what was spent today, this week and in the last 30 days (in dollars, or tokens where nothing is priced), and the models most of it went to. Tab and the arrows, or a press on a tab, move between them; Escape, Enter or Close go back to the conversation. `scramjet acp`'s `usage` sends no costliest session, no 30 days before and no details, so the report has none; a provider's own today and week are shown only when it alone answered in the last 30 days. The panel keeps its sections, opened from the footer or `Session ▸`.
## 0.135.0 — `/sandbox`'s screen

### Changed

- `/sandbox` alone draws the full screen's sandbox screen in the message box's place: Can change, Can read, Network, the writable, hidden and readable paths, Subagents, the selected row's note under them. Enter changes a row, at once or through its choices or a path typed, and the screen comes back at that row; Subagents opens their screen, Escape going back; Ctrl+S saves it for every project and Ctrl+R resets the project once confirmed. Each change says what it did in the conversation. `/sandbox MODE`, `/sandbox network on|off`, `/sandbox add|remove DIR` and `/add-dir DIR` make the change and say so, as the full screen's, where they opened the session's panel; the panel keeps its form and follows the changes.
## 0.134.1 — a picker's blank row above its note

### Fixed

- `/login`'s and `/logout`'s pickers keep the full screen's blank row under the list when the selected row says nothing more (a provider not signed in, every `/logout` row), where the page drew none.

## 0.134.0 — what a fork or a move in the tree did

### Changed

- After a fork (`/fork` or `/tree`'s) and a move in `/tree`, the conversation is shown again as the full screen shows it: under no banner, then `✓ Forked to new session · MODEL` with where the new session is saved, or `✓ Navigated to selected point`. The page had dropped what Scramjet said of it when it showed the conversation again, and drawn the banner above it.

## 0.133.0 — `/fork`'s picker

### Changed

- `/fork` opens the full screen's `Fork from message` picker in the message box's place, where it opened `/tree`: every prompt of the session, on every branch, in the order sent, the last selected; Enter forks before the one selected, its text in the box to edit. `/fork N` forks before the Nth at once, where the page refused it, and says so in the full screen's words when there is none.

## 0.132.0 — `/hotkeys`' picker

### Changed

- `/hotkeys` (and `/help`) opens the full screen's `Keyboard shortcuts` picker in the message box's place, where it printed a list into the conversation: the page's keys under their headings, searched as you type, in a column as wide as the widest, the selected one's note under the list. Enter changes no key, as the page's keys are its own; Escape closes it.

## 0.131.0 — `/login`'s and `/logout`'s pickers

### Changed

- `/login` in a session opens the full screen's picker in the message box's place: the sign-ins under Subscriptions, the providers that take an API key under API keys (by Scramjet's names for them, Anthropic, Google Gemini and the others) and Local models, each marked `✓ logged in` or with where its key comes from, the selected one's note under the list; a key is typed in its own field there, hidden, and GitHub Copilot asks for an Enterprise server first (empty for github.com), as in the terminal. Local models say they are set up on Scramjet's own screen.
- `/logout` in a session opens the full screen's `Log out of` picker of the sign-ins made, or says there are none, where it listed them as buttons with a `Sign out of all`.
- Signing in, out and saving a key say so in the full screen's words: `✓ Logged in to NAME`, `Login cancelled`, `✓ Logged out of NAME`, `✓ Saved the API key for NAME`.

## 0.130.1 — `/system-prompt` follows a resize

### Fixed

- `/system-prompt`'s report lays its parts' wrapped rows out again when the page's width changes (a phone turned, a window narrowed), where they kept the indentation measured when it opened.

## 0.130.0 — `/model`'s and `/effort`'s pickers

### Changed

- `/model` alone, and Ctrl+L, open the full screen's model picker in the message box's place: the models under their provider's heading, the current one marked `✓`, the selected one's name under the list, a query typed to search them, Enter choosing and Escape or Cancel leaving it; `/model NAME` sets the model whose `provider/id` or id it is, and otherwise opens the picker searching for it, where it named the model by its name or a part of it, or said none or several matched.
- `/effort` alone opens the full screen's thinking-level picker, the current level marked, where it said the level and focused the footer's list.

## 0.129.1 — The message box's mark as the full screen's

### Fixed

- The message box's `>` is in the text's color, not bold, as the full screen draws it under `bar`, `pi` and `boxed`; under `composer` its `›` stays in the accent color, no longer bold.

## 0.129.0 — `/rename` alone says the session's name

### Changed

- `/rename` alone in a session given a name says `Session name: NAME`, as the full screen does, and `/status` shows `Name:` for a name given even when it is the first prompt's words. Each machine's server keeps whether a session's title is a name given (Scramjet 2.451.0's `named`), from the saved list or a terminal's when it is opened and from a rename or `/branch` since; with an older Scramjet the page does as before.

## 0.128.2 — The built-ins' messages in the full screen's words

### Fixed

- `/rename`, `/model`, `/reload`, `/copy`, `/export` and `/autopilot` say what they did in the full screen's words (`Session name set: NAME`, `✓ Model set to MODEL`, `Session exported to: PATH`), dim where it draws them muted and in the text's color where it does not, as `/effort`'s and errors such as `Usage: /rename <name>` now are. `/rename` alone says its usage rather than failing.

## 0.128.1 — A prompt taken back leaves the rail's line as before it

### Fixed

- A prompt Scramjet takes back (stopped before its reply ends) no longer leaves the rail saying the stopped reply's first words: the session's line is again its last reply's before that prompt.

## 0.128.0 — A publication's result shows what it publishes

### Changed

- A publication's call (an issue, a pull request or a comment), once it has ended, shows as the full screen's: how it went, then `… (the comment, N lines, show all)`, and once shown (or Ctrl+O) each field it would publish above it, under its heading and fenced, built from the call's own input as Scramjet builds it. Its result is never cut at six lines.

## 0.127.0 — Release and install hardening

### Changed

- `install.sh` and `install.ps1` stop before installing anything when the downloaded program says a version other than the release's, as `flightdeck update` does; `install.sh` downloads over HTTPS with TLS 1.2 or newer only, redirects included. The release workflow's actions are pinned to their commits (as Scramjet 2.454.0's).

## 0.126.0 — `/system-prompt`

### Added

- `/system-prompt` shows what the session's last request sent (or, before one, what the next sends) as the full screen does, from Scramjet 2.453.0's `system_prompt`: each part of the instructions under a heading naming it with its tokens, then each tool's definition, in the conversation's place until Escape or Close, its title and keys in the message box's place. Older Scramjets are named as too old for it.

## 0.125.0 — Copying as shown when the settings say so

### Changed

- A selection in a reply copies as shown, the browser's own copy, when the machine's settings have `copyMarkdown: false` (Scramjet 2.450.0's display settings); as its markdown otherwise, as before.

## 0.124.0 — Saved sessions shown named only

### Added

- The machine place's saved list has `Show all · named` while any session read is named: `named` lists only the sessions given a name, their chains and forks linked among them alone, as `/resume`'s Ctrl+N; `No named sessions.` when none is.

## 0.123.0 — A chain's earlier sessions with their summaries

### Changed

- A reopened chain's earlier sessions, above its conversation, each show their latest completed report's summary under their heading, its first 10 lines until Ctrl+O or `show all`, as the full screen's `session` blocks; with a Scramjet older than 2.450.0 they are as before.

## 0.122.0 — Saved sessions as `/resume` lists them

### Changed

- A machine's saved sessions list each one's items (`· 25 items`), a chain's step by its latest completed report's summary unless it is named, a named session in the warning color, and, sorted `threaded`, each fork under the session it came from; `relevance` joins the sorts, which show while a fork is listed or a query typed. As the full screen's `/resume`; with a Scramjet older than 2.450.0 the list is as before.

## 0.121.0 — Sign-ins made are marked

### Changed

- A machine's place offers each provider's Sign in or its Sign out, whichever changes it, and marks the ones made `✓ signed in`; `/login` marks them as the full screen's does, and `/logout` lists only those made. It needs Scramjet 2.450.0 or later; with an older one each is offered both ways as before. A sign-in or sign-out made in a terminal meanwhile shows once that machine's Flightdeck restarts its agent.

## 0.120.0 — A prompt stopped before any reply goes back in the box

### Changed

- A prompt stopped with Escape before the model replies leaves the conversation and goes back in the message box, before anything typed there meanwhile, as the full screen does; the turn stays in `/tree` as a branch left. It needs Scramjet 2.452.0 or later; with an older one the prompt stays in the conversation as before.

## 0.119.0 — A grant's choices with their notes

### Added

- When the agent asks to write outside its sandbox, each choice shows the note the full screen draws under it (`/sandbox remove DIR takes it back`, `they stay read-only`), as a list moved with Up and Down. It needs Scramjet 2.450.0 or later; with an older one the choices are buttons as before.

## 0.118.0 — A cost partly unknown says so

### Added

- When some of a session's cost is not known (a model without prices), the footer shows `+?` after it, `/status` says `+ unknown` (or `unknown` when none of it is known), the session's panel `cost unknown`, and a machine's usage `$?`, as the full screen does. It needs Scramjet 2.450.0 or later; with an older one the cost shows as before.

## 0.117.0 — How a saved session ended, in the rail and at `#/`

### Added

- A saved session's row in the rail and on a desktop's `#/` says how it ended, its last reply's first line, as a finished open one's does; a terminal's or another client's session says it before it is followed. It needs Scramjet 2.451.0 or later; with an older one the rows show as before.

## 0.116.9 — An edit's diff as the full screen's

### Fixed

- An edit's diff in its card shows its first 40 rows, then `… (N more lines, M total, show all)`, as the full screen's before Ctrl+O; it was shown whole. A changed line wraps under its text and an unchanged one is cut at the edge, and a line changed alone has its changed words marked in inverse, as there.

## 0.116.8 — The bar's figures end at the row's edge on a phone

### Fixed

- Under `bar`, a row of figures that does not fit beside the model ends at the screen's right edge, as the full screen's: an unseen ` · ` no longer holds three columns after it. Every footer row is one line high; the usage button stood taller than the rest.

## 0.116.7 — A new session's context stays 0 while its first turn runs

### Fixed

- A new session's footer keeps `0/200k (0.0%)` while its first turn or `!` command runs, and says `?` once it ends without a reply reporting the context, as the full screen's. Before, it said `?` from the moment the prompt was sent.

## 0.116.6 — The `/` list two columns in under `composer`

### Fixed

- Under the `composer` bottom, the message box's `›` and the `/` list under it start two columns in, as the full screen's. Before, the `›` was a column in and the list at the band's edge.

## 0.116.5 — A provider's retry notice as the full screen's

### Fixed

- A provider's busy answer being retried shows as the full screen's notice: the error, then `Retrying (N/M) in Ns (Esc to cancel)` on a row of its own, the seconds rounded as the full screen rounds them. Before, it was `scramjet acp`'s one line, `Retrying (N/M) in N s: …`, the seconds rounded up.

## 0.116.4 — A prompt in the message box's place framed as the bottom frames the box

### Fixed

- An approval, a question, a next-step list or `/tree` in the message box's place is framed as the full screen's `bottom` setting frames its dialogs: under `pi` and `bar` between two rules, the second over the footer; under `boxed` in the rounded box; under `composer` on the prompt's band with its `▎` edge. Before, each had a rule above it alone.

## 0.116.3 — `/tree`'s keys beside its title

### Fixed

- `/tree`'s keys show beside `Session Tree` and go on under it two columns in, broken between keys, on three rows at most, each cut at its edge with `…`, as Scramjet's header lays them out; the title is in the text's color with no rule after it, and what the tree says meanwhile (reading it, a failure) takes the keys' place, as there.

## 0.116.2 — The message box one row until its text needs more

### Fixed

- The message box starts at one row and grows with its text to 30% of the window, as Scramjet's editor does at its default `editorMaxHeightPercent`, where it kept two rows and grew to 40%.

## 0.116.1 — A call heading's later lines wrap as the full screen's

### Fixed

- A call heading's lines after its first (a subagent chain's numbered steps) wrap under their text, as Scramjet's `Wrap` does, where their later rows went back to the number.

## 0.116.0 — A followed terminal's session says how its last turn came out

### Changed

- A terminal's or another ACP client's session followed from the page shows in the rail, after its `terminal` tag, its last reply's first line once its turn is done, as the page's own sessions do; one not followed shows its tag alone, as before.

## 0.115.3 — A compaction's summary cut at its first 10 rows as drawn

### Fixed

- A compaction's or branch summary shows its first 10 rows as drawn, and counts its rows so, as the full screen's: it showed its first 10 source lines, so a summary with wrapped lines or headings showed more than the full screen does and counted fewer in all.

## 0.115.2 — `/status` and `/hotkeys` in the text's color

### Fixed

- `/status`'s values and headings and `/hotkeys`' descriptions are drawn in the text's color, as the full screen prints them, its labels alone muted: the whole block was dimmed as a notice.

## 0.115.1 — A blank row after a code block or table

### Fixed

- A reply's code block and table have one whole blank row before and after them, as the full screen leaves: the text after one started three quarters of a row below it.

## 0.115.0 — The opening banner the user's `banner` setting picks

### Added

- A session opens with the banner the user's `banner` setting picks, as the full screen does, and redraws it when the setting changes: `plain`'s two lines (the model and project, then the session's file), `header`'s as before, `card`'s box of the model, project, context files and what was loaded, and `logo`'s logo with the version, model and project beside it (under it below 90 columns, the name alone below 57). The keys stay the page's own; the card counts no agents, which `scramjet acp` does not tell.

## 0.114.3 — A quoted output line's border repeated on its later rows

### Fixed

- A call's output line that starts with quote borders (`│ `) repeats them down its wrapped rows, its text going on under the text after them, as the full screen's.

## 0.114.2 — A word split by a code block's colors kept whole at a row's end

### Fixed

- A hyphenated word that a code block's or a file's colors split (`n-len(xs)`, `x-$HOME`) no longer breaks after its hyphen at a row's end: it moves to the next row whole, as the full screen's.

## 0.114.1 — A word split by Markdown kept whole at a row's end

### Fixed

- A hyphenated word split across a reply's bold, italic, code or link (`**self**-**hosted**`, ``re-`run` ``) no longer breaks after its hyphen at a row's end: it moves to the next row whole, as the full screen's, as one in plain text has since 0.110.8.

## 0.114.0 — Tab completes a path, as the full screen's

### Added

- Tab in the message box completes the word before the cursor as a path, as the full screen's: the entries of the directory it names (in the session's folder, `~/` for home, or absolute) starting with the rest ignoring case, directories first; a single one put in at once, several listed under the box, the list following the word as it is typed. A path with a space is quoted, and one is completed inside a quote left open. The session's machine lists the directory (`POST /api/paths`). Tab in an empty box still leaves it, as the browser's.

## 0.113.0 — A built-in's argument completed, as the full screen's

### Added

- The `/` list completes a built-in's argument as the full screen's: after `/model `, the session's models matched fuzzily by id and provider, each shown by its id with its provider, the chosen one's `provider/id` put in; after `/autopilot `, `on`, `off` and `status`; after `/mcp `, its actions, and after `/mcp reconnect `, `enable ` or `disable `, `all` and the session's MCP servers. Enter puts the chosen one in, and sends one already typed in full. A pick or Escape closes the list until the box changes or Tab opens it again.

## 0.112.0 — The `/` list as the full screen's

### Changed

- The `/` list matches names fuzzily and ranks them as the full screen's (`/mdl` finds `/model`, `/m` lists `/mcp` first), its built-in commands in the full screen's order and words, another name typed in full (`/help`, `/new`) listing its command first. It is drawn as the full screen's, under the prompt inside its rules: a row per entry, `→ ` before the chosen one, names in a column, each description on its name's row while there is room, at most five rows around the choice and `(N/M)` under them. Enter on a command sends it at once, as there; Tab puts it in. It completes the name before the cursor, keeping what follows. An `@` list starts on the entry matching what is typed.

## 0.111.8 — A `!` command's long lines cut at the edge, as the full screen's

### Fixed

- A `!` command's output lines too wide for its block are cut at the edge with `…`, as the full screen's until Ctrl+O, where they wrapped; Ctrl+O, or a click on a cut line, shows them whole, wrapped under their indentation, and a tab takes four columns.

## 0.111.7 — A call's output wraps under its indentation, as the full screen's

### Fixed

- A call's output lines too wide for the card go on under their indentation, a list item's text or a task's box, as the full screen's, and a tab takes four columns: their later rows started at the edge.

## 0.111.6 — A command's preview keeps its last rows, as the full screen's

### Fixed

- A command's preview keeps the whole lines that fit in its last five rows as they wrap, or the last rows of one too long for them, as the full screen's: it kept the last five lines however long, so a few long lines filled a phone's screen; its note says `… (N earlier lines, show all)` in parentheses, as there.

## 0.111.5 — A failed turn as the full screen shows it

### Fixed

- A turn that fails says `Error:` before what went wrong, as the full screen's line, and a reopened session shows its failed turn so too, where it showed Scramjet's `The turn failed:` as a reply.
- The footer's context is `?` from a new session's first prompt or `!` command until a reply reports it, as the full screen's: it stayed at `0/200k (0.0%)`, through a first turn that failed too; a reopened session whose context is not known says `?`, where it showed none.

## 0.111.4 — A list's highlighted row is the one the keys are on

### Fixed

- A question's options and the next-step list highlight the row the keys are on, its description too, in the accent color and not bold, as the full screen's `→` row: the page highlighted the recommended row in bold whatever row the keys had reached, and left its description dim.

## 0.111.3 — A call's preview shown whole, its note too

### Fixed

- A call's output is as tall as its lines, as the full screen's card: a preview whose long lines wrapped (a search's matches) passed the height the page let a card's output take (24em, about 18 rows), so its last rows and its `… (N more lines, show all)` scrolled out of sight inside the card; a whole output scrolled there too.

## 0.111.2 — A table's columns no narrower than their words

### Fixed

- A table wider than the screen narrows its columns as the full screen's `column_widths`: none narrower than its longest word (at most 30 columns) while those fit, all of them alike when they do not, where the page could break a short word (a `Lines` header) while another column had room to spare.

## 0.111.1 — A wrapped call title's rule from its first row's end

### Fixed

- A call's heading whose title wraps (a command with a long unbroken word, an MCP call's arguments) draws its rule from where the title's first row ends, as the full screen's `─ ✓ bash echo ───`, where the page left that row's room blank and drew a single `─` at its right edge.

## 0.111.0 — Queued messages under the status line, as the full screen's

### Changed

- A message sent during a turn waits as the full screen's row under the status line, `Steering: …` (Enter) or `Follow-up: …` (Alt+Enter), on one row cut at its end, steering first, where it was a dashed prompt below the conversation; it goes into the conversation where the agent takes it, as before. The full screen's `Alt+Up to edit all queued messages` is left out, as nothing takes queued messages back over ACP.

## 0.110.11 — An image's description and a backslash's line break as the full screen's

### Fixed

- A backslash ending a line of a reply breaks the line there and is not shown, when the paragraph goes on in the next line (CommonMark's hard line break); before a blank line, a new block or a reply's end it still shows.
- An image in a reply shows its description alone, as the full screen's, where it was a link named `image: ` with its address beside it. It is still never loaded.

## 0.110.10 — A list item's blocks as the full screen spaces them

### Fixed

- In a reply's list, a code block or quote straight under an item's text, and the next item after a code block, no longer have a blank line between them; items are spaced apart only by two or more blank lines, a blank line within an item still showing: as the full screen draws them.

## 0.110.9 — The text after a long path goes on beside it

### Fixed

- A hyphenated word longer than a row, as a long path in an error, no longer leaves the text after it to start a row of its own: it is cut at the row's edge and the text goes on after its end, as the full screen shows it.

## 0.110.8 — A hyphenated word kept whole at a row's end

### Fixed

- The conversation breaks a long line only at spaces, as the full screen does: a word with a hyphen inside (`command-set-explorer`, `--no-session`, a path) moves whole to the next row rather than breaking after a hyphen, and is cut at the row's edge only when longer than a row. The text, its copy and the page's search are unchanged.

## 0.110.7 — A failed command's output as the full screen shows it

### Fixed

- A command's output shows without blank lines at its start and end, and a failed one's `Command exited with code N` on the line after its output rather than after a blank one, as the full screen's.
- The rail's last line of a finished session shows a reply's first line as text: a table's first row its cells rather than its pipes, a heading, list item or quote without its mark, and a code block's first line rather than its fence.

## 0.110.6 — A reply's lists with no blank line the text did not write

### Fixed

- A list straight after a paragraph, and whatever follows a list with no blank line between, show without a blank line before them, as the full screen draws them.
- An ordered list's items from 10 on start their text a column further in, after their number, as the full screen's.

## 0.110.5 — A reply's lists, tasks, headings and rules as the full screen draws them

### Fixed

- A task item (`- [x] done`) shows its box in its bullet and its text on the same line, where the text fell to the line below the box.
- A list followed by a blank line and a list of another kind (`-` then `1.`) stays tight, where its items were spaced apart.
- A nested list's bullet is `-` four columns past its parent's, with no blank lines around it; a `###` heading and deeper shows its marks; a blank line follows every heading and quote; a rule is at most 80 columns, in a row of its own: all as Scramjet's full screen draws them.

## 0.110.4 — A wide code line wrapped under its indentation

### Fixed

- A code block's line too wide for the conversation (an MCP call's arguments as JSON, a long command in a reply) wraps between words, its later rows under the line's own indentation, as Scramjet's full screen draws it, rather than scrolling sideways.

## 0.110.3 — A long call title beside its tool's name

### Fixed

- A call's title too long for one row (an MCP call's arguments, a long command) starts beside the tool's name again and wraps under itself, its rule after the first row, as Scramjet's full screen draws it; since 0.110.1 it went to rows of its own under the name.
- An approval Scramjet asks with a question of its own (`Allow writing there?`, `Run project-local agents?`, an MCP call's `Call lookup on MCP server notes`) is headed by it, as the full screen's prompt is, rather than `Allow:` and the call's title again under the call's card.

## 0.110.2 — The conversation's end kept in view under a tall prompt

### Fixed

- The conversation keeps its end in view when `/tree`, a question or another prompt taller than the message box takes the box's place: it stopped short of the last reply, which `/tree` then hid.
- A question's and the next-step list's key line ends `Esc cancel`, as Scramjet's lists do, rather than naming the button Escape presses.

## 0.110.1 — A call's heading rule after its title's first line

### Fixed

- A call whose title has several lines (a subagent's tasks) draws its heading's rule right after the first line, as Scramjet's full screen does, rather than after the widest line, which left a gap.

## 0.110.0 — A subagent call's children as the full screen draws them

### Changed

- A subagent call's children are drawn as Scramjet's full screen draws them, in place of a closed row each: a parallel call's or a chain's state (`✓ parallel 2/2 tasks`, `⏳ parallel 1/2 done, 1 running`), then each child's heading (`─── reviewer ✓ model [Effort:medium]`), its latest calls (`→ ls .`) and texts' first lines, its turns and tokens (`2 turns ↑10k ↓620`, as Scramjet counts them), and the call's `Total:`. Ctrl+O, or `show all` where items are left out, shows each child whole: its task, every call and text, and its result as Markdown.

## 0.109.2 — `Waiting for you` after a `!` command

### Fixed

- A `!` command typed while no turn runs is followed by `Waiting for you Ns` once it ends (or is stopped), as the full screen's status line does after any run; the line stayed empty until the next turn. Another page showing the session clears its wait when the command starts.

## 0.109.1 — What a call shows before it asks, in its card

### Fixed

- What Scramjet shows of a call before asking about it (an MCP call's arguments in full, the directories a write grant asks for, a publication's preview, project agents a subagent call would run) is drawn in the call's card, as the full screen does, and the approval under it says only what it asks. The page ran it onto the end of the reply before the call (`I need to write there.The agent asks to write in:`) and showed it again, as raw Markdown, in the approval.

## 0.109.0 — A question in its call's card

### Changed

- A question the agent asks (`get_scramjet_user_input`) shows its message in its call's card, as the full screen does, rather than as a reply after it and again above its options; once answered the card lists the options with `→` at the one chosen (or `Answer: …`, `Cancelled`, `Reply at the prompt`), where it showed the tool's raw result such as `{"selected":"b"}`.

### Fixed

- The rail's outcome of a session that asked a question is the reply after the answer, where it ran the question and that reply together (`Which file should I change?Ok.`).

## 0.108.1 — Claude Code's commands under `[Commands]`

### Fixed

- The session's opening banner lists Claude Code's own commands under `[Commands]` (as `/claude:stamp`), as the full screen does, where it named them a command set `claude`.

## 0.108.0 — A finished session's outcome in the rail

### Added

- The rail shows under a session that is not working or waiting how its last turn came out: its last reply's first line, dimmed. Each machine's server keeps it from the replies it relays, live or replayed when a session is reopened, and sends it in `/api/state` as `outcome`; a new prompt clears it until its reply comes.

## 0.107.0 — Every machine's saved sessions at `#/`

### Added

- A desktop's `#/` lists every machine's saved sessions under the start form, grouped by project (one kept on several machines under one name), each tagged with its machine, newest first; those open say so, a terminal's or another client's by its name. Its search is the machine place's (`/resume`'s fuzzy words, quoted phrases, `re:`) over the name, id, project and machine, and reads every page of each machine's list when first used, where the list alone shows each machine's newest 50. A row pressed reopens the session on its machine, or follows one a terminal holds.

## 0.106.1 — A banner path too wide cut with `…`

### Fixed

- A context file in the opening banner whose path is wider than the screen (on a phone, often) now ends in `…` at the screen's edge, as the full screen cuts the row, where it was cut off mid-letter with no mark.

## 0.106.0 — A chain's earlier sessions above its conversation

### Added

- A session that a fresh-session next step started, reopened or followed from its file, shows each session before it in the chain above its conversation, the first first, as the full screen does: a `session` block with its first prompt, when it began and how long it ran (`Run a command · 11/6 14:02, 33m 05s`), and `Open this session` to open it. The full screen's block also holds what that session's command reported when it completed, which `scramjet acp` does not send.

## 0.105.4 — The bar's left packed onto rows as the full screen's

### Fixed

- The bar's left at a phone's width: the session's name and autopilot each took a row of their own, a gap where a ` · ` had been before each. They are now packed onto rows together as the full screen's `bar` packs them (`Run a command · autopilot` under the place), and a ` · ` that would start a row takes no room.

## 0.105.3 — The rail names a Claude Code command's `!` line

### Fixed

- A Claude Code command's `!` line asked about before it runs: the rail and a phone's line of what waits elsewhere say `Allow:` and that command, where they named the session's last call, finished long before. Each machine's server remembers which calls finished, replayed ones too, and relays a request asked under one with only what it asks.

## 0.105.2 — A call with no summary named once

### Fixed

- A call with nothing to summarize (a question asked with `get_scramjet_user_input`, for one) shows its tool's name once in its heading, as the full screen does: the name came again after it, on a phone on a row of its own.

## 0.105.1 — The rail's times in one column

### Fixed

- In the rail, a session's time stands at the same right edge on every row: a row without `Close` (a terminal's session, one waiting for you) had it half a character further left.

## 0.105.0 — Shift+L labels a tree entry

### Added

- `/tree`'s Shift+L, as the full screen's: it moves to the selected entry's label, Enter saving it and Escape leaving it as it was, both back in the list with the tree still open. The tree's key line names it.

## 0.104.0 — A text next step sent when chosen

### Changed

- A next step of plain text is sent when chosen, as Scramjet 2.449.0's full screen sends it: Enter or a press runs it as a turn, where it was put in the message box; Tab on it, or its `Edit first`, puts it in the box to change before sending, as before. The list's line says `session: this one · Tab edit first` on such a step, as the full screen's. An older Scramjet only shows the step as `Next: TEXT`.

### Added

- `install.sh` (Linux, macOS) and `install.ps1` (Windows) at the repository's root, after Scramjet's: each installs the newest release, prereleases included, checked against its `SHA256SUMS` and run before it replaces anything, into `~/.local/bin` or `%LOCALAPPDATA%\Programs\flightdeck` (put first on the user Path); `FLIGHTDECK_INSTALL_DIR`, `FLIGHTDECK_VERSION` and `FLIGHTDECK_NO_MODIFY_PATH` change that. The README's Install leads with their one-liners.

## 0.103.3 — The first release

### Added

- Each release archive holds, beside the program, `flightdeck-licenses/` with Flightdeck's `LICENSE` and `THIRD_PARTY_NOTICES`, the licenses and notices of the 111 crates `Cargo.lock` locks, kept true to it by `scripts/third-party-notices.py` (copied from Scramjet's). `flightdeck update` takes only the program, as before; to unpack by hand, name it: `tar -xzf flightdeck-VERSION-ARCH-OS.tar.gz -C ~/.local/bin flightdeck`.

### Changed

- A version's changelog heading is its title, `## X.Y.Z — <title>`, which the release's title takes, where it was the date.
- The first release's notes open with the README's account of what Flightdeck is, now its own first paragraph, before the Status and the version's changes.

## 0.103.2 — 2026-11-30

### Fixed

- `flightdeck update` downloads a release's archive and `SHA256SUMS` only over HTTPS when its list came over HTTPS, as it already followed redirects, where a link to plain HTTP in the list was fetched as given.

## 0.103.1 — 2026-11-30

### Added

- The release workflow (`.github/workflows/release.yml`), after Scramjet's: on a pushed `vX.Y.Z` tag, or by hand as a rehearsal that publishes nothing, it checks, tests and builds Flightdeck for Linux x86_64 and aarch64 (glibc 2.31), Windows x86_64 and macOS aarch64 and x86_64, packs each as `flightdeck update` downloads it (`scripts/package.sh`), smoke-tests it against the newest Scramjet release (`scripts/smoke.py`, `scripts/fetch-scramjet.sh`), and publishes a prerelease with `SHA256SUMS` and notes from the README's Status and the changelog (`scripts/release-notes.sh`). `scripts/build-linux.sh` makes the glibc 2.31 build in Docker.

### Changed

- The README's `## Status` (the release notes' first part) says what is tried and with which Scramjet, and a new `## Install` says how to install from a release and what `flightdeck update` does.

### Fixed

- `flightdeck update` and `flightdeck token` take no options: `--help` after them prints the usage, and anything else is refused, where `flightdeck update --help` ran the update.

## 0.103.0 — 2026-11-30

### Added

- `flightdeck update` replaces the program with the newest release of `LeanAndMean/flightdeck` (prereleases included), read anonymously from GitHub over HTTPS: the archive `flightdeck-VERSION-ARCH-OS.tar.gz` is checked against the release's `SHA256SUMS`, and the new program must say the release's version, before it is renamed into place; nothing is replaced when a check fails. A running server keeps its version until restarted, and the command says so.
- A daily check of the release list (`version.json` in `$XDG_STATE_HOME/flightdeck`, else `~/.local/state/flightdeck`): `/api/state`'s `update` names a newer release, shown as `↑ VERSION` beside the machine in the rail and on its place with what to run. `FLIGHTDECK_RELEASES` names another list, as the tests and the journey do, so they never reach GitHub.

## 0.102.0 — 2026-11-29

### Added

- The rail groups each machine's sessions under their project: the directory's name (its whole path on hover), its Git branch and `PR #N`, and a `+` starting a session there. Under each project its newest saved sessions, dimmed, one where some are open and two where none are, reopened on their machine when pressed; projects only saved sessions are in follow those with open ones, up to five in all. Each machine's list ends `All N saved ›`, to its place. The saved sessions are the first page of each machine's `session/list`, read once a minute and when its open sessions change. `/api/state` gives each open session's and terminal's `branch`.

### Changed

- The rail's rows no longer have a path line under them; the project's line names it.

### Fixed

- A session another page opened kept no project on this one (the server's `opened` event carries it).

## 0.101.0 — 2026-11-29

### Changed

- The rail is the one list of machines and their open sessions, and the overview is gone: on a phone the rail is the page's home at `#/`, across the screen under the bar, which its back and `? N` lead to; from 900px `#/` beside the rail is a start form (machine, project, Start). A working session's row says what it does now in place of its path; an exited agent's sessions say `agent exited`, a reopening one `reopening`. Hide the model's thinking is at the rail's foot beside Notify me and Sign out. A machine's place no longer lists its open sessions (the rail does), and says why it is not reached on its line.

## 0.100.0 — 2026-11-29

### Changed

- A sign-in's page offers `New code`, which starts the same sign-in again (its server names each page's method), and ChatGPT's says first that OpenAI's page takes the code only with device code sign-in on in ChatGPT's Security settings, and after it that `/login` in Scramjet's terminal on that machine signs its Flightdeck in too (issue #4).

## 0.99.2 — 2026-11-29

### Fixed

- A turn that went on in a fresh session (a next step's `freshSession`) no longer leaves `Working (Esc to interrupt)` on the status line after its reply, with Escape doing nothing: the server told the pages of the turn's end under the session's old id, which the page had already moved to the new one (issue #3).

## 0.99.1 — 2026-11-29

### Fixed

- With two prompts in a session's message box at once (an approval arriving while `/tree` is open, or a sign-in opened from the transcript during an approval), Escape answers or closes the one with the focus, else the latest, rather than always the first: it no longer closes the tree instead of denying, or denies the agent's approval when meant to close the sign-in. Answering one gives the focus to the one left. Escape while an input method composes text no longer declines a question.

## 0.99.0 — 2026-11-29

### Changed

- A session's approvals, questions, next steps, `/tree` and `/login` take its message box's place, the footer kept below, as Scramjet's full screen draws them, rather than a dialog over the page: the rail and every other place stay usable while one waits, another session shows none of them, and coming back shows what still waits there (issue #1). Later is gone, as leaving the session defers a prompt; Escape does what the full screen's does: it denies an approval, declines a question and dismisses a next-step list. The draft stays in the box underneath and comes back once the prompt is answered. A request naming no session, such as a sign-in started from a machine's place, still shows over the page.

## 0.98.1 — 2026-11-29

### Fixed

- Each session keeps its own unsent text and images, as two terminals do: switching sessions no longer carries the message box's draft or attachments into the next one, an untouched session starts empty, and coming back restores its draft (issue #2). A send that fails, or a prompt the turn stopped before the agent took it, goes back to its own session's draft when another is shown.

## 0.98.0 — 2026-11-29

### Added

- The session view follows the user's `look` setting where it is `panels`, as Scramjet's full screen draws it: blocks as bands padded a row above and below, with no rules; no `✦` before a reply or `!` before a notice, text a column in; a call's name, two spaces and its title, its time and `✓` or `✗` at the right; a compaction's or command's `[label]` before its heading. Every other look is drawn as the default `tinted`, as before. It changes as the setting does.

## 0.97.1 — 2026-11-29

### Fixed

- A `!!` command's `$ command` line is dim, as its rules are, as Scramjet 2.340.4's, so it no longer looks like a `!` command's.
- A Claude Code command's `!` line asked about before it runs (Scramjet 2.396.0): its question now shows as a message of its own, where it was added to the reply before it, and its approval shows only that question, where it showed the session's last call, finished long before, as the one to allow.

## 0.97.0 — 2026-11-29

### Added

- Text selected in a reply copies as the markdown it was written in, as Scramjet 2.432.0's: the marks for bold, code and links within it, and those of a heading, list item, quote, code block or table selected whole (a table's pipes). Prompts and tool output copy as shown. Ctrl+Q quotes the same text. As the page draws no bullets or heading marks, an item or heading whose text is selected whole comes with its mark.

## 0.96.0 — 2026-11-29

### Changed

- Ctrl+Z and Ctrl+Y as Scramjet 2.444.0's: undo now takes back what the page put in the message box too (an earlier message recalled with Up or Down, a `/` or `@` choice, a fork's or `/tree`'s prompt, a question's pasted answer), a walk through earlier messages at once, and `/hotkeys` lists both keys.

## 0.95.0 — 2026-11-29

### Added

- Ctrl+Q as Scramjet's: text selected in the conversation is copied and quoted in the message box at its cursor, each line after `> `, then a blank line to reply on; a reply selected whole comes as its markdown, part of one as shown.

## 0.94.0 — 2026-11-29

### Added

- `/effort [LEVEL]` as Scramjet's: a thinking level by name (`off` for none), saved as the default; alone, the level and the model's levels said and the footer's level list focused.

### Changed

- `/theme` refused with where the page's colors come from (the browser's light or dark scheme); `/goal` and `/loop`, which `scramjet acp` does not run, said to run only on Scramjet's own screen.

## 0.93.0 — 2026-11-29

### Added

- The next-step list's `session: fresh` or `session: this one` line for the selected step, as the full screen's, beside its model and effort lines; the dialog opens on `Later` without first focusing the first step.

## 0.92.0 — 2026-11-29

### Changed

- `/tree` goes back as the full screen's since Scramjet 2.431.0: Enter (Go back here) without a summary, Shift+S (Summarize) with one, Shift+P (Summarize with prompt) with instructions for it, typed in a field under the buttons that Escape closes, asked only when the move leaves a branch; the dialog's `Summarize the branch left` checkbox is gone. Shift+S and Shift+P are keys there, not the search's text, as in the full screen.

## 0.91.0 — 2026-11-25

### Added

- The session's bottom follows the full screen's `bottom` setting, as the machine's settings file gives it: `pi` (where the session is on a row of its own, ` • ` between, then the token counts with the model at the right), `boxed` (the message box in a rounded box; where the session is with its modes at the right, then the figures with the model) and `composer` (the message box on the prompt's band with an edge in the thinking level's color; the figures first, then where, two columns in), besides `bar`. `pi` cannot say `, auto` after the context's share: Scramjet does not send whether compaction runs by itself.

## 0.90.0 — 2026-11-25

### Changed

- `/sandbox`'s panel has the full screen's rows (Scramjet 2.332.0 and later): Can change, Can read (everything, the project and your tools, or the project and the system), Network, Also writable, Hidden and Also readable, each marked `(set here)` where this project sets it, a default's path taken out here offered back, and Subagents, opening their own rows (what they change and read, their network, their writable directories, and hidden and readable lists of their own or the main agent's). Save for every project and Reset this project (on a second press) as the screen's Ctrl+S and Ctrl+R. A directory added in the panel is writable in this project, as the screen's Add…; `/add-dir` still grants it for the session. A session whose profile sets its sandbox shows the rows with none changeable.

## 0.89.0 — 2026-11-25

### Added

- A reopened session shows its `!` and `!!` commands where they went in, with their output and how they ended, and its shell calls' times at their heading's right as the session saved them (Scramjet 2.313.0 and later), where both were missing.

## 0.88.0 — 2026-11-25

### Added

- A next step's list says `effort: off` for a model that does not reason, or `effort: model default` for one reasoning with no levels, as the full screen's (Scramjet 2.313.0 and later); hidden while another model is chosen for the step, whose levels the page does not know.

### Fixed

- The status line's `Preparing NAME` while the model writes a call says `(Esc to interrupt)`, as the full screen's, not `(Esc to cancel)`.

## 0.87.0 — 2026-11-25

### Added

- The session's banner lists its context files under `[Context]`, as the full screen's: outermost first, each relative to the project when in it, else with `~` for the home directory; told again when `/reload` finds them changed (Scramjet 2.314.0 and later).
- The user's display settings on that machine: "Hide the model's thinking" follows `hideThinkingBlock` (the full screen's Ctrl+T), unless this browser chose otherwise while the setting was as it is now; a Markdown file read shows as its source when `markdown.toolDisplay` is `source`. Both follow the settings file as it changes.

### Changed

- A compaction made in the page's sight is headed as the full screen's: `The context was about N tokens; kept the last K items`, and for an automatic one its reason under it, dim. One replayed from a reopened session says `The earlier conversation is summarized`, as the full screen does, now that Scramjet 2.315.0 sends a replayed one's sizes too.
- `/sandbox` offers the network with no sandbox too, where Scramjet 2.326.0 keeps commands off it; the directory to make writable only where something confines writes (a sandbox, or a reach kept to the project).

## 0.86.0 — 2026-11-24

### Changed

- A `/tree` move that summarizes the branch left runs as the full screen's: the status line says `Summarizing branch Ns (Esc to cancel)` on every page showing the session, with no frame until the summary is made, and Escape (or Stop) cancels it, nothing moving. Cancelled, the conversation says `Branch summarization cancelled` and the tree opens again at the entry chosen; failed, `Error: …`. The session counts as working meanwhile on the rail and the overview.

## 0.85.8 — 2026-11-24

### Fixed

- A compaction running, `/compact` or automatic, is the status line's `Compacting context` (or `Auto-compacting`) alone, as in the full screen, which adds it to the conversation only once made: the page drew a `Compacting the conversation…` frame meanwhile. A branch summarized on a `/tree` move keeps its frame while it runs, the page having no status line then.

## 0.85.7 — 2026-11-24

### Fixed

- A branch's `PR #N` is looked up again after every turn that ends in its project, from the time the session records the turn's end: it was looked up only after a turn some page's state read had seen running, so a turn while no page was in sight, or shorter than the 5 s between reads, left a pull request it opened unshown. A turn ending within 10 s of the last lookup is now looked up once those 10 s pass, where it was skipped.

## 0.85.6 — 2026-11-24

### Fixed

- `/cost` and `/stats` open the session's usage as `/usage` does, and `/clone` copies the conversation as `/branch` does: Scramjet's full screen takes them as those commands' other names, where the page said they run only on Scramjet's own screen.

## 0.85.5 — 2026-11-24

### Fixed

- A compaction that fails or is cancelled is no longer drawn as a compaction frame, as in Scramjet's full screen: an automatic one that fails (since Scramjet 2.304.0, also within a turn, between its calls) says `Error: automatic compaction failed: …`, a `/compact` that fails says `Error: …` once where the page said it twice, one cancelled `(cancelled)`; and a `/compact` with nothing to compact says the full screen's `Nothing to compact: the conversation is all recent.`

## 0.85.4 — 2026-11-24

### Fixed

- The session's sandbox lists a directory the settings' `sandbox.filesystem.allowWrite` makes writable as granted in every project by the settings, as Scramjet's `/sandbox` marks it `(allowWrite)`, where it said granted for this session.

## 0.85.3 — 2026-11-24

### Fixed

- Up again recalls the prompts of a session left while it was still being drawn or read (as when going back and forward between machines), where since 0.85.2 it kept none of them.

## 0.85.2 — 2026-11-24

### Fixed

- A reftable repository's branch is read with Git under the 3 s limit Flightdeck's other programs have, where a Git that hung held up every state the machine answered.
- Up keeps only the prompts of the sessions shown before, where it kept their whole transcripts for as long as the page stayed open, closed sessions' too.

## 0.85.1 — 2026-11-24

### Fixed

- The sandbox's Off mode says the credential stores stay hidden as the `hideCredentials` setting says, as Scramjet's `/sandbox` list does, where it said only that the agent's tools run with your access.

## 0.85.0 — 2026-11-24

### Changed

- A session an exited agent held is listed as `reopening` on every page while its reopen loads, where it stayed `agent exited`; a page showing it says `The agent exited. Reopening…` meanwhile, with no second Reopen.
- The exit notice of a session never prompted says nothing of it was saved, where it said the session was.

### Fixed

- A session reopened from one page stayed `agent exited`, its message box hidden, on every other page showing that machine until it reloaded.

## 0.84.0 — 2026-11-24

### Added

- `Reopen all N` beside `Reopen` when a machine's agent exited holding more than the shown session: the shown one reopens first and stays shown, the others one at a time behind it.

### Fixed

- Reopening a session the agent exited holding that was never prompted (so Scramjet never saved it) left it listed as exited on every other page while this one dropped it without a word: it is now closed on its server, with a notice saying it had nothing in it to reopen.

## 0.83.0 — 2026-11-24

### Changed

- When a machine's agent exits, every session it held stays listed, not only the one shown: its server keeps them marked as exited, so the rail, the overview and the machine's place on any page say `■ agent exited` for each, a page loaded since included. Opening one shows its conversation with the notice and `Reopen`; Close drops it there. A prompt to one is refused until it is opened again.

## 0.82.0 — 2026-11-23

### Changed

- When a machine's agent exits, the session shown stays on screen with what it said, a notice that the agent exited and the session is saved, and `Reopen` in place of the message box (`Follow again` for a terminal's session), where the page went to the machine's place with no word of why. The rail marks it `■ agent exited` until reopened or closed, and the machine's saved sessions are read again.
## 0.81.4 — 2026-11-23

### Fixed

- Times are right when the browser's clock and a machine's disagree: a running call's seconds, what a working session does now and for how long, `Waiting for you Ns`, countdowns and the sessions' ages were counted from the machine's stamps by the browser's clock, so a clock an hour off said `1h` for a session just used. Each machine's state now carries its clock, and the page times its stamps by it.

## 0.81.3 — 2026-11-23

### Fixed

- A long session is quicker on a phone: the conversation's items out of sight are no longer laid out until scrolled to. With a phone's CPU (Chromium slowed four times), one of 2,000 tool calls opens in about 3 s where it took 5 to 7, and each key typed costs it about 17 ms over an empty session's where it cost 54. The view still follows the conversation's end when an item is drawn taller than it was counted.

## 0.81.2 — 2026-11-23

### Fixed

- Shift+Tab pressed quickly several times during a turn moves on a level each press, as the full screen's, and the bar shows the level at once: a press before Scramjet answered the last one sent the same level again.

## 0.81.1 — 2026-11-23

### Fixed

- A long session reopens in seconds: one of 2,000 tool calls took over a minute, the page frozen meanwhile, as it drew the sessions' list and the footer again after each of its replayed events, each time laying out the whole conversation. They are drawn at most once a frame now.

## 0.81.0 — 2026-11-23

### Changed

- `/status` (and `/session`) prints the full screen's Session Info: the session's name when it was given one, its file, id and sandbox, its tokens, its cost, and its model's provider's quota as of its latest response, each window's bar, use, reset and pace as the full screen draws them. Not its message counts, which `tree` cannot give (it lists a call only by its result), nor `unknown` for a cost partly unpriced; its tokens are the session's on every branch, where the full screen's are the current conversation's.

## 0.80.0 — 2026-11-23

### Added

- The machine place's saved sessions have `/resume`'s sort (its Ctrl+S) while a query is typed: `threaded`, the matches best first, or `recent`, the matches in the list's own order, newest first. `/resume`'s third, `relevance`, would order them as `threaded` here, as the page does not know which session each was forked from.

## 0.79.0 — 2026-11-23

### Changed

- The machine place's saved-session filter searches as the full screen's `/resume` does: each word fuzzily (its letters in order, word starts and runs better), a `"quoted phrase"` as written, a query starting `re:` as a regular expression; the matches best first, the newest first among equals. It looks through a session's id and its name or first prompt, no longer its project, as `/resume` does not.

## 0.78.0 — 2026-11-23

### Added

- The machine place's saved sessions show a next steps' chain in the full screen's three `/resume` forms (`resumeChains`): `flat` as before, `threaded` (each step under the one before, where its newest step is) and `folded` (one `chain of N` row that opens into its steps), chosen under the filter when a chain is listed and kept in this browser. A folded chain's row opens and closes when pressed; a filter shows the rows it matches without tree lines, a chain's row by any of its steps.

## 0.77.0 — 2026-11-23

### Added

- A select or confirm question ends with a "Type something." row, as Scramjet's full screen from 2.291.0: an answer of your own on one line (a paste's newlines as spaces), sent with Enter in place of the options; Up and Down reach it with the options. An older Scramjet's questions have no such row.

## 0.76.1 — 2026-11-20

### Fixed

- A session reopened from the saved list no longer takes figures (its footer's usage, the output rate) from before it was closed, which showed or not depending on timing; its footer fills with Scramjet's next usage, as for any session opened.
- A call whose tool name takes half the card's width or more (`suggest_scramjet_next_steps` on a phone) wraps its title back under the output, as Scramjet's heading does, rather than down a column a few letters wide.

## 0.76.0 — 2026-11-20

### Changed

- Up in the message box recalls every prompt and `!` command in the shown session's file, on every branch and from before a compaction (`tree`, read when the session is shown and again after a move or fork), as the full screen's Up does, then those sent since; no longer only the branch shown.

## 0.75.0 — 2026-11-20

### Changed

- Up in the message box recalls, after the shown session's own prompts, those of the sessions this page showed before it (on any machine, the last left nearest), as the full screen's Up keeps the prompts of every session its process opened.

## 0.74.0 — 2026-11-20

### Added

- A session's footer names the branch's open pull request after its place, `PR #N`, as the full screen's: each machine's server asks `gh pr list` when `origin` is on GitHub, for a project or branch newly seen and after a turn there ends, at most every 10 s.

## 0.73.0 — 2026-11-20

### Added

- A session's footer names its directory with `~` for the home directory and the Git branch checked out there, as the full screen's: each machine's server reads them for its own open sessions, the branch again with every state the page reads.

## 0.72.0 — 2026-11-20

### Added

- The machine's saved sessions say which are steps of a next steps' chain, `chain N/M` before their age, as the full screen's `/resume` lists them by default (`resumeChains` `flat`), counted among the sessions read so far.

## 0.71.0 — 2026-11-20

### Added

- `/hotkeys` (and `/help`, `/keymap`) lists the page's keyboard shortcuts in the conversation, as the full screen prints its list: bold headings, each section's keys in a column. The keys are the page's own, as a browser keeps some of Scramjet's; it no longer answers that the command runs only on Scramjet's own screen.

## 0.70.0 — 2026-11-20

### Added

- A next step's list takes the full screen's keys for its model and effort: Left and Right change the model, round the list, and Shift+Tab cycles the effort, round to the first; the keys line names them when the list offers either.

## 0.69.0 — 2026-11-20

### Added

- A shell call's time at its heading's right, as Scramjet's full screen shows it from a second on: whole seconds while it runs, tenths once done (`1.5s`). Each server stamps the events it relays with when it did, so the time stays after a reload; a call replayed from a saved session has none.

## 0.68.2 — 2026-11-20

### Fixed

- What a question asks, in the rail, the overview, the phone's wait line and above the message box, reads as plain text: its Markdown marks (`**file**`) are no longer shown as written.

## 0.68.1 — 2026-11-20

### Fixed

- An edit's diff is drawn as Scramjet's tinted look draws it: on its card's band, unchanged lines muted, removed and added ones in their colors alone, with no band of their own; the same in an approval.

## 0.68.0 — 2026-11-20

### Changed

- What a command or skill sent is framed as Scramjet's tinted look frames it: its kind (`command`, `skill`) on the top rule of a filled frame, `name, sent as N lines` until shown whole (by its `show all` or Ctrl+O), then its text rendered; an attachment's expansion in the same frame unlabeled. A `!` command is one block between rules across the conversation, in the `!` color or dim for `!!`: `$ command` in bold, its output's last 20 lines muted (Ctrl+O or `show all` for the rest), and `(exit N)`, `(cancelled)` or why it failed after them.

## 0.67.0 — 2026-11-20

### Changed

- The conversation is drawn in Scramjet's `tinted` look: a call's card filled with the color of how it went, its heading on the rule above (`─ ✓ read notes.txt ───`, a file tool's path in the accent and a read's lines in the warning color) and a rule below, both inset a column in that color; a prompt filled between two accent rules; `✦` before a reply and `!` before a warning or error; a compaction's label on its frame's top rule; text from the third column.

## 0.66.0 — 2026-11-20

### Changed

- The footer is Scramjet's `bar`: where the session is, its sandbox mode and autopilot at the left; the output rate, the context's ten-cell gauge and fill, the cost and `▌` in the thinking level's color before the model and level at the right, onto more rows rather than cut. The token counts are left to the session's panel, and the message box's rules take the level's color (the bash-mode color for a `!` command).

## 0.65.0 — 2026-11-20

### Changed

- The light colors are Scramjet's `scramjet-light` theme, in place of `pi-light`'s, and dark is the page's own default: `scramjet-dark`, with `scramjet-light` where the browser prefers light.

## 0.64.0 — 2026-11-19

### Changed

- A machine's `Open here` rows are drawn as the rail's: each session's state mark (`?`, `●`, `✓`, `✗`, `■`, `·`, in the rail's colors), its age, its project, and for a session waiting what it asks (the question's first line or the call to allow, where it said `Waiting for your answer`). They follow each 5-second read, as the rail does.

## 0.63.0 — 2026-11-19

### Changed

- An approval, a question or a next step opens its dialog only in its own session. A request in another session of the shown machine no longer pops up over the session shown, the machine's place or the overview (where it stayed after going back); it waits in the rail, the overview, the phone's `? N` and the line above the status until its session is opened. The dialog's `In <session>` line is gone with it.

## 0.62.0 — 2026-11-19

### Changed

- A session has its own panel, closed until opened by `Session ▸` at the end of its line (from 900px), `⋯` in a phone's bar, the footer's usage, or `/usage`, `/mcp` and `/sandbox` at their section: its tokens, cost, context and rate; Compact, Export and its name to change; its MCP servers; its sandbox. From 1200px wide it stands beside the conversation, below that in its place, `◂ Hide` going back. It replaces the Usage, MCP and Sandbox dialogs; the machine's usage, which the Usage dialog also showed, is a link away on the machine's place.

## 0.61.0 — 2026-11-19

### Changed

- On a phone the header is the shell's bar: back to the overview, where this is (the machine's name, and in a session its machine, when there are several, then the session's name), and `? N` when anything waits on any machine, pressed, the overview. The machine choice and the menu button are gone: a machine's place is reached from the overview's machines, as on a desktop. A session shows, above its status line, the first other session waiting on any machine with what it asks, and how many more; pressed, it opens that session. A peer's place is titled by its name in `peers.json` rather than its host's.

## 0.60.0 — 2026-11-19

### Added

- Sign out: the rail's foot (from 900px) and the overview's foot on a phone sign this browser out, home clearing its cookie (`POST /api/logout`, not relayed); other browsers stay signed in. The rail's foot also has the notifications checkbox, kept alike with the overview's, which shows it below 900px.

## 0.59.0 — 2026-11-19

### Changed

- From 900px wide a rail stands beside every place in place of the header and the list beside a session: `flightdeck` (the overview), what waits on any machine with the machine and what it asks, then each machine under its name (pressed, its place; `+`, its start form) with its open sessions a line each (state mark, name, age, where; Close on hover, a followed terminal's closing the watch), or why it is not reached. Pressing a row opens that session on its machine directly. Every machine's state is read every 5 seconds wherever the page is, the shown machine's rows following its stream at once. A session has a line atop it naming its machine (pressed, its place), project and name. The saved list and the new-session form are the machine's place's. Phones keep the header until their bar.

## 0.58.0 — 2026-11-19

### Added

- The overview's working rows say what each session does now, as the full screen's status line words it, and for how long: `Working`, `Thinking`, `Responding`, `Running` with the call's tool and title (`Running bash cargo test`), or Scramjet's own status text, a wait's seconds counted down. Each machine's server keeps it from what it relays, and `/api/state` sends it as a session's `activity`.

## 0.57.0 — 2026-11-19

### Added

- A machine's address is its place, across the page where no session is chosen: a line naming it with Scramjet's and Flightdeck's versions (or that it is not reached), its new-session form, open and saved sessions, then its usage (today, the week, 30 days, by model, its providers' quotas) with a Refresh, its providers (each sign-in with Sign in and Sign out, and a field for each API key) and Reload settings. Beside a session it is the list it was. The note shown where no session was chosen is gone.

## 0.56.0 — 2026-11-19

### Changed

- The overview is a place of its own at `#/`, the shell's first: what waits for you first, each row saying what (`Allow:` and the command or call, the question, the next step), then what works, then what is open, across every machine; a form to start a session on any machine, its known projects offered; the machines, each with its open sessions, today's cost, Scramjet's and Flightdeck's versions, or why it is not reached, pressed to reach its list. `This browser`'s settings moved to its foot. A machine's address shows its list and, at desktop width, a note where no session is chosen. On a phone the page opens on the overview and the menu button leads to it; a desktop with no address opens the session shown last in this browser, else the overview.

## 0.55.0 — 2026-11-19

### Added

- Each place has an address the browser's and a phone's back and forward follow, and a reload or a link opens: `#/` every open session, `#/m/<machine>` a machine's list, `#/m/<machine>/s/<session>` a session (home's under its own name). Without one, the page opens where this browser was last. A notification pressed goes to its session's address.

## 0.54.0 — 2026-11-19

### Added

- Shift+Tab in the message box sets the model's next thinking level, round to the first, as the full screen's (`Current model does not support thinking` for a model without levels); Ctrl+L opens the model list. The `/` menu's keys come first; Ctrl+P stays the browser's.

## 0.53.0 — 2026-11-19

### Changed

- An approval's dialog shows the call as its card does, whole: a command as written, an edit's change as a diff, a write's file in its language's colors, under the tool's name; the input as JSON only for a call the page has no view for (an MCP tool's), and no longer the call's kind.

## 0.52.0 — 2026-11-19

### Added

- Ctrl+O shows every tool call's and compaction summary's whole output, as the full screen's, and their previews again when pressed again (outside dialogs); each `show all` link names the key.

## 0.51.0 — 2026-11-19

### Added

- The next-step list and a question's options take the full screen's list keys: Up and Down move round them from the recommended one, Home and End go to the first and last, Enter chooses, Tab flips a command step's fresh session, and a line under the buttons names the keys (not on a touch screen).

## 0.50.0 — 2026-11-19

### Added

- The message box's Up and Down recall the session's prompts and `!` commands, as the full screen's: from the first row and the last, the text typed kept until Down comes back to it; and Alt+Enter queues a message sent during a turn as a follow-up, for when the agent would stop, as the full screen's.

## 0.49.0 — 2026-11-19

### Changed

- The opening banner's command sets and skills break between names as the full screen's do, with no `, ` starting a row (a narrow view broke a name at its hyphen), and the footer's place line is cut at its end, as the full screen's, rather than at its start.

## 0.48.0 — 2026-11-19

### Changed

- `/tree` draws the session as the full screen's tree does: a branch's entries under `├─`/`└─` with `│` gutters and the current branch first, `• ` on the current path, `[label]`, and each entry as the full screen words it (`user:`, `assistant:`, `[bash]: `, `[read: …]`, `[compaction: Nk tokens]`, tool results and model changes included); its search, filters (Ctrl+O cycles them), folding (Ctrl+←→, or the fold mark) and `(n/N)` position, with ↑↓, PgUp/PgDn, Enter and Escape (clearing the search first).

## 0.47.0 — 2026-11-19

### Changed

- A suggested text step (one that is not a command), when chosen, goes into the message box unsent, as into the full screen's editor, when the list is the shown session's.

## 0.46.0 — 2026-11-19

### Changed

- A compaction shows as the full screen's: `[compaction]` and the context's size before it (`The context was about 5.5k tokens`; `The earlier conversation is summarized` when reopened), or `[branch]` and `The branch this conversation came back from is summarized`, then the summary open, its first 10 lines and `… (N more lines, M total, show all)`. After one, the footer's context is `?/200k (?%)` until the next reply, as there.

## 0.45.0 — 2026-11-19

### Changed

- The status line says what a turn does as the full screen's does: a spinner in the accent color, then `Working`, `Waiting for reply`, `Thinking`, `Responding` or `Running`, the seconds since it began (counted from when the page learned of it), and `(Esc to interrupt)`, or `(Esc to cancel)` during a compaction or a wait to retry, whose seconds count down. Escape stops the turn or a `!` command, as there, but where it closes a dialog or the `/` menu.

## 0.44.0 — 2026-11-19

### Changed

- The model's thinking is shown as the full screen shows it: in the conversation, in italics and muted, rendered as Markdown, rather than folded under `Thinking`. `Hide the model's thinking`, under `This browser`, stands in for the full screen's Ctrl+T (a browser's new tab): each block becomes a `Thinking...` line, in this browser until unchecked.

## 0.43.0 — 2026-11-19

### Changed

- A next-step list is shown as the full screen shows it: headed `Agent suggests a next step` (`Select next step` after a command), each step numbered, a command that starts a fresh session marked `(fresh session)` and the recommended one's reason led by `[recommended]`. As in the full screen, each command's session can be flipped (`Fresh session`) and the model it runs with chosen before taking it; changing either holds the autopilot's countdown.

## 0.42.0 — 2026-11-19

### Changed

- A question the agent asks is headed `Choose an option` (`Confirm` for yes or no), as in the full screen, with its message rendered as Markdown under the heading instead of as the raw title, and its options in a list with each one's description on the line below instead of in a tooltip.

## 0.41.0 — 2026-11-19

### Changed

- While a turn waits for an approval or a question, the status line says `Waiting for you` with the seconds since it came, as the full screen's does, instead of `Working…`; once answered it goes back to what the turn does.

## 0.40.0 — 2026-11-19

### Added

- A session opens with the full screen's header banner: Scramjet's name and version, the page's keys (`/` commands, `!` bash, `@` files), then the command sets and the skills it loaded. A followed terminal's session shows the name and version alone. Not the context files: `scramjet acp` does not send them.

## 0.39.0 — 2026-11-19

### Changed

- Markdown tables as the full screen draws them: borders and a bold header in the text's color, every column left-aligned, and rows going on in each following line that starts no other block; a table needs a header line starting with `|` and a delimiter row of as many cells, and can follow a paragraph's line directly.

## 0.38.0 — 2026-11-19

### Changed

- A Markdown file `read` shows as the full screen shows it by default: rendered as a document, its first 10 source lines, then `… (N more source lines, T total, show all)` and the read's note on the lines left out.

## 0.37.0 — 2026-11-19

### Changed

- A file `read` or `write` did shows as the full screen shows it: its text colored in the language of the file's name, in the preview and after `show all`; a read's note on the lines left out stays plain. A write shows the text it wrote in place of its answer and the diff of a new file.

## 0.36.0 — 2026-11-19

### Changed

- A code block as the full screen shows it: its fences and the language after the opening one, the code two columns in and colored by the full screen's grammars (syntect, bat's syntax definitions) in the theme's syntax colors, once its closing fence has come; no shaded box. Its Copy button copies the code without the fences.

## 0.35.0 — 2026-11-19

### Changed

- Under the message box, the full screen's footer: the project's path and the session's name, then the session's tokens (`↑in ↓out (rate tok/s)`, cache reads and writes when there are any), what it cost and how full the context is (`5.5k/200k (2.8%)`, in the warning color past 70%, the error color past 90%), the model and level at its right; the buttons below. It replaces `3% of 200k · $0.00`.

## 0.34.0 — 2026-11-19

### Changed

- A call's state is the full screen's glyph alone: `○` running (in the warning color), `✓` done, `✗` failed; a subagent's row shows `⏳` while it runs. The word stays as the glyph's tooltip and accessible name.

## 0.33.0 — 2026-11-19

### Added

- The status line says `Waiting for you`, with the seconds since the turn ended, from a turn's end until a message is sent or typed, as Scramjet's full screen does; a reload keeps counting from the turn's end.

## 0.32.0 — 2026-11-19

### Changed

- Enter sends the message, as in Scramjet's full screen, and Shift+Enter starts a new line; Ctrl+Enter still sends. On a touch keyboard Enter stays a new line, the Send button sending.

## 0.31.0 — 2026-11-19

### Changed

- A tool call's card opens as Scramjet's full screen shows the call: the tool's name before its summary, and its output without a tap, as many lines as the full screen previews (a command's last 5, a read's or write's first 10, grep's 15, find's and ls's 20, others' 6), a press on the note showing the rest.

### Fixed

- On a desktop, the `/` menu's long descriptions no longer widen the page past the window.

## 0.30.0 — 2026-11-16

### Changed

- The overview lists the sessions other ACP clients hold (Zed, another Flightdeck) beside the terminals', tagged with the client's name, and follows them read-only as a terminal's, naming the client that drives them (Scramjet 2.247.0).

## 0.29.1 — 2026-11-16

### Fixed

- A fork whose answer reached the page before the stream's word of it no longer leaves the old conversation shown and the fork's view empty.

## 0.29.0 — 2026-11-16

### Added

- Pressing a terminal's session in the overview opens its conversation read-only on its machine (Scramjet 2.245.0 or later), following what is typed and answered in the terminal as it is saved, with a note in place of the message box saying which process drives it. Its row under Open here, marked `terminal`, stops following it; when the terminal quits or moves on to another session, the view says so.

### Changed

- Pressing a terminal's session no longer only says where it is driven.

## 0.28.0 — 2026-11-16

### Added

- The overview also lists the sessions running in each machine's terminals (Scramjet 2.244.0 or later), marked `terminal`, with their state (waiting, running or open), project and last activity. Pressing one says it is driven in its terminal, and which process, rather than opening it.

## 0.27.0 — 2026-11-16

### Added

- An overview of every open session on every machine the page reaches, where a desktop shows no session and, with several machines, above a phone's list: each with its state (`?` waiting for your approval or answer, `●` running, `✓` done, `✗` failed, `■` stopped), its machine, project and last activity, those waiting for you first. Pressing one opens it on its machine, with its waiting request. Flightdeck's name in a desktop's header comes back to it.

## 0.26.0 — 2026-11-16

### Changed

- A designed sign-in page: a framed box in the middle of the screen, Flightdeck's name in its frame, a labelled token field and how to get a token; no empty header above it.
- A quieter, more even page: separators barely off the background, buttons, fields and choices of one height, the message box's rules in the accent color only while it has the focus, and Flightdeck's name in a desktop's header.
- The sidebar is in named groups (New session, Open here with its count, Saved, This browser, which holds the notifications switch). Each session takes one line for its name, a mark (`●` running, `?` waiting for you) and its action, and one for its project, cut from the start so the project's own name shows; the open one is marked. On a desktop, Close and Delete show when the row is pointed at.
- On a desktop with no session chosen, a note says so where the conversation would be.
- On a phone, a permission's or question's answers fill each line they wrap onto.

### Fixed

- An edit's diff no longer ends in a blank line.
- A queued message's `›` stays beside its text instead of on a line of its own.

## 0.25.1 — 2026-11-14

### Fixed

- On a phone, the usage line no longer wraps onto two lines beside Stop during a turn: it is cut with an ellipsis, the whole of it on hover and in the Usage dialog.
- A running session's dot in the list of those open sits before its name again, not on a line of its own.

## 0.25.0 — 2026-11-14

### Changed

- The saved sessions show how long ago each was last changed, as Scramjet's `/resume` does (`now`, `5m`, `3h`, `2d`, `1w`, `4mo`, `1y`), instead of a UTC timestamp; the local date and time show on hover.

## 0.24.0 — 2026-11-14

### Changed

- The page has a terminal's look, close to Scramjet's full screen: one monospace font, dense lines, the transcript's blocks as bands of color across the width (the user's message after a `›`, tool calls green when done and red when failed, with `✓` and `✗`), Markdown headings in color at the text's size, and the message box between two rules after a `>`, the model and level below it. Colors are Scramjet's `scramjet-dark` theme in dark mode and `pi-light` in light mode.

## 0.23.0 — 2026-11-13

### Added

- A subagent call shows a row per child as it runs: its agent, the first line of its task, running, done or failed, and its responses, tokens, cost and model. Opened, a row shows the whole task, the child's tool calls and its replies as Markdown, and stays open while the others run.

## 0.22.1 — 2026-11-13

### Fixed

- A closed tool card's title takes at most two lines, ending in an ellipsis, with its state beside it: a real model's long command lines no longer fill a phone's screen. Opened, the card shows the whole title.

## 0.22.0 — 2026-11-13

### Changed

- A tool call's card shows its output, or its diff, without the call's raw JSON input, which now waits behind its own Input toggle; the command or file it names is in the card's title.
- An edit's or a new file's card opens on its own when its diff arrives, as Scramjet's screen shows diffs inline; closed again, it stays closed.

## 0.21.0 — 2026-11-13

### Added

- Under the new session's project field, a button for each project known (the one used last, the machine's own, then those of open and saved sessions, newest first) puts its path in the field, so a phone need not type one.

## 0.20.0 — 2026-11-13

### Added

- `/sandbox` shows how the agent's tools are confined and changes it: the mode, whether commands reach the network, and directories made writable or read-only again. `/sandbox read-only`, `/sandbox network off`, `/sandbox add DIR` and `/add-dir DIR` typed in the message box do the same. Needs Scramjet 2.239.0 or later.

## 0.19.0 — 2026-11-13

### Added

- Typing `@` and part of a name offers the project's files and directories, as Scramjet's own editor does: Enter or Tab puts one in, a directory's entries come next. Needs Scramjet 2.238.0 or later.

## 0.18.0 — 2026-11-13

### Added

- `/mcp` shows the session's MCP servers, each with its tools, or why it is not available, and buttons to reconnect, disable or enable one; Reconnect all starts them all again. `/mcp reconnect|enable|disable [server|all]` typed does the same. Needs Scramjet 2.236.0 or later.

## 0.17.0 — 2026-11-13

### Added

- Notifications, turned on under the session list: while the page is out of sight, one says which session finished, stopped or waits for an approval or an answer, and pressing it brings back that session; the tab's title counts what waits, as `(2) Flightdeck`. They need an `https://` address, as through Tailscale Serve, or `127.0.0.1`.

## 0.16.0 — 2026-11-13

### Added

- `/model [name]`, `/autopilot on|off`, `/new` (`/clear`) `[name]`, `/resume [filter]`, `/fork` and `/status` typed in the message box, as on Scramjet's screen: a model by its full name, its id, its shown name or the only one containing what is typed; `/new` in the session's project; `/resume` opens the saved list filtered.

### Changed

- One of Scramjet's own screen's commands the page does not run (`/settings`, `/mcp`, `/hotkeys`…) says so plainly, rather than naming the protocol's methods.

## 0.15.0 — 2026-11-13

### Added

- A Copy button under each of the agent's messages copies it as Markdown, and one on each code block copies the code; `/copy` copies the last message, as in Scramjet's screen. The browser copies only from an `https://` or `127.0.0.1` address, as through Tailscale Serve.

## 0.14.0 — 2026-11-13

### Added

- `/login` lists the providers that take an API key, each with where its key comes from now and a field to save one; the key is sent to the agent once and never shown. Needs Scramjet 2.235.0 or later; with an earlier one the list shows sign-ins only, as before.

## 0.13.0 — 2026-11-13

### Changed

- A message sent while the agent works waits below the conversation, marked as queued, and moves into the conversation where the agent takes it; if the turn is stopped first, its text comes back into the message box. Needs Scramjet 2.234.0 or later; with an earlier one it shows where it was sent, as before.

## 0.12.0 — 2026-11-13

### Changed

- An edit's result shows Scramjet's numbered diff once, its removed lines red and its added lines green, in place of the whole old text marked removed and the whole new text marked added; a new file written shows its lines as added under its path.

## 0.11.0 — 2026-11-13

### Added

- The saved sessions: a filter by name, project or id, a More button past the first 50, and Delete (pressed twice) for a session not open here.

## 0.10.0 — 2026-11-13

### Added

- Sign-in from the page: when a session cannot start, or a prompt is refused, because its model's provider needs a sign-in, a Sign in button lists the agent's sign-ins (ChatGPT, GitHub Copilot, a package's); the sign-in's page and code show in a dialog until it ends, which every page is told. `/login` opens the same list and `/logout` signs out of one or all.

## 0.9.0 — 2026-11-13

### Added

- `/rename <name>` (or `/name`) renames the session on every page.
- `/export` downloads the conversation as a web page, from any machine through home; `/export <path>` writes it on the agent's machine instead, a session file for a path ending in `.jsonl`.
- `/reload` reads the agent's settings, command sets and models again.

## 0.8.0 — 2026-11-13

### Added

- When the agent ends its turn on a question, the message box says your next message answers it, and the session list marks the session as waiting for you, on every page and after a reload.
- `/branch [name]` goes on in a new session with the whole conversation, named when a name is given.
- `/usage`, or the usage line under the message box, shows this session's tokens and cost, this machine's for today, this week and the last 30 days by model, and the quotas the providers last reported.

## 0.7.0 — 2026-11-13

### Added

- `/tree`, or the Tree button, shows the conversation's prompts and replies as a tree, a branch indented where it parts: go back to one of your prompts to edit it, continue from an earlier answer, summarize the branch left, fork into a new session from a prompt, or label a message. Every page then shows the branch the session is on.

### Fixed

- A session that went on under a new id, after a fork or a next step's fresh session, is listed once after a reload, and no longer shows as running once its turn ends.

## 0.6.0 — 2026-11-13

### Added

- `!command` in the message box runs it in the session's project, its output shown and given to the model with the next prompt; `!!command` keeps it from the model. Stop ends one still running.
- `/compact [what to keep]` compacts the conversation, offered as `/` is typed; the summary the model wrote folds under its notice.

### Fixed

- A session with a second prompt or a compaction queued behind a turn no longer shows as idle when the first ends.

## 0.5.0 — 2026-11-13

### Added

- Images in prompts: the Image button, a pasted screenshot or files dropped on the message box attach images, shown as thumbnails until sent; a large photo is made smaller first, so one from a phone's camera goes through.
- Windows: `scripts/build-windows.sh` builds `flightdeck.exe`, tried as another machine relayed to from WSL.

### Changed

- What a command, a skill or an attached image sent to the model in place of what was typed is folded under the prompt, as Scramjet's own screen shows it.

## 0.4.0 — 2026-11-13

### Added

- The agent's messages show as Markdown: headings, lists and task lists, code blocks, quotes, tables, emphasis and links. A link shows where it leads beside its text and opens in a new tab; an image is shown as a link to it and never loaded, and HTML in a message shows as written.

## 0.3.0 — 2026-11-13

### Added

- Typing `/` in the message box offers the session's commands and skills, with their arguments and descriptions; tap one, or pick it with the arrow keys and Tab or Enter.

### Fixed

- A new session no longer loses what the agent sends right after starting it, such as its list of commands.

## 0.2.0 — 2026-11-13

### Added

- Several machines from one page: the machines listed in `~/.config/flightdeck/peers.json` are offered in the page's header, and this Flightdeck relays to each with its token, over HTTP or HTTPS. A machine that cannot be reached says why and is tried again.

### Fixed

- On a wide screen, the message box no longer shows before a session is opened.

## 0.1.0 — 2026-11-13

### Added

- A first working dashboard on one machine: `flightdeck` starts `scramjet acp` and serves a page, for phones and desktops, to start and reopen sessions, send prompts and stop turns, follow replies, reasoning and tool calls as they stream, choose the model, thinking level and autopilot, and answer the agent's permission requests, questions and next steps.
- A page that slept or reloaded catches up on what it missed; several pages can follow one session, and the first to answer a request answers it.
- Sign-in with a token kept in `~/.config/flightdeck/token` (`flightdeck token`), and the checks in [the design](docs/DESIGN.md#threat-model) against other sites and other hosts.
