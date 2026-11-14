# Developing Flightdeck

Flightdeck is a browser dashboard for Scramjet agents: `README.md` is for its users, `docs/DESIGN.md` holds its decisions and threat model, this file is for agents working here.

## Boundaries

- It depends only on the protocol `scramjet acp` speaks (ACP v1 and Scramjet's extensions, Scramjet's `docs/RPC.md`), never on Scramjet's code. What it finds missing in `scramjet acp` is fixed in Scramjet.
- Until the author says otherwise it runs bound to `127.0.0.1`, or in scratch containers; no remote and no push without the author's ask.
- The page shows everything the agent sends as text (`textContent`), never as HTML, and its Content Security Policy stays as strict as `src/web.rs` has it. A change to the checks in `guard`, the cookie or the token file is a change to the threat model: update `docs/DESIGN.md` with it.
- No credentials, tokens or private details in the repository, its commits or its logs.

## Checks

Before committing: `cargo fmt --check`, `cargo clippy --offline --all-targets -- -D warnings`, `cargo test --offline`, and for a change to the page or the relay, the browser journey on a release build of Scramjet:

```sh
cargo build --offline
uv run --offline --no-project --with playwright python scripts/try.py --scramjet PATH browser
```

For a change to `web/markdown.js`, `scripts/try.py markdown` renders its cases (`MARKDOWN` in that script) in Chromium alone, with no server; add a case with each fix. `FLIGHTDECK_CHROMIUM` points it at a Chromium of your own when Playwright's is not downloaded. Read its screenshots, then delete the scratch directory it prints. Extend the journey when a feature is added. After a change to `web/app.css`, run it again with `--dark` and look at both schemes. Under WSL with mirrored networking, `--windows-peer PATH/scramjet.exe` plays the other machine on Windows (after `scripts/build-windows.sh --release`, and Scramjet's own MinGW build); run it after a change to the relay or to code under a `cfg`.

## Versioning

SemVer, from 0.1.0. Each change adds a line under `## Unreleased` in `CHANGELOG.md` (newest first; `### Added`, `### Changed`, `### Fixed`). A change to the program bumps `version` in `Cargo.toml` in the commit that finishes it, which renames that section `## X.Y.Z — YYYY-MM-DD` with a new empty `## Unreleased` above it: minor for a feature or changed behavior, patch for a fix. Tags and releases when the author asks.

## License

Apache License 2.0.
