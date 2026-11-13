# Flightdeck

A browser dashboard for [Scramjet](https://github.com/LeanAndMean/scramjet) agents, from a phone or a desktop. It starts `scramjet acp` on the machine it runs on and lets you start and reopen sessions, send prompts, follow the stream, and answer the agent's approvals, questions and next steps.

**Status:** 0.1.0, a first working version on one machine, tried only in headless Chromium against a scripted model. Several machines from one page come next ([design](docs/DESIGN.md#where-it-runs)).

## Use

```sh
cargo build --release
target/release/flightdeck --project ~/repos/myproject -- --ask
target/release/flightdeck token     # paste it into the page once
```

Open `http://127.0.0.1:7717/`. Options after `--` go to `scramjet acp` (`--ask` asks before each tool call, `--sandbox workspace-write` confines commands). `flightdeck --help` lists the rest.

From a phone, over [Tailscale](https://tailscale.com): `tailscale serve --bg 7717` on that machine, then start Flightdeck with `--allow-host <machine>.<tailnet>.ts.net` and open `https://<machine>.<tailnet>.ts.net/`. Why this, and what keeps the token safe: [docs/DESIGN.md](docs/DESIGN.md).

## Try it without a model

`scripts/try.py` runs Flightdeck in a scratch home with a scripted model. `serve` prints the address and token and waits; `browser` drives headless Chromium through a journey and saves screenshots:

```sh
cargo build
uv run --no-project --with playwright python scripts/try.py --scramjet "$(which scramjet)" browser
```

## License

Apache License 2.0.
