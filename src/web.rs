//! The HTTP side: the page, the API, and the checks every request passes.

use crate::agent::{Agent, Event, META};
use crate::peers::Peers;
use crate::place::place;
use crate::pull::{Open, Pulls};
use axum::Router;
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::sse::{Event as Sse, KeepAlive};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, response::sse::Sse as SseResponse};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc};

const COOKIE: &str = "flightdeck";
/// A prompt's images come base64 in its request; the page fits each to about 1.5 MB.
const PROMPT_BYTES: usize = 16 << 20;
const SECURITY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; \
    connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub struct App {
    pub agent: Arc<Agent>,
    pub token: String,
    /// The `Host` values this server answers to, lowercased: its own addresses and the names
    /// it was given. Anything else is refused, against DNS rebinding.
    pub hosts: Vec<String>,
    pub machine: String,
    pub project: String,
    pub peers: Peers,
    pub pulls: Pulls,
    /// The newest release the daily check found.
    pub latest: crate::update::Latest,
}

/// The page's files, embedded: `index.html` loads the scripts in this order, which share one scope.
const FILES: [(&str, &str, &str); 16] = [
    ("/", include_str!("../web/index.html"), "text/html"),
    ("/app.css", include_str!("../web/app.css"), "text/css"),
    ("/sw.js", include_str!("../web/sw.js"), "text/javascript"),
    (
        "/markdown.js",
        include_str!("../web/markdown.js"),
        "text/javascript",
    ),
    (
        "/base.js",
        include_str!("../web/base.js"),
        "text/javascript",
    ),
    (
        "/places.js",
        include_str!("../web/places.js"),
        "text/javascript",
    ),
    (
        "/conversation.js",
        include_str!("../web/conversation.js"),
        "text/javascript",
    ),
    (
        "/calls.js",
        include_str!("../web/calls.js"),
        "text/javascript",
    ),
    (
        "/rail.js",
        include_str!("../web/rail.js"),
        "text/javascript",
    ),
    (
        "/session.js",
        include_str!("../web/session.js"),
        "text/javascript",
    ),
    (
        "/asks.js",
        include_str!("../web/asks.js"),
        "text/javascript",
    ),
    (
        "/commands.js",
        include_str!("../web/commands.js"),
        "text/javascript",
    ),
    (
        "/reports.js",
        include_str!("../web/reports.js"),
        "text/javascript",
    ),
    (
        "/tree.js",
        include_str!("../web/tree.js"),
        "text/javascript",
    ),
    (
        "/panel.js",
        include_str!("../web/panel.js"),
        "text/javascript",
    ),
    (
        "/prompt.js",
        include_str!("../web/prompt.js"),
        "text/javascript",
    ),
];

