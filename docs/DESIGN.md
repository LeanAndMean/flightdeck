# Flightdeck's design

Decided 2026-11-13 by the agent developing it, to be shown to the author at a steer. Each choice gives its reasons and what was turned down, so it can be revisited.

## Goal

A dashboard from which someone who runs Scramjet on several machines controls and orchestrates its sessions, from a desktop or a phone (the author, 2026-11-19). Two layers:

- **A session's view is Scramjet's full screen,** as faithfully as a page allows: whoever uses Scramjet in a terminal finds the same transcript, editor, status and dialogs. The terminal-like look of 2026-11-14 is reaffirmed for it, and today's page does not yet go far enough.
- **The shell around sessions is Flightdeck's own,** and needs designing rather than copying: getting to and from running sessions on every machine, seeing what waits for the user, the overview, starting work anywhere, and a proper place for what the terminal has no counterpart for (several machines, usage, MCP servers, the sandbox, sign-in). What exists of it grew feature by feature (a header choosing one machine at a time, the overview only where no session is chosen, dialogs) without a structure of its own.

## Scope

In scope now: the shell's structure, designed with the author before it is built; the session view brought closer to the full screen; then building both.

Out of scope for now: driving a session a terminal holds (prompting, approving, stopping it), and streaming a watched reply's text before it is saved; both need a way into the terminal's process, an open question in Scramjet.

## Invariants

The threat model below, and `CLAUDE.md`'s Safety section: bound to loopback until the author says otherwise, the agent's output shown as text under a strict Content Security Policy, the token as the boundary, no secrets in what is shown or logged. Flightdeck depends only on the protocol `scramjet acp` speaks.

## Stages

1. The shell's design, agreed with the author at a steer and recorded here.
2. The session view compared with the full screen, its differences listed and closed.
3. The shell built to its design.

## The shell, proposed

Proposed 2026-11-19 for the author to agree at a steer; nothing of it is built. `docs/shell/prototype.html` sketches it on the page's own stylesheet with made-up data, and `uv run --offline --no-project --with playwright python docs/shell/shoot.py` photographs it at a phone's and a desktop's size in both schemes.

**Three places, each with an address** (`#/`, `#/m/<machine>`, `#/m/<machine>/s/<session>`), so the browser's and the phone's back go where the user came from, and a notification or a link opens the place it names:

