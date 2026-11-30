mod agent;
mod highlight;
mod paths;
mod peers;
mod place;
mod pull;
mod update;
mod web;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

const USAGE: &str = "\
flightdeck: a browser dashboard for Scramjet, over ACP

Usage:
  flightdeck [options] [-- scramjet acp options]
  flightdeck token        print this machine's token
  flightdeck update       replace this program with the newest release

Options:
  --listen ADDR      the address to serve on (default 127.0.0.1:7717)
  --allow-host NAME  also answer to this Host, such as a Tailscale name (repeatable)
  --scramjet PATH    the scramjet program (default: scramjet on PATH)
  --project DIR      the directory a new session starts in (default: the current one)
  -h, --help         this help
  -V, --version      the version

Options after `--` go to `scramjet acp`, e.g. `-- --ask --sandbox workspace-write`.

Other machines' Flightdecks are listed in ~/.config/flightdeck/peers.json, which only you
should read: {\"peers\": [{\"name\": \"laptop\", \"url\": \"http://HOST:7717\", \"token\": \"…\"}]}.
The page then offers them, and this Flightdeck relays to each with its token.
";

struct Options {
    listen: SocketAddr,
    hosts: Vec<String>,
    scramjet: String,
    project: String,
    acp: Vec<String>,
}

fn options(mut arguments: impl Iterator<Item = String>) -> Result<Options, String> {
    let current =
        std::env::current_dir().map_err(|error| format!("No current directory: {error}"))?;
    let mut options = Options {
        listen: SocketAddr::from(([127, 0, 0, 1], 7717)),
        hosts: Vec::new(),
        scramjet: "scramjet".into(),
        project: current.display().to_string(),
        acp: Vec::new(),
    };
    while let Some(argument) = arguments.next() {
        let mut value = |name: &str| arguments.next().ok_or(format!("{name} needs a value"));
        match argument.as_str() {
            "--listen" => {
                let given = value("--listen")?;
                options.listen = given
                    .parse()
                    .map_err(|_| format!("Not an address: {given}"))?;
            }
            "--allow-host" => options
                .hosts
                .push(value("--allow-host")?.to_ascii_lowercase()),
            "--scramjet" => options.scramjet = value("--scramjet")?,
            "--project" => options.project = value("--project")?,
            "--" => options.acp.extend(arguments.by_ref()),
            other => return Err(format!("Unknown option {other}; see --help")),
        }
    }
    Ok(options)
}

fn config_dir() -> Option<PathBuf> {
    let xdg = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from);
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    Some(
        xdg.or_else(|| home.map(|home| PathBuf::from(home).join(".config")))?
            .join("flightdeck"),
    )
}

/// Where the daily check keeps what it found.
fn state_dir() -> Option<PathBuf> {
    let xdg = std::env::var_os("XDG_STATE_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from);
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    Some(
        xdg.or_else(|| home.map(|home| PathBuf::from(home).join(".local/state")))?
            .join("flightdeck"),
    )
}

/// This machine's token: read from its file, or made and written there, readable only by the
/// user.
fn token() -> Result<String, String> {
    let dir = config_dir().ok_or("No home directory for the token")?;
    let path = dir.join("token");
    if let Ok(token) = std::fs::read_to_string(&path) {
        let token = token.trim().to_owned();
        if token.len() >= 32 {
            return Ok(token);
        }
    }
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|error| format!("No randomness: {error}"))?;
    let token: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    std::fs::create_dir_all(&dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let written = open
        .open(&path)
        .and_then(|mut file| std::io::Write::write_all(&mut file, format!("{token}\n").as_bytes()));
    written.map_err(|error| format!("{}: {error}", path.display()))?;
    Ok(token)
}

fn machine() -> String {
    let named = std::env::var("HOSTNAME")
        .ok()
        .or_else(|| std::env::var("COMPUTERNAME").ok());
    let read = || std::fs::read_to_string("/etc/hostname").ok();
    named
        .or_else(read)
        .map(|name| name.trim().to_owned())
        .unwrap_or_else(|| "this machine".into())
}

/// The `Host` values a browser sends for `listen`: its address, and `localhost` for a loopback
/// one.
fn own_hosts(listen: SocketAddr) -> Vec<String> {
    let port = listen.port();
    let mut hosts = vec![listen.to_string()];
    if listen.ip().is_loopback() {
        hosts.extend([
            format!("localhost:{port}"),
            format!("127.0.0.1:{port}"),
            format!("[::1]:{port}"),
        ]);
    }
    hosts
}

#[tokio::main]
async fn main() {
    let mut arguments = std::env::args().skip(1).peekable();
    if let Some(command @ ("token" | "update")) = std::env::args().nth(1).as_deref() {
        match std::env::args().nth(2).as_deref() {
            None => {}
            Some("-h" | "--help") => return print!("{USAGE}"),
            Some(extra) => fail(&format!("{command} takes no options, not {extra}")),
        }
    }
    match arguments.peek().map(String::as_str) {
        Some("-h" | "--help") => return print!("{USAGE}"),
        Some("-V" | "--version") => return println!("flightdeck {}", env!("CARGO_PKG_VERSION")),
        Some("token") => {
            return match token() {
                Ok(token) => println!("{token}"),
                Err(error) => fail(&error),
            };
        }
        Some("update") => {
            return match update::update_self().await {
                Ok(said) => println!("{said}"),
                Err(error) => fail(&error),
            };
        }
        _ => {}
    }
    let options = options(arguments).unwrap_or_else(|error| fail(&error));
    let token = token().unwrap_or_else(|error| fail(&error));
    let listener = (tokio::net::TcpListener::bind(options.listen).await)
        .unwrap_or_else(|error| fail(&format!("{}: {error}", options.listen)));
    let listen = listener.local_addr().unwrap_or(options.listen);
    let mut hosts = own_hosts(listen);
    for name in &options.hosts {
        hosts.push(name.clone());
        if !name.contains(':') {
            hosts.push(format!("{name}:{}", listen.port()));
        }
    }
    if !listen.ip().is_loopback() {
        eprintln!("flightdeck: listening on {listen}, beyond this machine, over plain HTTP");
    }
    let peers = config_dir().map(|dir| dir.join("peers.json"));
    let peers = peers.map_or(Ok(peers::Peers::none()), |path| peers::Peers::read(&path));
    let peers = peers.unwrap_or_else(|error| fail(&error));
    let latest = update::Latest::default();
    if let Some(dir) = state_dir() {
        let file = dir.join("version.json");
        tokio::spawn(update::daily(latest.clone(), file, update::releases()));
    }
    let app = Arc::new(web::App {
        agent: agent::Agent::new(options.scramjet, options.acp),
        token,
        hosts,
        machine: machine(),
        project: options.project,
        peers,
        pulls: pull::Pulls::new(),
        latest,
    });
    eprintln!(
        "flightdeck {}: http://{listen}/ (sign in with `flightdeck token`)",
        env!("CARGO_PKG_VERSION")
    );
    let served = axum::serve(listener, web::router(app)).with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    });
    if let Err(error) = served.await {
        fail(&error.to_string());
    }
}

fn fail(message: &str) -> ! {
    eprintln!("flightdeck: {message}");
    std::process::exit(1)
}