pub fn router(app: Arc<App>) -> Router {
    let mut router = Router::new();
    for (path, text, kind) in FILES {
        router = router.route(path, get(move || async move { page(text, kind) }));
    }
    router
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/state", get(state))
        .route("/api/history", get(history))
        .route("/api/stream", get(stream))
        .route(
            "/api/rpc",
            post(rpc).layer(DefaultBodyLimit::max(PROMPT_BYTES)),
        )
        .route("/api/answer", post(answer))
        .route("/api/highlight", post(highlight))
        .route("/api/paths", post(paths))
        .route("/api/changelog", get(changelog))
        .route("/m/{name}/api/{*rest}", get(relay).post(relay))
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

fn page(text: &'static str, kind: &'static str) -> Response {
    let mut response = text.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

fn refused(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error": {"message": message}}))).into_response()
}

/// Every request: a `Host` this server answers to; a POST from this page's own origin, or from
/// another Flightdeck with this one's token as a bearer header; the API, but the login, only
/// with the token. Every response: no framing, no sniffing, no referrer, and the page's sources
/// limited to this server.
async fn guard(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .unwrap_or("");
    let host = host.to_ascii_lowercase();
    if !app.hosts.contains(&host) {
        return refused(
            StatusCode::MISDIRECTED_REQUEST,
            "This server does not answer to that host",
        );
    }
    let bearer = bearer(headers, &app.token);
    if request.method() != Method::GET && !bearer {
        let origin = headers
            .get(header::ORIGIN)
            .and_then(|origin| origin.to_str().ok());
        let own = [format!("http://{host}"), format!("https://{host}")];
        if !origin.is_some_and(|origin| own.iter().any(|own| own == origin)) {
            return refused(
                StatusCode::FORBIDDEN,
                "Requests come only from this server's page",
            );
        }
    }
    let path = request.uri().path().to_owned();
    let api = path.starts_with("/api/") || path.starts_with("/m/");
    if api && path != "/api/login" && !bearer && !signed_in(headers, &app.token) {
        return refused(
            StatusCode::UNAUTHORIZED,
            "Sign in with this machine's token",
        );
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(SECURITY),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    if api {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}

fn signed_in(headers: &HeaderMap, token: &str) -> bool {
    let cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok());
    let mut pairs = cookies
        .flat_map(|cookies| cookies.split(';'))
        .map(str::trim);
    pairs.any(|pair| {
        pair.strip_prefix("flightdeck=")
            .is_some_and(|given| same(given, token))
    })
}

/// A request from another Flightdeck relaying for its page. A browser never sends this header
/// across sites: no cross-origin access is granted.
fn bearer(headers: &HeaderMap, token: &str) -> bool {
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    given
        .and_then(|given| given.strip_prefix("Bearer "))
        .is_some_and(|given| same(given.trim(), token))
}

/// Compares in time that does not depend on where they differ.
fn same(given: &str, token: &str) -> bool {
    let (given, token) = (given.as_bytes(), token.as_bytes());
    let differ = given
        .iter()
        .zip(token)
        .fold(0, |differ, (a, b)| differ | (a ^ b));
    given.len() == token.len() && differ == 0
}

async fn login(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let given = body["token"].as_str().unwrap_or("");
    if !same(given, &app.token) {
        return refused(StatusCode::UNAUTHORIZED, "That is not this machine's token");
    }
    set_cookie(&headers, &app.token, 2_592_000)
}

/// Signs this browser out: its cookie emptied and expired. Other browsers stay signed in.
async fn logout(headers: HeaderMap, Json(_): Json<Value>) -> Response {
    set_cookie(&headers, "", 0)
}

fn set_cookie(headers: &HeaderMap, value: &str, seconds: u32) -> Response {
    let https = (headers
        .get(header::ORIGIN)
        .and_then(|origin| origin.to_str().ok()))
    .is_some_and(|origin| origin.starts_with("https://"));
    let secure = if https { "; Secure" } else { "" };
    let cookie =
        format!("{COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict; Max-Age={seconds}{secure}");
    let mut response = Json(json!({})).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

/// What holds a session followed read-only, as the page gives it: the process, and the ACP client
/// running it if not a terminal (Scramjet 2.247.0's `client`).
fn holder(body: &Value) -> Value {
    json!({"pid": body["pid"], "client": body["client"]})
}

/// The sessions this machine's terminals and other ACP clients hold, which Scramjet lists from
/// 2.244.0.
const LIVE_SESSIONS: &str = "_io.github.leanandmean.scramjet/live_sessions";

async fn state(State(app): State<Arc<App>>) -> Json<Value> {
    let asked = app.agent.request(LIVE_SESSIONS, json!({}));
    let mut terminals = match tokio::time::timeout(Duration::from_secs(3), asked).await {
        Ok(Ok(mut result)) if result["sessions"].is_array() => result["sessions"].take(),
        _ => json!([]),
    };
    let mut state = app.agent.state();
    let cwd_of = |s: &Value| s["cwd"].as_str().unwrap_or_default().to_owned();
    let cwds: Vec<String> = (state["sessions"].as_array().into_iter().flatten())
        .map(cwd_of)
        .collect();
    let held: Vec<String> = (terminals.as_array().into_iter().flatten())
        .map(cwd_of)
        .collect();
    let read = cwds.iter().chain(&held).cloned().collect::<Vec<_>>();
    let places = tokio::task::spawn_blocking(move || read.iter().map(|cwd| place(cwd)).collect());
    let mut places: Vec<(String, Option<String>)> = places.await.unwrap_or_default();
    let held_places = places.split_off(cwds.len().min(places.len()));
    for (terminal, (_, branch)) in terminals
        .as_array_mut()
        .into_iter()
        .flatten()
        .zip(held_places)
    {
        terminal["branch"] = json!(branch);
    }
    if let Some(sessions) = state["sessions"].as_array_mut() {
        let open: Vec<Open> = (sessions.iter().zip(&cwds).zip(&places))
            .map(|((session, cwd), (_, branch))| Open {
                cwd,
                branch: branch.as_deref(),
                ended: session["endedAt"].as_u64(),
            })
            .collect();
        let pulls = app.pulls.read(&open);
        for ((session, (place, branch)), pull) in sessions.iter_mut().zip(&places).zip(pulls) {
            session["place"] = json!(place);
            session["branch"] = json!(branch);
            session["pull"] = json!(pull);
        }
    }
    state["terminals"] = terminals;
    state["machine"] = json!(app.machine);
    let home = std::env::home_dir().filter(|home| home.parent().is_some());
    state["home"] = json!(home.map(|home| home.display().to_string()));
    state["project"] = json!(app.project);
    state["system"] = json!(std::env::consts::OS);
    state["version"] = json!(env!("CARGO_PKG_VERSION"));
    state["update"] = json!(crate::update::newer(&app.latest, env!("CARGO_PKG_VERSION")));
    let peers = app.peers.list.iter().map(|peer| json!({"name": peer.name}));
    state["peers"] = peers.collect();
    Json(state)
}

/// The page's API request for a peer, `/m/NAME/api/…`, sent on to that peer as `/api/…` and its
/// answer streamed back. A peer refusing this machine's token is told as home's failure, not the
/// page's: the page's own sign-in still holds.
async fn relay(
    State(app): State<Arc<App>>,
    Path((name, _)): Path<(String, String)>,
    request: Request,
) -> Response {
    let Some(peer) = app.peers.get(&name) else {
        return refused(StatusCode::NOT_FOUND, "No such machine here");
    };
    let raw = request.uri().path();
    let path = &raw[format!("/m/{name}").len()..];
    if path == "/api/login" || path == "/api/logout" || path.split('/').any(|part| part == "..") {
        return refused(StatusCode::NOT_FOUND, "Not relayed");
    }
    let path = match request.uri().query() {
        Some(query) => format!("{path}?{query}"),
        None => path.to_owned(),
    };
    let (parts, body) = request.into_parts();
    let sent = app
        .peers
        .send(peer, parts.method, &path, &parts.headers, body)
        .await;
    let answer = match sent {
        Ok(answer) => answer,
        Err(error) => {
            let message = format!("Cannot reach {name}: {error}");
            return refused(StatusCode::BAD_GATEWAY, &message);
        }
    };
    let failed = match answer.status() {
        StatusCode::UNAUTHORIZED => Some("refuses the token this machine has for it"),
        StatusCode::MISDIRECTED_REQUEST => {
            Some("does not answer to the host in its URL (start it with --allow-host)")
        }
        StatusCode::FORBIDDEN => Some("refuses this machine's requests"),
        _ => None,
    };
    if let Some(failed) = failed {
        return refused(StatusCode::BAD_GATEWAY, &format!("{name} {failed}"));
    }
    let (parts, body) = answer.into_parts();
    let mut response = Response::new(axum::body::Body::new(body));
    *response.status_mut() = parts.status;
    if let Some(kind) = parts.headers.get(header::CONTENT_TYPE) {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, kind.clone());
    }
    response
}

fn texts(events: &[Arc<Event>]) -> Vec<Value> {
    let parsed = events.iter().map(|event| serde_json::from_str(&event.text));
    parsed.map(|value| value.unwrap_or(Value::Null)).collect()
}

async fn history(
    State(app): State<Arc<App>>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let session = query.get("session").map_or("", String::as_str);
    let (events, complete) = app.agent.history(session);
    Json(json!({"events": texts(&events), "complete": complete}))
}

/// Server-sent events: those held after `Last-Event-ID` (or `since`), then each as it comes; a
/// `reset` first when some after it are no longer held, and last when this stream fell behind.
async fn stream(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let last = headers.get("last-event-id").and_then(|id| id.to_str().ok());
    let since = last.or(query.get("since").map(String::as_str));
    let since: u64 = since.and_then(|since| since.parse().ok()).unwrap_or(0);
    let mut live = app.agent.subscribe();
    let (held, complete) = app.agent.since(since);
    let (sender, mut receiver) = mpsc::channel::<Sse>(64);
    tokio::spawn(async move {
        // Firefox opens an EventSource only once its body starts, not at its headers.
        if sender.send(Sse::default().comment("")).await.is_err() {
            return;
        }
        if !complete
            && sender
                .send(Sse::default().event("reset").data("{}"))
                .await
                .is_err()
        {
            return;
        }
        let mut sent = since;
        for event in held {
            sent = event.seq;
            if sender.send(sse(&event)).await.is_err() {
                return;
            }
        }
        loop {
            match live.recv().await {
                Ok(event) if event.seq <= sent => {}
                Ok(event) => {
                    sent = event.seq;
                    if sender.send(sse(&event)).await.is_err() {
                        return;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    let _ = sender.send(Sse::default().event("reset").data("{}")).await;
                    return;
                }
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    });
    let events = futures_util::stream::poll_fn(move |context| {
        receiver
            .poll_recv(context)
            .map(|event| event.map(Ok::<_, Infallible>))
    });
    SseResponse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
}

fn sse(event: &Event) -> Sse {
    Sse::default().id(event.seq.to_string()).data(&event.text)
}

/// A prompt as pages are shown it and catch up on it: an image's type without its data, which
/// would fill the held events.
fn shown(prompt: &Value) -> Value {
    let blocks = prompt.as_array().map(Vec::as_slice).unwrap_or_default();
    let blocks = blocks.iter().map(|block| match block["type"].as_str() {
        Some("image") => json!({"type": "image", "mimeType": block["mimeType"]}),
        _ => block.clone(),
    });
    Value::Array(blocks.collect())
}

const COMPACT: &str = "_io.github.leanandmean.scramjet/compact";
const NAVIGATE: &str = "_io.github.leanandmean.scramjet/navigate_tree";
const FORK: &str = "_io.github.leanandmean.scramjet/fork";
const BRANCH: &str = "_io.github.leanandmean.scramjet/branch";
const RENAME: &str = "_io.github.leanandmean.scramjet/rename";
const EXPORT: &str = "_io.github.leanandmean.scramjet/export_html";
const WATCH: &str = "_io.github.leanandmean.scramjet/watch";
const UNWATCH: &str = "_io.github.leanandmean.scramjet/unwatch";

/// `/export` with no path: the agent writes the page into a directory of Flightdeck's own, which
/// is read back for the browser to download and removed. `{html: null}` before any conversation.
async fn export_page(agent: &Arc<Agent>, session: &str) -> Result<Value, Value> {
    let failed =
        |error: std::io::Error| json!({"code": -32603, "message": format!("Export: {error}")});
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes)
        .map_err(|error| failed(std::io::Error::other(error.to_string())))?;
    let name: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("flightdeck-export-{name}"));
    #[cfg(unix)]
    let created =
        std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&dir);
    #[cfg(not(unix))]
    let created = std::fs::create_dir(&dir);
    created.map_err(failed)?;
    let path = dir.join("session.html");
    let params = json!({"sessionId": session, "path": path.to_string_lossy()});
    let written = agent.request(EXPORT, params).await;
    let page = match written {
        Ok(result) if result["path"].is_null() => Ok(Value::Null),
        Ok(_) => std::fs::read_to_string(&path)
            .map(Value::String)
            .map_err(failed),
        Err(error) => Err(error),
    };
    let _ = std::fs::remove_dir_all(&dir);
    Ok(json!({"html": page?, "name": format!("scramjet-session-{session}.html")}))
}

/// Shows session `id`'s current branch again from its start, as `session/load` replays it: after
/// a move in its tree or a fork, what the pages show of it is another conversation. As the full
/// screen's, under no banner and followed by what the agent said of it after event `since`
/// (`✓ Forked to new session · MODEL` and where it is saved).
async fn replay(agent: &Arc<Agent>, id: &str, since: u64) -> Result<(), Value> {
    let cwd = agent
        .session(id)
        .map(|session| session.cwd)
        .unwrap_or_default();
    let said = notices(&agent.since(since).0, id);
    agent.publish(
        json!({"kind": "opened", "sessionId": id, "cwd": cwd, "saved": true, "replaced": true}),
        true,
    );
    let params = json!({"sessionId": id, "cwd": cwd, "mcpServers": []});
    let result = agent.request("session/load", params).await?;
    let loaded = json!({"kind": "loaded", "sessionId": id, "configOptions": result["configOptions"],
            "contextFiles": result["_meta"][META]["contextFiles"], "path": result["_meta"][META]["path"]});
    agent.publish(loaded, false);
    for message in said {
        agent.publish(json!({"kind": "acp", "message": message}), false);
    }
    Ok(())
}

/// Renames saved session `id`, opened in `cwd` for it alone and closed again, unseen by the pages;
/// left open if a page opened it meanwhile.
async fn rename_saved(
    agent: &Arc<Agent>,
    id: &str,
    cwd: &str,
    name: &Value,
) -> Result<Value, Value> {
    agent.quiet(id, true);
    let params = json!({"sessionId": id, "cwd": cwd, "mcpServers": []});
    agent.request("session/resume", params).await?;
    let renamed = agent
        .request(RENAME, json!({"sessionId": id, "name": name}))
        .await;
    if agent.is_quiet(id) {
        agent
            .request("session/close", json!({"sessionId": id}))
            .await?;
    }
    renamed
}

/// The notices among `events` that the agent sent for session `id`.
fn notices(events: &[Arc<crate::agent::Event>], id: &str) -> Vec<Value> {
    (events.iter())
        .filter(|event| event.session.as_deref() == Some(id))
        .filter_map(|event| serde_json::from_str::<Value>(&event.text).ok())
        .filter(|event| {
            event["kind"] == "acp"
                && event["message"]["params"]["update"]["sessionUpdate"] == "notice"
        })
        .map(|mut event| event["message"].take())
        .collect()
}

/// A request to the agent. `session/prompt` and `compact` are answered at once and their turn's
/// end comes as a `turn` event, so a browser that sleeps through the turn still learns how it
/// ended.
async fn rpc(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Response {
    let method = body["method"].as_str().unwrap_or("").to_owned();
    let params = body["params"].clone();
    let session = params["sessionId"].as_str().unwrap_or("").to_owned();
    let agent = &app.agent;
    match method.as_str() {
        "" | "initialize" => return refused(StatusCode::BAD_REQUEST, "Not a method for the page"),
        "session/prompt" | COMPACT => {
            let Some(known) = agent.session(&session) else {
                return refused(StatusCode::BAD_REQUEST, "That session is not open here");
            };
            if known.exited {
                return refused(
                    StatusCode::BAD_REQUEST,
                    "The agent exited: open the session again first",
                );
            }
            if known.watched.is_some() {
                return refused(
                    StatusCode::BAD_REQUEST,
                    "That session is driven elsewhere: it is shown read-only here",
                );
            }
            agent.started(&session);
            // A prompt queued behind a running turn leaves that turn's reply as it is.
            let starts = method != COMPACT && known.running == 0;
            if starts {
                agent.prompted(&session);
            }
            // The agent names a prompt it queues by its request's id.
            let id = agent.next_id();
            let started = match method.as_str() {
                COMPACT => json!({"kind": "job", "sessionId": session, "job": "compact"}),
                _ => json!({"kind": "prompt", "sessionId": session,
                    "prompt": shown(&params["prompt"]), "promptId": id}),
            };
            agent.publish(started, false);
            let agent = agent.clone();
            tokio::spawn(async move {
                let ended = agent.request_numbered(id, &method, params).await;
                let how = match &ended {
                    Ok(result) => result["stopReason"].as_str().unwrap_or("end_turn"),
                    Err(_) => "failed",
                };
                if let Ok(result) = &ended
                    && starts
                    && result["_meta"][META]["takenBack"].is_string()
                {
                    agent.taken_back(&session);
                }
                let running = agent.ended(&session, how);
                // A fresh-session step moved the thread on under a new id, which the pages now use.
                let session = agent.current_id(&session);
                let (key, value) = match ended {
                    Ok(result) => ("result", result),
                    Err(error) => ("error", error),
                };
                let mut turn = json!({"kind": "turn", "sessionId": session, key: value,
                    "running": running, "at": crate::agent::now()});
                match method == COMPACT {
                    true => turn["job"] = json!("compact"),
                    false => turn["promptId"] = json!(id),
                }
                agent.publish(turn, false);
            });
            return Json(json!({"result": {}})).into_response();
        }
        EXPORT if params["path"].as_str().is_none_or(str::is_empty) => {
            let answer = match export_page(agent, &session).await {
                Ok(result) => json!({"result": result}),
                Err(error) => json!({"error": error}),
            };
            return Json(answer).into_response();
        }
        "authMethods" => {
            let answer = match agent.auth_methods().await {
                Ok(methods) => json!({"result": {"authMethods": methods}}),
                Err(error) => json!({"error": error}),
            };
            return Json(answer).into_response();
        }
        // A sign-in takes as long as the person signing in: answered at once, its end told to
        // every page as `signed_in`, its pages asked meanwhile as URL elicitations.
        "authenticate" => {
            let method = params["methodId"].clone();
            let agent = agent.clone();
            tokio::spawn(async move {
                let (key, value) = match agent.authenticate(params).await {
                    Ok(result) => ("result", result),
                    Err(error) => ("error", error),
                };
                agent.publish(
                    json!({"kind": "signed_in", "methodId": method, key: value}),
                    false,
                );
            });
            return Json(json!({"result": {}})).into_response();
        }
        // The agent that held it is gone, and the one started since never knew it.
        "session/close" | UNWATCH if agent.session(&session).is_some_and(|known| known.exited) => {
            agent.closed(&session);
            agent.publish(json!({"kind": "closed", "sessionId": session}), false);
            return Json(json!({"result": null})).into_response();
        }
        // A saved session, renamed as the full screen's `/resume` renames one (Ctrl+R).
        RENAME if agent.session(&session).is_none() => {
            let cwd = body["cwd"].as_str().unwrap_or("");
            let answer = match rename_saved(agent, &session, cwd, &params["name"]).await {
                Ok(result) => json!({"result": result}),
                Err(error) => json!({"error": error}),
            };
            return Json(answer).into_response();
        }
        "session/cancel" => {
            agent.notify("session/cancel", params);
            return Json(json!({"result": null})).into_response();
        }
        "session/load" => {
            agent.quiet(&session, false);
            let reopening = agent.reopening(&session, true);
            let opened = json!({"kind": "opened", "sessionId": session, "cwd": params["cwd"],
                "saved": true, "reopening": reopening, "named": body["named"].as_bool()});
            agent.publish(opened, true);
        }
        // A terminal's session, followed read-only: its replay starts the pages' history of it.
        WATCH => {
            agent.quiet(&session, false);
            let reopening = agent.reopening(&session, true);
            let opened = json!({"kind": "opened", "sessionId": session, "cwd": body["cwd"],
                "watched": holder(&body), "saved": true, "reopening": reopening,
                "named": body["named"].as_bool()});
            agent.publish(opened, true);
        }
        _ => {}
    }
    // A move that summarizes the branch left is a job, as `/compact`: its status line on every page,
    // Escape cancelling it.
    let summarizing =
        method == NAVIGATE && !matches!(params["summarize"], Value::Null | Value::Bool(false));
    if summarizing {
        agent.started(&session);
        agent.publish(
            json!({"kind": "job", "sessionId": session, "job": "summarize"}),
            false,
        );
    }
    // A branch keeps the session's name, as `/clone`'s does, or takes the one given.
    let branch_named = match params["name"].as_str() {
        Some(name) if !name.trim().is_empty() => Some(true),
        _ if method == BRANCH => agent.session(&session).and_then(|known| known.named),
        _ => None,
    };
    let before = agent.seq();
    let mut result = agent.request(&method, params.clone()).await;
    let moved = match (method.as_str(), &result) {
        (NAVIGATE, Ok(done)) if done["moved"] == true => Some(session.clone()),
        (FORK, Ok(done)) => done["sessionId"].as_str().map(str::to_owned),
        _ => None,
    };
    if let Some(id) = moved
        && let Err(error) = replay(agent, &id, before).await
    {
        let message = error["message"].as_str().unwrap_or("it failed");
        result = Err(json!({"code": -32603,
            "message": format!("Done, but the conversation could not be shown again: {message}")}));
    }
    if summarizing {
        let how = match &result {
            Ok(done) => done["stopReason"].as_str().unwrap_or("end_turn"),
            Err(error) if error["code"] == -32800 => "cancelled",
            Err(_) => "failed",
        };
        let running = agent.ended(&session, how);
        let (key, value) = match &result {
            Ok(done) => ("result", done.clone()),
            Err(error) => ("error", error.clone()),
        };
        let turn = json!({"kind": "turn", "sessionId": session, key: value, "job": "summarize",
            "running": running, "at": crate::agent::now()});
        agent.publish(turn, false);
    }
    if let Ok(result) = &result {
        match method.as_str() {
            "session/load" | "session/resume" => {
                let cwd = params["cwd"].as_str().unwrap_or("");
                let title = body["title"].as_str().map(str::to_owned);
                agent.loaded(&session, cwd, title, body["named"].as_bool());
                let loaded = json!({"kind": "loaded", "sessionId": session,
                    "configOptions": result["configOptions"],
                    "contextFiles": result["_meta"][META]["contextFiles"],
                    "path": result["_meta"][META]["path"]});
                agent.publish(loaded, false);
            }
            WATCH => {
                let cwd = body["cwd"].as_str().unwrap_or("");
                let title = body["title"].as_str().map(str::to_owned);
                agent.loaded(&session, cwd, title, body["named"].as_bool());
                agent.watching(&session, holder(&body));
                agent.publish(json!({"kind": "loaded", "sessionId": session}), false);
            }
            RENAME => agent.named(&session, Some(true)),
            BRANCH => {
                let id = result["sessionId"].as_str().unwrap_or(&session);
                agent.named(id, branch_named);
            }
            "session/close" | UNWATCH => {
                agent.closed(&session);
                agent.publish(json!({"kind": "closed", "sessionId": session}), false);
            }
            "logout" => {
                let method = params["_meta"][META]["methodId"].as_str();
                agent.signed_out(method);
                agent.publish(json!({"kind": "signed_out", "methodId": method}), false);
            }
            "session/set_config_option" => {
                let update = json!({"sessionUpdate": "config_option_update",
                    "configOptions": result["configOptions"]});
                let message = json!({"method": "session/update",
                    "params": {"sessionId": session, "update": update}});
                agent.publish(json!({"kind": "acp", "message": message}), false);
            }
            _ => {}
        }
    }
    if method == WATCH && result.is_err() && agent.session(&session).is_none() {
        agent.publish(json!({"kind": "closed", "sessionId": session}), false);
    }
    if matches!(method.as_str(), "session/load" | WATCH)
        && result.is_err()
        && agent.reopening(&session, false)
    {
        agent.publish(
            json!({"kind": "reopen_failed", "sessionId": session}),
            false,
        );
    }
    let answer = match result {
        Ok(result) => json!({"result": result}),
        Err(error) => json!({"error": error}),
    };
    Json(answer).into_response()
}

async fn answer(State(app): State<Arc<App>>, Json(body): Json<Value>) -> Response {
    let mut reply = json!({});
    for key in ["result", "error"] {
        if let Some(value) = body.get(key) {
            reply[key] = value.clone();
        }
    }
    match app.agent.answer(&body["id"], reply) {
        Ok(()) => Json(json!({"result": {}})).into_response(),
        Err(error) => (StatusCode::CONFLICT, Json(json!({"error": error}))).into_response(),
    }
}

/// A code block or file's code as classed runs, `{"spans": [[class, text], ...]}`, or
/// `{"spans": null}` when its language is not known.
async fn highlight(Json(body): Json<Value>) -> Response {
    let text = |key: &str| body[key].as_str().unwrap_or("").to_owned();
    let (info, path, code) = (text("info"), text("path"), text("code"));
    let spans =
        tokio::task::spawn_blocking(move || crate::highlight::spans(&info, &path, &code)).await;
    match spans {
        Ok(spans) => Json(json!({"spans": spans})).into_response(),
        Err(_) => refused(StatusCode::INTERNAL_SERVER_ERROR, "Highlighting failed"),
    }
}

/// A directory's entries for the message box's Tab, `crate::paths::entries`'s, in the session's
/// folder `cwd`.
async fn paths(Json(body): Json<Value>) -> Response {
    let text = |key: &str| body[key].as_str().unwrap_or("").to_owned();
    let (cwd, directory, name) = (text("cwd"), text("directory"), text("name"));
    let found = tokio::task::spawn_blocking(move || {
        crate::paths::entries(std::path::Path::new(&cwd), &directory, &name)
    });
    match found.await {
        Ok(entries) => Json(json!({"entries": entries.unwrap_or_default()})).into_response(),
        Err(_) => refused(StatusCode::INTERNAL_SERVER_ERROR, "Listing failed"),
    }
}

/// `/release-notes`: this Flightdeck's version and its built-in changelog's released versions,
/// newest first, as `{"version", "versions": [{"heading", "text"}]}`.
async fn changelog() -> Json<Value> {
    let versions: Vec<Value> = (released(include_str!("../CHANGELOG.md")).into_iter())
        .map(|(heading, text)| json!({"heading": heading, "text": text}))
        .collect();
    Json(json!({"version": env!("CARGO_PKG_VERSION"), "versions": versions}))
}

/// Each `## ` section whose heading starts with a version number: the heading without `## `,
/// and the whole section.
fn released(changelog: &str) -> Vec<(&str, &str)> {
    let starts: Vec<usize> = (changelog.match_indices("\n## ").map(|(at, _)| at + 1)).collect();
    let ends = starts.iter().skip(1).copied().chain([changelog.len()]);
    (starts.iter().zip(ends))
        .map(|(&start, end)| changelog[start..end].trim_end())
        .filter_map(|text| {
            let heading = text.lines().next()?.strip_prefix("## ")?;
            heading
                .starts_with(|c: char| c.is_ascii_digit())
                .then_some((heading, text))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request as HttpRequest;
    use tower::ServiceExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn app() -> Router {
        router(Arc::new(App {
            agent: Agent::new("/nonexistent/scramjet".into(), Vec::new()),
            token: TOKEN.into(),
            hosts: vec!["127.0.0.1:7717".into(), "box.tail.ts.net".into()],
            machine: "box".into(),
            project: "/tmp".into(),
            peers: Peers::none(),
            pulls: Pulls::new(),
            latest: Default::default(),
        }))
    }

    async fn send(request: HttpRequest<axum::body::Body>) -> Response {
        app().oneshot(request).await.unwrap()
    }

    fn get(path: &str, host: &str, cookie: Option<&str>) -> HttpRequest<axum::body::Body> {
        let mut request = HttpRequest::get(path).header(header::HOST, host);
        if let Some(cookie) = cookie {
            request = request.header(header::COOKIE, cookie);
        }
        request.body(axum::body::Body::empty()).unwrap()
    }

    fn post(path: &str, origin: Option<&str>, body: &str) -> HttpRequest<axum::body::Body> {
        let mut request = HttpRequest::post(path)
            .header(header::HOST, "127.0.0.1:7717")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::COOKIE, format!("flightdeck={TOKEN}"));
        if let Some(origin) = origin {
            request = request.header(header::ORIGIN, origin);
        }
        request
            .body(axum::body::Body::from(body.to_owned()))
            .unwrap()
    }

    #[tokio::test]
    async fn other_hosts_are_refused() {
        let response = send(get("/", "attacker.example:7717", None)).await;
        assert_eq!(response.status(), StatusCode::MISDIRECTED_REQUEST);
        let response = send(get("/", "BOX.tail.ts.net", None)).await;
        assert_eq!(response.status(), StatusCode::OK);
        let policy = &response.headers()[header::CONTENT_SECURITY_POLICY];
        assert!(policy.to_str().unwrap().starts_with("default-src 'none'"));
    }

    #[tokio::test]
    async fn the_api_needs_the_token() {
        let cookies = [
            None,
            Some("flightdeck=wrong"),
            Some("other=1; flightdeck=0123"),
        ];
        for cookie in cookies {
            let response = send(get("/api/state", "127.0.0.1:7717", cookie)).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{cookie:?}");
        }
        let cookie = format!("other=1; flightdeck={TOKEN}");
        let response = send(get("/api/state", "127.0.0.1:7717", Some(&cookie))).await;
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn posts_come_only_from_the_page() {
        let body = r#"{"method":"session/list","params":{}}"#;
        for origin in [
            None,
            Some("http://attacker.example"),
            Some("http://127.0.0.1:7718"),
        ] {
            let response = send(post("/api/rpc", origin, body)).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{origin:?}");
        }
        let response = send(post(
            "/api/rpc",
            Some("http://127.0.0.1:7717"),
            r#"{"method":"initialize"}"#,
        ))
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn a_stream_starts_before_its_first_event() {
        use futures_util::StreamExt;
        let cookie = format!("flightdeck={TOKEN}");
        let response = send(get("/api/stream", "127.0.0.1:7717", Some(&cookie))).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut body = response.into_body().into_data_stream();
        let first = tokio::time::timeout(Duration::from_secs(1), body.next()).await;
        let first = first
            .expect("no bytes before the keep-alive")
            .unwrap()
            .unwrap();
        assert!(first.starts_with(b":"), "{first:?}");
    }

    #[tokio::test]
    async fn code_comes_back_in_classed_runs() {
        let origin = Some("http://127.0.0.1:7717");
        let body = r#"{"info":"rust","code":"let x = 1;"}"#;
        let response = send(post("/api/highlight", origin, body)).await;
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .unwrap();
        let reply: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(reply["spans"][0], json!(["keyword", "let"]));
        let body = r#"{"info":"nonsense","code":"x"}"#;
        let response = send(post("/api/highlight", origin, body)).await;
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .unwrap();
        assert_eq!(bytes, r#"{"spans":null}"#);
    }

    #[tokio::test]
    async fn signing_in_sets_a_strict_cookie() {
        let origin = Some("http://127.0.0.1:7717");
        let response = send(post("/api/login", origin, r#"{"token":"nope"}"#)).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        let response = send(post(
            "/api/login",
            origin,
            &format!(r#"{{"token":"{TOKEN}"}}"#),
        ))
        .await;
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(
            cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"),
            "{cookie}"
        );
    }

    #[tokio::test]
    async fn signing_out_expires_the_cookie() {
        let origin = Some("http://127.0.0.1:7717");
        let unsigned = HttpRequest::post("/api/logout")
            .header(header::HOST, "127.0.0.1:7717")
            .header(header::ORIGIN, "http://127.0.0.1:7717")
            .header(header::CONTENT_TYPE, "application/json")
            .body(axum::body::Body::from("{}"))
            .unwrap();
        assert_eq!(send(unsigned).await.status(), StatusCode::UNAUTHORIZED);
        let response = send(post("/api/logout", Some("http://evil.example"), "{}")).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let response = send(post("/api/logout", origin, "{}")).await;
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(
            cookie.starts_with("flightdeck=;") && cookie.contains("Max-Age=0"),
            "{cookie}"
        );
    }

    #[tokio::test]
    async fn another_flightdeck_signs_in_with_a_bearer_token() {
        let request = |bearer: &str| {
            HttpRequest::post("/api/rpc")
                .header(header::HOST, "127.0.0.1:7717")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::AUTHORIZATION, format!("Bearer {bearer}"))
                .body(axum::body::Body::from(r#"{"method":"initialize"}"#))
                .unwrap()
        };
        assert_eq!(send(request("wrong")).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(send(request(TOKEN)).await.status(), StatusCode::BAD_REQUEST);
    }

    /// Home with one peer, `peer`, served on a free local port with `token`.
    async fn home_and_peer(token: &str) -> Router {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let peer = router(Arc::new(App {
            agent: Agent::new("/nonexistent/scramjet".into(), Vec::new()),
            token: TOKEN.into(),
            hosts: vec![address.to_string()],
            machine: "far".into(),
            project: "/far".into(),
            peers: Peers::none(),
            pulls: Pulls::new(),
            latest: Default::default(),
        }));
        tokio::spawn(async move { axum::serve(listener, peer).await });
        let dir =
            std::env::temp_dir().join(format!("flightdeck-home-{}-{token}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("peers.json");
        let entry = json!({"peers": [{"name": "peer", "url": format!("http://{address}"), "token": token}]});
        std::fs::write(&file, entry.to_string()).unwrap();
        let peers = Peers::read(&file).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        router(Arc::new(App {
            agent: Agent::new("/nonexistent/scramjet".into(), Vec::new()),
            token: TOKEN.into(),
            hosts: vec!["127.0.0.1:7717".into()],
            machine: "home".into(),
            project: "/home".into(),
            peers,
            pulls: Pulls::new(),
            latest: Default::default(),
        }))
    }

    async fn body(response: Response) -> Value {
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn home_relays_to_its_peers() {
        let home = home_and_peer(TOKEN).await;
        let cookie = format!("flightdeck={TOKEN}");
        let state = home
            .clone()
            .oneshot(get("/api/state", "127.0.0.1:7717", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(body(state).await["peers"], json!([{"name": "peer"}]));
        let far = home
            .clone()
            .oneshot(get("/m/peer/api/state", "127.0.0.1:7717", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(far.status(), StatusCode::OK);
        assert_eq!(far.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(body(far).await["project"], "/far");
        for (path, cookie, status) in [
            ("/m/peer/api/state", None, StatusCode::UNAUTHORIZED),
            (
                "/m/other/api/state",
                Some(cookie.as_str()),
                StatusCode::NOT_FOUND,
            ),
            (
                "/m/peer/api/login",
                Some(cookie.as_str()),
                StatusCode::NOT_FOUND,
            ),
        ] {
            let response = home
                .clone()
                .oneshot(get(path, "127.0.0.1:7717", cookie))
                .await;
            assert_eq!(response.unwrap().status(), status, "{path}");
        }
    }

    #[tokio::test]
    async fn a_peer_refusing_homes_token_is_homes_failure() {
        let home = home_and_peer("ffffffffffffffffffffffffffffffff").await;
        let cookie = format!("flightdeck={TOKEN}");
        let far = home
            .oneshot(get("/m/peer/api/state", "127.0.0.1:7717", Some(&cookie)))
            .await
            .unwrap();
        assert_eq!(far.status(), StatusCode::BAD_GATEWAY);
        let message = body(far).await["error"]["message"].to_string();
        assert!(message.contains("refuses the token"), "{message}");
    }

    #[tokio::test]
    async fn a_prompt_may_carry_images() {
        let image = "A".repeat(8 << 20);
        let body = json!({"method": "", "params": {"prompt": [{"type": "image", "data": image}]}});
        let response = send(post(
            "/api/rpc",
            Some("http://127.0.0.1:7717"),
            &body.to_string(),
        ))
        .await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let image = "A".repeat(PROMPT_BYTES);
        let body = json!({"method": "", "params": {"prompt": [{"type": "image", "data": image}]}});
        let response = send(post(
            "/api/rpc",
            Some("http://127.0.0.1:7717"),
            &body.to_string(),
        ))
        .await;
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[test]
    fn the_page_loads_every_script_it_is_served_and_no_other() {
        let loaded: Vec<&str> = FILES[0]
            .1
            .split("<script src=\"")
            .skip(1)
            .map(|rest| &rest[..rest.find('"').unwrap()])
            .collect();
        let served: Vec<&str> = FILES
            .iter()
            .filter(|(path, _, kind)| *kind == "text/javascript" && *path != "/sw.js")
            .map(|(path, _, _)| *path)
            .collect();
        assert_eq!(loaded, served);
    }

    #[test]
    fn pages_are_shown_an_images_type_not_its_data() {
        let prompt = json!([
            {"type": "text", "text": "Look"},
            {"type": "image", "mimeType": "image/png", "data": "iVBORw0KGgo="}
        ]);
        let expected = json!([
            {"type": "text", "text": "Look"},
            {"type": "image", "mimeType": "image/png"}
        ]);
        assert_eq!(shown(&prompt), expected);
    }

    #[test]
    fn a_replay_says_again_what_the_agent_said_of_its_session() {
        let agent = Agent::new("/nonexistent/scramjet".into(), Vec::new());
        let update = |session: &str, update: Value| {
            json!({"kind": "acp", "message": {"method": "session/update",
                "params": {"sessionId": session, "update": update}}})
        };
        let forked = json!({"sessionUpdate": "notice", "severity": "info", "title": "✓ Forked"});
        agent.publish(
            update("a", json!({"sessionUpdate": "notice", "title": "old"})),
            false,
        );
        let since = agent.seq();
        agent.publish(update("b", forked.clone()), false);
        agent.publish(update("b", json!({"sessionUpdate": "usage_update"})), false);
        agent.publish(
            update("c", json!({"sessionUpdate": "notice", "title": "other"})),
            false,
        );
        let said = notices(&agent.since(since).0, "b");
        assert_eq!(said.len(), 1);
        assert_eq!(said[0]["params"]["update"], forked);
        assert!(said[0].get("seq").is_none());
    }

    #[test]
    fn release_notes_are_the_released_versions() {
        let changelog = "# Changelog\n\nNewest first.\n\n## Unreleased\n\n- c\n\n\
                         ## 0.2.0 — Two\n\n### Added\n\n- b\n\n## 0.1.0 — One\n\n- a\n";
        assert_eq!(
            released(changelog),
            [
                ("0.2.0 — Two", "## 0.2.0 — Two\n\n### Added\n\n- b"),
                ("0.1.0 — One", "## 0.1.0 — One\n\n- a"),
            ]
        );
        let built = released(include_str!("../CHANGELOG.md"));
        assert!(
            built[0].0.starts_with(env!("CARGO_PKG_VERSION")),
            "{}",
            built[0].0
        );
    }

    #[test]
    fn tokens_compare_whole() {
        assert!(same(TOKEN, TOKEN));
        assert!(!same(&TOKEN[..31], TOKEN));
        assert!(!same(&format!("{TOKEN}0"), TOKEN));
        assert!(!same("", TOKEN));
    }
}