- **The overview**, the page's home, a place of its own: what waits for the user first (each row says what: the approval's command, the question), then what works (and what it does now), then what is open (Flightdeck's, terminals' and other clients' sessions, those ended with how), across every machine; a form to start a session on any machine, its known projects offered; and the machines, each with its link, open sessions, today's cost and Scramjet's version, or why it is not reached. On a phone this is the screen the page opens on, and sign-out and notifications sit at its foot.
- **A machine,** for what belongs to it rather than to one session: starting a session in its projects, its saved sessions (filter, reopen, delete), its usage (today, the week, 30 days, its providers' quotas), its providers (sign in, sign out, an API key) and reloading its agent's settings. Today these are the sidebar's sections, the header's machine choice and the Usage and Sign in dialogs.
- **A session,** Scramjet's full screen as Stages 2 makes it, under a line naming its machine, project and name. Its own panel holds what belongs to it beyond the conversation: its tokens, cost and context, its compaction, name and export, its MCP servers and its sandbox (today the Usage, MCP and Sandbox dialogs). Beside the conversation from 1200px wide, in its place below that; `/mcp`, `/sandbox` and `/usage` open it at their section. What the full screen shows as an overlay stays one here (approvals, questions, next steps, `/tree`): they are the session view's, not the shell's.

**From 900px wide, a rail beside every place:** "Waiting for you" first, every session waiting on any machine with what it asks; then each machine under its name (pressed, its place; `+` starts a session there), its open sessions one line each with their state's mark and age, or why it is not reached; then this browser's notifications and sign-out. Pressing a row goes to that session, wherever it is, with no machine chosen first. The header and its machine choice go.

**On a phone, a bar atop each place:** back to the overview, where this is, `? N` when anything waits (pressed, the overview), and in a session `⋯` for its panel. A session also shows, above its status line, the first other session waiting and how many more, so a wait elsewhere is never out of sight.

**What it reads:** every machine's `/api/state`, every 5 seconds as the overview does now but always, as the rail and the bar always show it; and the event stream of the machine whose session is shown, as now. Streams of every machine at once were turned down: each is a connection to home, and a browser opens at most six to one origin over HTTP/1.1, which loopback serves. A wait on another machine so shows within 5 seconds, on the shown one at once.

Turned down:
- *The header choosing one machine* (as now): what waits elsewhere hides behind it, and reaching another machine's session takes two steps.
- *Tabs of open sessions,* as a browser's: they do not fit a phone, and the rail is the same list with each one's state.
- *Several sessions side by side* (tmux's panes): unreadable at a phone's width, and each would need its machine's stream.
- *Keeping usage, MCP, the sandbox and sign-in as dialogs:* a dialog hides the session while open and cannot stay beside it, and on a phone each is a cramped screen with no address.
- *A settings place:* this browser's only settings are notifications and sign-out, a line at the rail's or the overview's foot.

## What it is

A browser dashboard for Scramjet agents on several machines. It shows and drives the sessions it starts (prompts, the stream, approvals, questions, next steps, models) and reopens saved ones. It depends only on the Agent Client Protocol as `scramjet acp` speaks it (ACP v1 with Scramjet's `_io.github.leanandmean.scramjet` extensions, documented in Scramjet's `docs/RPC.md`), never on Scramjet's code. Sessions a terminal holds are shown read-only while it runs.

## Where it runs

**Each machine that runs Scramjet runs `flightdeck`**, one program holding one `scramjet acp` process and serving the page and its API. It listens on `127.0.0.1:7717` unless told otherwise.

**Reaching it from a phone or another computer:** [Tailscale Serve](https://tailscale.com/kb/1312/serve) on that machine (`tailscale serve --bg 7717`) gives an HTTPS address on the tailnet (`https://<machine>.<tailnet>.ts.net`) while Flightdeck stays bound to loopback; start it with `--allow-host <machine>.<tailnet>.ts.net`. Only the tailnet's devices, as its access rules allow, reach it, over WireGuard, with a certificate the phone trusts. Without Tailscale, an SSH tunnel (`ssh -L 7717:127.0.0.1:7717 machine`) does the same from a computer. `--listen 0.0.0.0:7717` serves a LAN over plain HTTP; it works, with a warning, but sends the token in the clear.

**Several machines:** one Flightdeck is the browser's ("home"); its `~/.config/flightdeck/peers.json` lists the others (a name, a URL reachable from home, and that machine's token) and it relays the same API to them under `/m/<name>/api/`, the token sent as a bearer header, one connection per request (an event stream keeps its own). The browser talks to home only: one origin, one sign-in, and the other machines' tokens rest on home's disk, never in the browser. A peer's URL is `https://` through its Tailscale Serve name (its certificate checked against the system's roots) or `http://` to a peer listening where home reaches it, such as a tailnet address; over a LAN that is plain HTTP, as above. The page shows one machine at a time, chosen in its header, beside an overview of every machine's open sessions (each machine's `/api/state`, read every 5 seconds while the overview is in sight: a session's state, the request it waits on, its last activity and how its last turn ended), those waiting for the user first, so another machine's permission requests and questions show there and open with their session. Each machine's state also lists the sessions its terminals and other ACP clients (Zed, another Flightdeck) hold (Scramjet's `live_sessions`, asked by that machine's server with each `/api/state`, within 3 seconds, an older Scramjet's refusal giving none), an ACP client's tagged with its `client` name (2.247.0) where a terminal's says `terminal`: shown read-only, as typing into one from the page would write the terminal's file under it. Pressed, one opens on its machine through Scramjet's `watch` (2.245.0), which replays the session from its file and sends what the file takes as the same updates a loaded session's, without opening it; its view has no message box, and its sidebar row closes the watch (`unwatch`). Its `watch_reset` (a compaction or a move in the terminal's `/tree`) starts the pages' history of it again, as a replay does; `watch_ended` (the terminal quit, or went on in another session) says so in the view, which stays until closed. Flightdeck refuses a prompt or a compaction of it. A machine that cannot be reached says why and is tried again every few seconds. Home relays only to the peers it lists, not through them to theirs.

Turned down:
- *The page talking to each machine directly:* each machine's origin would need cross-origin access opened, and the browser would hold every machine's token where any script injected into the page could read it.
- *A static page hosted elsewhere (GitHub Pages):* a third party's origin, tokens in browser storage, and an HTTPS page cannot reach machines on plain HTTP.
- *A central service:* something to run and secure for no gain over home relaying, and the transcripts would leave the user's machines.
- *`ssh host scramjet acp` from home:* no program on the other machine, but its sessions would die with the SSH connection or with home.

## Stack

- **Rust, with axum and tokio:** one static program per platform, as Scramjet ships, so it runs where Scramjet runs (Linux, macOS, Windows, the Raspberry Pi) with nothing to install; its crates build offline from the cache.
- **Server-sent events for the stream, POST for the rest,** not WebSockets: nothing more to depend on, the browser's `EventSource` reconnects on its own and sends the last event's number, which is just what catching up needs, and proxies such as Tailscale Serve pass it unchanged.
- **Plain HTML, CSS and JavaScript,** embedded in the program: no build step, no framework, no third-party script.

