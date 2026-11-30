//! Other machines' Flightdecks, listed in `peers.json`, which this one relays the page's API to
//! with each one's token as a bearer header.

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Method, Request, Response, header};
use hyper::body::Incoming;
use hyper_util::rt::TokioIo;
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;

const CONNECT: Duration = Duration::from_secs(10);

pub struct Peer {
    pub name: String,
    https: bool,
    host: String,
    port: u16,
    /// What goes in `Host`: the URL's host, and its port when one was given.
    authority: String,
    /// A path the peer is served under, without the trailing `/`; usually empty.
    prefix: String,
    token: String,
}

pub struct Peers {
    pub list: Vec<Peer>,
    tls: Option<tokio_rustls::TlsConnector>,
}

impl Peers {
    pub fn none() -> Peers {
        Peers {
            list: Vec::new(),
            tls: None,
        }
    }

    /// Reads `{"peers": [{"name", "url", "token"}, …]}`; no file is no peers.
    pub fn read(path: &Path) -> Result<Peers, String> {
        let text = match std::fs::read_to_string(path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Peers::none());
            }
            Err(error) => return Err(format!("{}: {error}", path.display())),
        };
        #[cfg(unix)]
        if let Ok(meta) = std::fs::metadata(path) {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o077 != 0 {
                eprintln!(
                    "flightdeck: {} holds tokens but others can read it: chmod 600 it",
                    path.display()
                );
            }
        }
        let wrong = |what: String| format!("{}: {what}", path.display());
        let value: Value = serde_json::from_str(&text).map_err(|error| wrong(error.to_string()))?;
        let entries = value["peers"].as_array().cloned().unwrap_or_default();
        let mut list: Vec<Peer> = Vec::new();
        for entry in entries {
            let field = |key: &str| {
                entry[key]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| wrong(format!("each peer needs a string \"{key}\"")))
            };
            let (name, url, token) = (field("name")?, field("url")?, field("token")?);
            let named = |c: char| c.is_ascii_alphanumeric() || "._-".contains(c);
            if name.is_empty() || !name.chars().all(named) {
                return Err(wrong(format!(
                    "a peer's name is letters, digits, '.', '_' and '-': {name:?}"
                )));
            }
            if list.iter().any(|peer| peer.name == name) {
                return Err(wrong(format!("two peers are named {name}")));
            }
            list.push(peer(name, &url, token.trim().to_owned()).map_err(wrong)?);
        }
        let tls = list.iter().any(|peer| peer.https).then(tls).transpose()?;
        Ok(Peers { list, tls })
    }

    pub fn get(&self, name: &str) -> Option<&Peer> {
        self.list.iter().find(|peer| peer.name == name)
    }

    /// Sends the page's request on to `peer` as `path` (from `/api/`, with its query), its own
    /// cookie and origin left out and the peer's token put in.
    pub async fn send(
        &self,
        peer: &Peer,
        method: Method,
        path: &str,
        headers: &HeaderMap,
        body: Body,
    ) -> Result<Response<Incoming>, String> {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("{}{path}", peer.prefix))
            .header(header::HOST, &peer.authority);
        for name in [
            header::CONTENT_TYPE,
            header::ACCEPT,
            "last-event-id".parse().unwrap(),
        ] {
            if let Some(value) = headers.get(&name) {
                request = request.header(name, value);
            }
        }
        let bearer = HeaderValue::from_str(&format!("Bearer {}", peer.token))
            .map_err(|_| format!("The token for {} is not a header's text", peer.name))?;
        let request = (request.header(header::AUTHORIZATION, bearer).body(body))
            .map_err(|error| error.to_string())?;
        let address = (peer.host.trim_matches(['[', ']']), peer.port);
        let stream = tokio::time::timeout(CONNECT, TcpStream::connect(address)).await;
        let stream = match stream {
            Ok(Ok(stream)) => stream,
            Ok(Err(error)) => return Err(format!("{}: {error}", peer.authority)),
            Err(_) => return Err(format!("{}: no answer in 10 s", peer.authority)),
        };
        match &self.tls {
            Some(tls) if peer.https => {
                let host = peer.host.trim_matches(['[', ']']).to_owned();
                let name = rustls::pki_types::ServerName::try_from(host)
                    .map_err(|error| error.to_string())?;
                let stream = (tls.connect(name, stream).await)
                    .map_err(|error| format!("{}: {error}", peer.authority))?;
                exchange(stream, request).await
            }
            _ => exchange(stream, request).await,
        }
    }
}

