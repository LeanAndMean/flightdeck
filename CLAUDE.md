# Developing Flightdeck

Flightdeck is a browser dashboard for Scramjet agents on several machines, in two layers: a session's view, which should be Scramjet's full screen as faithfully as a page allows, and the shell around it, Flightdeck's own design for getting between running sessions on every machine, seeing what waits for the user, starting work, and what the terminal has no counterpart for. `README.md` is the front page for new users (what it is, its security up front, a truthful status, install and first steps, a short section per feature); `docs/DESIGN.md` holds its decisions and threat model. Development runs through `/darkstar:develop [focus]`, with `/darkstar:steer` to review direction with the user and `/darkstar:review` for risky changes.

## Source of truth

- **The session view:** Scramjet's full screen, as `~/repos/scramjet-rs` renders it and as the running program shows it. Read-only: study it, never edit it (2026-11-19).
- **The protocol:** what `scramjet acp` speaks (ACP v1 and Scramjet's extensions), as Scramjet's `docs/RPC.md` documents it. Flightdeck depends on that protocol only, never on Scramjet's code.

## Checks

Before committing: `cargo fmt --check`, `cargo clippy --offline --all-targets -- -D warnings`, `cargo test --offline`, `cargo deny --offline check licenses` and `python3 scripts/third-party-notices.py --check` when a dependency or `Cargo.lock` changes (without `--check` it rewrites `THIRD_PARTY_NOTICES` and names each newly locked package: read its entry for embedded notices), and for a change to the page or the relay, the browser journey on a release build of Scramjet:

```sh
cargo build --offline
uv run --offline --no-project --with playwright python scripts/try.py --scramjet PATH browser
```

After a change to `web/app.css`, run it again with `--dark`. After a change to the relay or to code under a `cfg`, run it with `--windows-peer` (below).

## Verification

`scripts/try.py browser` plays a journey in headless Chromium against a scripted model and saves screenshots: read them, at a phone's and a desktop's size, in both schemes after a change to the look. Extend the journey when a feature is added. `scripts/try.py serve` prints an address and token for trying the page by hand. For a change to `web/markdown.js`, `scripts/try.py markdown` renders its cases (`MARKDOWN` in that script) in Chromium alone, with no server; add a case with each fix. `FLIGHTDECK_CHROMIUM` points it at a Chromium of your own when Playwright's is not downloaded. Under WSL with mirrored networking, `--windows-peer PATH/scramjet.exe` plays the other machine on Windows (after `scripts/build-windows.sh --release`, and Scramjet's own MinGW build). Compare the session view with Scramjet's full screen side by side when changing it. `scripts/screens.py` retakes the README's screenshots (`docs/screens/`) after a change to the look.

## Authorization

- No edits to `~/repos/scramjet-rs` (2026-11-19). A capability `scramjet acp` lacks goes under "Needs Scramjet" in `docs/TASKS.md` and is raised at a steer; Flightdeck builds around it meanwhile.
- The journey uses the scripted model only; a run against a real model needs the user's ask (2026-11-19).

## Safety

- Until the author says otherwise it runs bound to `127.0.0.1`, or in scratch containers.
- The page shows everything the agent sends as text (`textContent`), never as HTML, and its Content Security Policy stays as strict as `src/web.rs` has it. A change to the checks in `guard`, the cookie or the token file is a change to the threat model: update `docs/DESIGN.md` with it.
- No credentials, tokens or private details in the repository, its commits or its logs. Private facts, if any arise, go in an untracked `CLAUDE.local.md`, never in a tracked file or a commit message.

## Workflow

- **Versioning:** SemVer, from 0.1.0, one version in `Cargo.toml`. A change to the program bumps it in the commit that finishes it, its subject `Flightdeck X.Y.Z: <what changed>`: minor for a feature or changed behavior, patch for a fix. From 1.0.0 (the author, 2026-12-03), a break of what `docs/DESIGN.md`'s "Stable from 1.0.0" promises is a major version.
- **Feature freeze** (the author, 2026-12-03, until 1.0.0 is released): only fixes, and keeping up with a newer Scramjet's screen or `scramjet acp`; no new features.
- **Changelog:** each change adds a line under `## Unreleased` in `CHANGELOG.md` (newest first; `### Added`, `### Changed`, `### Fixed`); the finishing commit renames that section `## X.Y.Z — <title>`, the title a few words on what the version changed (it becomes the release's title; Scramjet's form, no date, from 0.103.3 on, earlier headings left as written; the author, 2026-11-30), with a new empty `## Unreleased` above it.
- **Releases:** GitHub prereleases, titled `Flightdeck X.Y.Z (alpha) — <title>`, until 1.0.0, the first stable release (the author, 2026-12-03), from which they are full releases titled `Flightdeck X.Y.Z — <title>`, published by `.github/workflows/release.yml` when a `vX.Y.Z` tag equal to `Cargo.toml`'s version is pushed (the author's leave to build that CI, 2026-11-29). Tags, releases and the workflow's hand-run rehearsals only when the author asks. For the first release (the author, 2026-11-30): a develop run may push `master` and run the rehearsal (`gh workflow run release.yml --ref master`) and watch it; pushing a tag still needs the author's yes in that session, after a passing rehearsal. For the install scripts (the author, 2026-11-30): a develop run may also push a `vX.Y.Z` tag and publish a release if the work needs one, after a passing rehearsal. For the second release (the author, 2026-11-30, once): a develop run may push `master`, run the rehearsal and push the tag without asking, after the checks `docs/TASKS.md`'s Current focus lists; later releases need the author's ask again. For the real-use prerelease (the author, 2026-12-05, once): once Stage 7's catch-up with Scramjet 2.486.0 is committed with the checks `docs/TASKS.md`'s Current focus lists passing, a develop run may push `master`, run the rehearsal and push its tag (a prerelease, below 1.0.0) without asking; 1.0.0's tag still needs the author's ask.
- **Remote:** `origin`, `LeanAndMean/flightdeck` on GitHub (the author, 2026-11-25), public since 2026-11-30 (the author): everything tracked, its history and its issues are published; no push without the author's ask (the second release's leave above is one).
- **Dependencies:** licenses compatible with Apache-2.0 only, as `deny.toml` lists them; `cargo deny --offline check licenses` enforces it (2026-11-19).
- **Cleanup:** delete the `flightdeck-try-*` scratch directories `scripts/try.py` prints once their screenshots are read; `cargo clean` only when `target/` passes about 5 GB, so offline rebuilds stay quick (2026-11-19).

## License

Apache License 2.0.