## Look

This is the session view's look, reaffirmed by the author on 2026-11-19; the sidebar and overview it describes are the shell as it grew, to be replaced by the shell's design (Stages).

**A terminal's look, close to Scramjet's full screen** (the author's choice, 2026-11-14, over Scramjet's themes on an ordinary web layout and over a look of the agent's own): someone who uses Scramjet in a terminal finds the same transcript here, and a dense console suits a phone's narrow screen, where every line counts. In `web/app.css`:

- **One monospace font at one size,** the system's own (`ui-monospace`, Cascadia, SF Mono, Menlo, Consolas, DejaVu Sans Mono, then `monospace`): the CSP loads no web fonts, and each platform has a good one. 14px on phones (about 45 columns on a 390px screen), 13.5px from 900px wide. Headings keep the text's size, told apart by color and weight, as in a terminal. Fields take at least 16px where the pointer is coarse, since phones zoom into smaller ones on focus.
- **Colors from Scramjet's built-in themes:** `scramjet-dark` when the system prefers dark, `pi-light` otherwise, the same roles (accent, user message, tool pending, done and failed, custom message, Markdown's heading, link and code, diff). Not the user's own Scramjet theme: the page cannot read it, and a picker would be one more setting for little gain.
- **Blocks as bands across the width,** a blank line apart, text one column in: the user's message on its band after a `›`, a tool call on its pending, done (`✓`) or failed (`✗`) band, open as the full screen shows it (the tool's name, its summary, then its output cut to the full screen's preview, a command's last lines, others' first, the rest a press away), a compaction on the custom message's, thinking in italics. No rounded corners or shadows; buttons and fields are thin square boxes, the main action in the accent color.
- **The message box between two rules after a `>`,** as the full screen's editor, the rules quiet until it has the focus, then the accent's; the status line ("Working…") above it, and below it the full screen's footer in dim text: the project's path (cut from its start) and the session's name, then its tokens, cost and context as the full screen words them, the model and level at the right; then the buttons.
- **Quiet structure** (2026-11-16, after the author found 0.25.1 raw): separators in a `--rule` color barely off the background, controls of one height (`--control`) on every line, the sidebar in named groups (New session, Open here with its count, Saved, This browser), each session one line of state mark, name and action over a line of where it is, its path cut from the start so the project's own name stays; a row's action shows on hover where there is a pointer, always on touch. The sign-in is a framed box in the middle of the screen, its name set into the frame's top as a terminal dialog's title, with how to get a token. On a desktop with no session chosen, the overview of every machine's open sessions stands where the conversation would be, or a note when none is open; on a phone it stands above the list when there are several machines (with one, the list says the same).

`scripts/try.py browser` plays the journey in the light scheme, `--dark` in the dark one; check both at a phone's and a desktop's size after a change to the look.

## How it relays