/// One request on a connection of its own, kept open while the answer's body is read.
pub async fn exchange<S>(stream: S, request: Request<Body>) -> Result<Response<Incoming>, String>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|error| error.to_string())?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    (sender.send_request(request).await).map_err(|error| error.to_string())
}

fn peer(name: String, url: &str, token: String) -> Result<Peer, String> {
    let bad = || format!("{name}'s url is not http://HOST[:PORT] or https://…: {url}");
    let (https, rest) = if let Some(rest) = url.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = url.strip_prefix("http://") {
        (false, rest)
    } else {
        return Err(bad());
    };
    let (authority, prefix) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let (host, port) = match authority.rfind(':') {
        Some(colon) if !authority[colon..].contains(']') => {
            let port = authority[colon + 1..].parse().map_err(|_| bad())?;
            (&authority[..colon], port)
        }
        _ => (authority, if https { 443 } else { 80 }),
    };
    if host.is_empty() || authority.contains('@') || prefix.contains(['?', '#']) {
        return Err(bad());
    }
    if token.len() < 32 {
        return Err(format!("{name}'s token is shorter than a Flightdeck token"));
    }
    Ok(Peer {
        name,
        https,
        host: host.to_ascii_lowercase(),
        port,
        authority: authority.to_ascii_lowercase(),
        prefix: prefix.trim_end_matches('/').to_owned(),
        token,
    })
}

pub fn tls() -> Result<tokio_rustls::TlsConnector, String> {
    let mut roots = rustls::RootCertStore::empty();
    for certificate in rustls_native_certs::load_native_certs().certs {
        let _ = roots.add(certificate);
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(tokio_rustls::TlsConnector::from(Arc::new(config)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn urls_read_as_host_port_and_prefix() {
        let read = |url: &str| peer("p".into(), url, TOKEN.into());
        let p = read("http://127.0.0.1:7718").unwrap();
        assert_eq!(
            (p.https, p.host.as_str(), p.port),
            (false, "127.0.0.1", 7718)
        );
        let p = read("https://Box.tail.ts.net/").unwrap();
        assert_eq!(
            (p.https, p.port, p.authority.as_str()),
            (true, 443, "box.tail.ts.net")
        );
        assert_eq!(p.prefix, "");
        let p = read("http://[::1]:9/deck/").unwrap();
        assert_eq!(
            (p.host.as_str(), p.port, p.prefix.as_str()),
            ("[::1]", 9, "/deck")
        );
        assert_eq!(read("http://[::1]").unwrap().port, 80);
        for wrong in [
            "ftp://x",
            "http://",
            "http://x:port",
            "http://u@x",
            "http://x/?a",
        ] {
            assert!(read(wrong).is_err(), "{wrong}");
        }
        assert!(peer("p".into(), "http://x", "short".into()).is_err());
    }

    #[tokio::test]
    async fn an_https_peer_checks_its_certificate() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::AsyncWriteExt;
            let (mut plain, _) = listener.accept().await.unwrap();
            let _ = plain.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await;
        });
        let peers = Peers {
            list: vec![
                peer(
                    "p".into(),
                    &format!("https://localhost:{}", address.port()),
                    TOKEN.into(),
                )
                .unwrap(),
            ],
            tls: Some(tls().unwrap()),
        };
        let sent = peers
            .send(
                &peers.list[0],
                Method::GET,
                "/api/state",
                &HeaderMap::new(),
                Body::empty(),
            )
            .await;
        assert!(
            sent.err()
                .unwrap()
                .starts_with(&format!("localhost:{}: ", address.port()))
        );
    }

    #[test]
    fn the_file_names_each_peer_once() {
        let dir = std::env::temp_dir().join(format!("flightdeck-peers-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("peers.json");
        assert!(Peers::read(&path).unwrap().list.is_empty());
        let entry =
            |name: &str| format!(r#"{{"name":"{name}","url":"http://x:1","token":"{TOKEN}"}}"#);
        let write = |entries: &[String]| {
            std::fs::write(&path, format!(r#"{{"peers":[{}]}}"#, entries.join(","))).unwrap()
        };
        write(&[entry("wsl"), entry("win")]);
        let peers = Peers::read(&path).unwrap();
        assert!(peers.get("win").is_some() && peers.get("mac").is_none());
        write(&[entry("wsl"), entry("wsl")]);
        assert!(Peers::read(&path).err().unwrap().contains("two peers"));
        write(&[entry("a/b")]);
        assert!(Peers::read(&path).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
