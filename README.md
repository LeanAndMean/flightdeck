# Flightdeck

A browser dashboard for [Scramjet](https://github.com/LeanAndMean/scramjet) agents, from a phone or a desktop. It starts `scramjet acp` on the machine it runs on and lets you start and reopen sessions, send prompts and commands, follow the stream, and answer the agent's approvals, questions and next steps.

**Status:** 0.2.0, tried only in headless Chromium against a scripted model, with two Flightdecks on one machine standing in for two machines.

## Use

```sh
cargo build --release
target/release/flightdeck --project ~/repos/myproject -- --ask
target/release/flightdeck token     # paste it into the page once
```

Open `http://127.0.0.1:7717/`. Options after `--` go to `scramjet acp` (`--ask` asks before each tool call, `--sandbox workspace-write` confines commands). `flightdeck --help` lists the rest.

From a phone, over [Tailscale](https://tailscale.com): `tailscale serve --bg 7717` on that machine, then start Flightdeck with `--allow-host <machine>.<tailnet>.ts.net` and open `https://<machine>.<tailnet>.ts.net/`. Why this, and what keeps the token safe: [docs/DESIGN.md](docs/DESIGN.md).

Several machines from one page: run Flightdeck on each, and on the one your browser opens ("home") list the others in `~/.config/flightdeck/peers.json` (`chmod 600`: it holds their tokens):

```json
{"peers": [{"name": "laptop", "url": "https://laptop.tailnet.ts.net", "token": "…"}]}
```

Each token is what `flightdeck token` prints on that machine, and each URL one home reaches (a peer behind Tailscale Serve is started with `--allow-host` its name). The page's header then chooses the machine.

## Try it without a model

`scripts/try.py` runs Flightdeck in a scratch home with a scripted model. `serve` prints the address and token and waits; `browser` drives headless Chromium through a journey and saves screenshots:

```sh
cargo build
uv run --no-project --with playwright python scripts/try.py --scramjet "$(which scramjet)" browser
```

## License

Apache License 2.0.