- One `scramjet acp` process per Flightdeck, started at the first request and again after it exits, with the `scramjet acp` options given after `--`. ACP lets one connection hold many sessions; each keeps its own project.
- The page's requests go to the agent with ids of Flightdeck's own, and their answers come back to the page that asked. `session/prompt` is answered at once; its turn's end comes as an event, so a phone asleep during the turn still learns how it ended.
- A prompt's images are fitted in the page (at most 2048 pixels a side and about 1.5 MB, drawn again as JPEG when larger or of a type models do not take) and sent as ACP `image` blocks, in a request of at most 16 MB. Pages are shown, and catch up on, the image's type without its data. The thumbnails are canvases, so the policy below still loads no image.
- Everything the agent sends (updates, notifications, its requests) is numbered and held, at most 64 MB, oldest first out. A page coming back asks for what came after the last number it saw; if some of that is gone it starts again from the state.
- A move in a session's tree (`navigate_tree`) or a fork makes what the pages show another conversation: the relay then replays the session's current branch with `session/load`, as a new start of its history, before answering, so every page shows the branch it is on, and a page coming later reads only that. A forked session goes on under its new id (`session_changed`); the relay follows the rename, so a turn started under the old id still ends under it and the session is listed once.
- A session's history is what was held from when it was opened or reopened here; a page opening a session reads it, then follows live. Older than that, `session/load` replays the saved session.
- A turn that ends on a freetext question (Scramjet's `question` notification) leaves the session waiting for an answer: the relay holds the question until the session's next turn starts and lists it with the session, so the session list and the message box say so on every page, a reloaded one too.
- The agent's requests (permissions, questions, next steps) go to every page; the first answer counts, and the others' dialogs close. They stay open until answered, as on Scramjet's own screen; the next-step countdown runs in Scramjet, so a step is still chosen with no page open.

## Threat model

What Flightdeck protects: whoever holds a machine's token controls its agent, which runs commands as the user. So the token is the boundary, and everything else keeps it from being used by anyone else.

- **Who can reach it:** whoever reaches its port. By default that is the machine itself, including its other users; through Tailscale, the tailnet's devices. Every API request but the sign-in needs the token; the page itself holds nothing.
- **The token:** 256 random bits, made at first start in `~/.config/flightdeck/token`, readable only by the user (`flightdeck token` prints it; on Windows it inherits the profile's access list: the user, SYSTEM and administrators). Signing in puts it in a cookie that scripts cannot read (`HttpOnly`), that no other site's requests carry (`SameSite=Strict`), and that travels only over HTTPS when the page came over HTTPS (`Secure`). It is compared in constant time. A new token: delete the file and restart; every browser signs in again.
- **Peers:** another Flightdeck relaying for its page sends `Authorization: Bearer <token>`, which stands for the cookie and for the `Origin` check: a browser attaches no such header to another site's request unless cross-origin access is granted, which it never is. Home's `peers.json` holds each peer's token; Flightdeck warns at start when others can read it (on Unix; on Windows the profile's access list keeps other users out). Home sends a peer only the request's path, body, `Content-Type`, `Accept` and `Last-Event-ID`, never the browser's cookie, and does not relay a sign-in. A peer refusing home's token is shown as home's failure (502), so the page does not ask for its own token again.
- **Cross-site requests:** besides the cookie's `SameSite`, every POST needs an `Origin` equal to the server's own and a JSON body, which a form or a simple cross-site request cannot send; no cross-origin access is ever granted.
- **DNS rebinding:** a request whose `Host` is not one of the server's own addresses, or a name given with `--allow-host`, is refused (421), so a hostile name resolving to 127.0.0.1 reaches nothing.
- **Injection and exfiltration through the transcript:** the model's text, tool output and file contents are untrusted. They are shown as text only, never as HTML. The page's Content Security Policy allows only its own script and styles and no remote images, fonts or connections, so text that looks like markup cannot run, and nothing can be smuggled out through an image's URL. The agent's messages are rendered as Markdown by the page's own `markdown.js`, which makes elements with `createElement` and fills them with `textContent`, never parsing HTML: HTML in a message shows as written. A link opens only for `http`, `https` and `mailto`, in a new tab without a referrer, and its target is shown beside its text whenever they differ, so a link cannot pass for another; other targets (`javascript:`, relative paths) stay text. An image is never loaded: it shows as a link named `image: ` and its description, with its target. Thinking, tool input and output, `!` commands' output and the user's own messages stay plain text; a compaction's summary, the model's text, is Markdown. `/export`'s web page, which holds the transcript, is never opened in the page's origin: the agent writes it into a directory only the user can read (a new random name under the system's temporary directory), Flightdeck reads it back and removes the directory, and the page hands it to the browser as a download. A sign-in's page (ACP's URL-mode elicitation, which Scramjet sends only from `authenticate`, for a sign-in the user started) is a link opened only for `http` and `https`, in a new tab without opener or referrer, its address shown under it; the page never navigates to it on its own, and its code is text.
- **`!` commands:** the message box runs a command typed after `!` in the session's project, as Scramjet's own screen does, with no approval asked: the token's holder already controls the agent and answers its approvals.
- **Approvals on a small screen:** the dialog shows what the call does (its title, its whole input, where it runs) above the choices. It never gives the focus to Allow, so a stray Enter answers nothing; "Later" puts it aside without answering, and the menu counts what waits.
- **Secrets in what is shown:** `scramjet acp` puts no credential, token or auth header in its output (its RPC.md, section 10), and Flightdeck adds none. Flightdeck logs only its own starts and the agent's exits, never the conversation. An API key typed in `/login`'s field goes once, in the request's body, to the machine's agent (through home's relay for another machine, which keeps nothing), which saves it in Scramjet's `auth.json`; the page clears the field, holds no copy, and only ever shows where a provider's key comes from.
- **Notifications:** off until turned on in a browser, which then asks its own permission. Only while the page is out of sight, each says which session finished, stopped or waits for an approval or an answer, never the agent's words or a tool's input, since a phone's lock screen shows them to whoever holds it. They come from a service worker (`/sw.js`, the only way Android lets a page show one) that has no fetch handler: it sees no request, holds nothing, and only shows a notification and, when one is pressed, brings the page back to its session. Turned off, it is unregistered.
- **Not covered:** a device that already holds the cookie (sign out by changing the token), another program running as the same user (it can read the token file, as it could read Scramjet's credentials), and a LAN served over plain HTTP.
