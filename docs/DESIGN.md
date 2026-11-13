# Flightdeck's design

Decided 2026-11-13 by the agent developing it, to be shown to the author at a steer. Each choice gives its reasons and what was turned down, so it can be revisited.

## What it is

A browser dashboard for Scramjet agents on several machines. It shows and drives the sessions it starts (prompts, the stream, approvals, questions, next steps, models) and reopens saved ones. It depends only on the Agent Client Protocol as `scramjet acp` speaks it (ACP v1 with Scramjet's `_io.github.leanandmean.scramjet` extensions, documented in Scramjet's `docs/RPC.md`), never on Scramjet's code. Sessions started in a terminal are not shown while they run.

## Where it runs

**Each machine that runs Scramjet runs `flightdeck`**, one program holding one `scramjet acp` process and serving the page and its API. It listens on `127.0.0.1:7717` unless told otherwise.

**Reaching it from a phone or another computer:** [Tailscale Serve](https://tailscale.com/kb/1312/serve) on that machine (`tailscale serve --bg 7717`) gives an HTTPS address on the tailnet (`https://<machine>.<tailnet>.ts.net`) while Flightdeck stays bound to loopback; start it with `--allow-host <machine>.<tailnet>.ts.net`. Only the tailnet's devices, as its access rules allow, reach it, over WireGuard, with a certificate the phone trusts. Without Tailscale, an SSH tunnel (`ssh -L 7717:127.0.0.1:7717 machine`) does the same from a computer. `--listen 0.0.0.0:7717` serves a LAN over plain HTTP; it works, with a warning, but sends the token in the clear.

**Several machines:** one Flightdeck is the browser's ("home"); its `~/.config/flightdeck/peers.json` lists the others (a name, a URL reachable from home, and that machine's token) and it relays the same API to them under `/m/<name>/api/`, the token sent as a bearer header, one connection per request (an event stream keeps its own). The browser talks to home only: one origin, one sign-in, and the other machines' tokens rest on home's disk, never in the browser. A peer's URL is `https://` through its Tailscale Serve name (its certificate checked against the system's roots) or `http://` to a peer listening where home reaches it, such as a tailnet address; over a LAN that is plain HTTP, as above. The page shows one machine at a time, chosen in its header: another machine's permission requests and questions wait until it is shown, and a machine that cannot be reached says why and is tried again every few seconds. Home relays only to the peers it lists, not through them to theirs.

Turned down:
- *The page talking to each machine directly:* each machine's origin would need cross-origin access opened, and the browser would hold every machine's token where any script injected into the page could read it.
- *A static page hosted elsewhere (GitHub Pages):* a third party's origin, tokens in browser storage, and an HTTPS page cannot reach machines on plain HTTP.
- *A central service:* something to run and secure for no gain over home relaying, and the transcripts would leave the user's machines.
- *`ssh host scramjet acp` from home:* no program on the other machine, but its sessions would die with the SSH connection or with home.

## Stack

- **Rust, with axum and tokio:** one static program per platform, as Scramjet ships, so it runs where Scramjet runs (Linux, macOS, Windows, the Raspberry Pi) with nothing to install; its crates build offline from the cache.
- **Server-sent events for the stream, POST for the rest,** not WebSockets: nothing more to depend on, the browser's `EventSource` reconnects on its own and sends the last event's number, which is just what catching up needs, and proxies such as Tailscale Serve pass it unchanged.
- **Plain HTML, CSS and JavaScript,** embedded in the program: no build step, no framework, no third-party script.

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
- **Injection and exfiltration through the transcript:** the model's text, tool output and file contents are untrusted. They are shown as text only, never as HTML. The page's Content Security Policy allows only its own script and styles and no remote images, fonts or connections, so text that looks like markup cannot run, and nothing can be smuggled out through an image's URL. The agent's messages are rendered as Markdown by the page's own `markdown.js`, which makes elements with `createElement` and fills them with `textContent`, never parsing HTML: HTML in a message shows as written. A link opens only for `http`, `https` and `mailto`, in a new tab without a referrer, and its target is shown beside its text whenever they differ, so a link cannot pass for another; other targets (`javascript:`, relative paths) stay text. An image is never loaded: it shows as a link named `image: ` and its description, with its target. Thinking, tool input and output, `!` commands' output and the user's own messages stay plain text; a compaction's summary, the model's text, is Markdown.
- **`!` commands:** the message box runs a command typed after `!` in the session's project, as Scramjet's own screen does, with no approval asked: the token's holder already controls the agent and answers its approvals.
- **Approvals on a small screen:** the dialog shows what the call does (its title, its whole input, where it runs) above the choices. It never gives the focus to Allow, so a stray Enter answers nothing; "Later" puts it aside without answering, and the menu counts what waits.
- **Secrets in what is shown:** `scramjet acp` puts no credential, token or auth header in its output (its RPC.md, section 10), and Flightdeck adds none. Flightdeck logs only its own starts and the agent's exits, never the conversation.
- **Not covered:** a device that already holds the cookie (sign out by changing the token), another program running as the same user (it can read the token file, as it could read Scramjet's credentials), and a LAN served over plain HTTP.
