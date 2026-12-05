//! The `scramjet acp` process this machine runs, and what it said.
//!
//! One process serves every browser: its requests go out with ids of the relay's own, its
//! answers come back to whoever asked, and everything else it sends is numbered into a log that
//! a browser coming back catches up from.

use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc, oneshot};

/// At most this many bytes of messages are held; the oldest go first.
const HELD: usize = 64 << 20;

/// A message for the browsers, numbered.
pub struct Event {
    pub seq: u64,
    pub session: Option<String>,
    /// Whether it starts its session's history (opened, or reloaded and replayed from here).
    pub starts: bool,
    pub text: String,
}

#[derive(Clone)]
pub struct Session {
    pub cwd: String,
    pub title: Option<String>,
    /// Whether its title is a name given (`session/list`'s `named`); unknown from older Scramjets.
    pub named: Option<bool>,
    /// Its turns not yet ended: prompts, and compactions, which run as turns.
    pub running: usize,
    /// The question the agent's last turn ended on, which the next prompt answers.
    pub question: Option<String>,
    /// When it was last opened or sent anything, in milliseconds since the epoch.
    pub updated: u64,
    /// How its last turn ended: the prompt's `stopReason`, or `failed`.
    pub ended: Option<String>,
    /// When its last turn ended, in milliseconds since the epoch.
    pub ended_at: Option<u64>,
    /// Followed read-only (`watch`): what holds it, `{pid, client}`.
    pub watched: Option<Value>,
    /// Why its watch ended, once it has.
    pub watch_ended: Option<String>,
    /// What its running turn does now, as the full screen's status line words it.
    pub activity: Option<Activity>,
    /// The agent exited while it was open: it is saved, but open no more until loaded again.
    pub exited: bool,
    pub exit_code: Option<i32>,
    /// Exited, and being opened again: its load or watch has not answered yet.
    pub reopening: bool,
    /// Whether Scramjet has a file of it, as it has from the first prompt on.
    pub saved: bool,
}

/// Scramjet's notifications about a session followed read-only.
const WATCH_RESET: &str = "_io.github.leanandmean.scramjet/watch_reset";
const WATCH_ENDED: &str = "_io.github.leanandmean.scramjet/watch_ended";
const DISPLAY: &str = "_io.github.leanandmean.scramjet/display";
pub const META: &str = "io.github.leanandmean.scramjet";
const STATUS: &str = "_io.github.leanandmean.scramjet/status";

#[derive(Clone, PartialEq)]
pub struct Activity {
    pub what: String,
    /// When it began, in milliseconds since the epoch.
    pub since: u64,
    /// When a wait it counts down ends.
    pub until: Option<u64>,
}

impl Activity {
    fn new(what: String, wait: Option<u64>) -> Activity {
        let since = now();
        let until = wait.map(|ms| since + ms);
        Activity { what, since, until }
    }
}

/// What `method` says a running turn does now, if it says anything, and how long a wait lasts.
fn doing(method: &str, params: &Value) -> Option<(String, Option<u64>)> {
    if method == STATUS {
        let text = params["text"].as_str()?;
        // A wait's text ends with its seconds left.
        let counted = || {
            let rest = text
                .strip_suffix('s')?
                .trim_end_matches(|c: char| c.is_ascii_digit());
            (rest.len() < text.len() - 1).then_some(rest.strip_suffix(' ')?)
        };
        return Some(match params["delayMs"].as_u64().filter(|ms| *ms > 0) {
            Some(ms) => (counted().unwrap_or(text).to_owned(), Some(ms)),
            None => (text.to_owned(), None),
        });
    }
    if method != "session/update" {
        return None;
    }
    let update = &params["update"];
    let call = |update: &Value| {
        let title = update["title"].as_str()?;
        Some(match update["name"].as_str() {
            Some(name) if name != title => format!("Running {name} {title}"),
            _ => format!("Running {title}"),
        })
    };
    match (update["sessionUpdate"].as_str()?, update["status"].as_str()) {
        ("agent_thought_chunk", _) => Some(("Thinking".into(), None)),
        ("agent_message_chunk", _) => Some(("Responding".into(), None)),
        ("tool_call" | "tool_call_update", Some("completed" | "failed")) => {
            Some(("Working".into(), None))
        }
        ("tool_call", _) => call(update).map(|what| (what, None)),
        ("tool_call_update", Some("in_progress")) => call(update).map(|what| (what, None)),
        _ => None,
    }
}

/// A session's last reply, as far as its first line needs: a code block's fence is not one.
#[derive(Default)]
struct Reply {
    text: String,
    /// Whether the last of its updates that ends a reply or goes on with one was its text.
    open: bool,
    /// The reply before the last prompt, for when Scramjet takes that prompt back.
    earlier: Option<String>,
}

/// At most this many bytes of a reply are kept, which its first line hardly passes.
const REPLY_KEPT: usize = 4096;
/// An outcome's length, in characters.
const OUTCOME: usize = 300;

impl Reply {
    fn outcome(&self) -> Option<String> {
        let line = self.text.lines().map(str::trim).find(|line| {
            !line.is_empty() && !line.starts_with("```") && !line.starts_with("~~~")
        })?;
        Some(line.chars().take(OUTCOME).collect())
    }
}

pub fn now() -> u64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |since| since.as_millis() as u64)
}

#[derive(Default)]
struct Inner {
    stdin: Option<mpsc::UnboundedSender<String>>,
    next_id: u64,
    /// Requests awaiting an answer, and for `session/new` its project.
    waiting: HashMap<u64, (oneshot::Sender<Value>, Option<String>)>,
    /// The agent's requests not yet answered, by their id as JSON text.
    asked: BTreeMap<String, Value>,
    log: VecDeque<Arc<Event>>,
    bytes: usize,
    seq: u64,
    sessions: BTreeMap<String, Session>,
    /// Sessions that went on under another id (`session_changed`): old id to new.
    renamed: HashMap<String, String>,
    /// Each session's calls announced finished, live or replayed, by their id.
    finished: HashMap<String, HashSet<String>>,
    /// Each session's last reply, live or replayed, kept apart from `sessions` as a load replays
    /// before its session is known.
    replies: HashMap<String, Reply>,
    /// The sign-ins `initialize` offered.
    auth_methods: Value,
    /// The `authenticate` requests running: their id to their `methodId`.
    signing: HashMap<u64, Value>,
    /// The agent's name and version, as `initialize` gave them.
    agent_info: Value,
    /// The user's display settings, as `initialize` gave them or `display` last told.
    display: Value,
    /// Saved sessions opened only to be renamed: what the agent says of them reaches no page.
    quiet: HashSet<String>,
}

impl Inner {
    /// The session `id` names, following its renames.
    fn known(&mut self, id: &str) -> Option<&mut Session> {
        let mut id = id;
        while let Some(new) = self.renamed.get(id) {
            id = new;
        }
        self.sessions.get_mut(id)
    }
}

pub struct Agent {
    program: String,
    arguments: Vec<String>,
    inner: Mutex<Inner>,
    starting: tokio::sync::Mutex<()>,
    events: broadcast::Sender<Arc<Event>>,
}

pub type Failure = Value;

fn failure(message: &str) -> Failure {
    json!({"code": -32603, "message": message})
}

impl Agent {
    pub fn new(program: String, arguments: Vec<String>) -> Arc<Agent> {
        Arc::new(Agent {
            program,
            arguments,
            inner: Mutex::default(),
            starting: tokio::sync::Mutex::new(()),
            events: broadcast::channel(4096).0,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Event>> {
        self.events.subscribe()
    }

    /// The number of the last event published.
    pub fn seq(&self) -> u64 {
        self.lock().seq
    }

    /// The held events after `since`, and whether none after it were dropped.
    pub fn since(&self, since: u64) -> (Vec<Arc<Event>>, bool) {
        let inner = self.lock();
        let first = inner.log.front().map_or(inner.seq + 1, |event| event.seq);
        let held = inner.log.iter().filter(|event| event.seq > since).cloned();
        (held.collect(), since + 1 >= first)
    }

    /// `session`'s held events from its last start, and whether that start is still held.
    pub fn history(&self, session: &str) -> (Vec<Arc<Event>>, bool) {
        let inner = self.lock();
        let own = inner
            .log
            .iter()
            .filter(|event| event.session.as_deref() == Some(session));
        let mut events: Vec<Arc<Event>> = Vec::new();
        let mut complete = false;
        for event in own {
            if event.starts {
                events.clear();
                complete = true;
            }
            events.push(event.clone());
        }
        (events, complete)
    }

    pub fn state(&self) -> Value {
        let inner = self.lock();
        let sessions: Vec<Value> = (inner.sessions.iter())
            .map(|(id, session)| {
                json!({"sessionId": id, "cwd": session.cwd, "title": session.title,
                "named": session.named, "running": session.running > 0, "question": session.question,
                "updated": session.updated, "ended": session.ended, "endedAt": session.ended_at,
                "watched": session.watched, "watchEnded": session.watch_ended,
                "exited": session.exited, "exitCode": session.exit_code,
                "reopening": session.reopening, "saved": session.saved,
                "outcome": inner.replies.get(id).and_then(Reply::outcome),
                "activity": session.activity.as_ref().map(|now| {
                    json!({"what": now.what, "since": now.since, "until": now.until})
                })})
            })
            .collect();
        let asked: Vec<&Value> = inner.asked.values().collect();
        json!({"seq": inner.seq, "sessions": sessions, "asked": asked, "agent": inner.agent_info,
            "display": inner.display, "now": now()})
    }

    /// Numbers `message` into the log and sends it to the browsers.
    pub fn publish(&self, message: Value, starts: bool) {
        let session = message["sessionId"]
            .as_str()
            .or(message["message"]["params"]["sessionId"].as_str())
            .map(str::to_owned);
        let mut inner = self.lock();
        if let Some(id) = &session
            && let Some(known) = inner.known(id)
        {
            known.updated = now();
        }
        inner.seq += 1;
        let mut message = message;
        message["seq"] = json!(inner.seq);
        message["at"] = json!(now());
        let text = message.to_string();
        inner.bytes += text.len();
        let event = Arc::new(Event {
            seq: inner.seq,
            session,
            starts,
            text,
        });
        inner.log.push_back(event.clone());
        while inner.bytes > HELD {
            let Some(old) = inner.log.pop_front() else {
                break;
            };
            inner.bytes -= old.text.len();
        }
        // Sent under the lock, so browsers receive events in the order they are numbered.
        let _ = self.events.send(event);
    }

    /// Starts the process if none runs, and initializes it.
    async fn ensure(self: &Arc<Self>) -> Result<(), Failure> {
        let _starting = self.starting.lock().await;
        if self.lock().stdin.is_some() {
            return Ok(());
        }
        let mut child = Command::new(&self.program)
            .arg("acp")
            .args(&self.arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| failure(&format!("Could not start {}: {error}", self.program)))?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(failure("The agent's pipes were not opened"));
        };
        let (sender, mut lines) = mpsc::unbounded_channel::<String>();
        self.lock().stdin = Some(sender);
        tokio::spawn(async move {
            while let Some(line) = lines.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        let agent = self.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                agent.received(&line);
            }
            let status = child.wait().await.ok().and_then(|status| status.code());
            agent.exited(status);
        });
        let capabilities = json!({
            "elicitation": {"form": {}, "url": {}},
            "session": {"notices": {}, "compaction": {}, "configOptions": {"boolean": {}}},
            "_meta": {"io.github.leanandmean.scramjet": {}},
        });
        let params = json!({"protocolVersion": 1, "clientCapabilities": capabilities,
            "clientInfo": {"name": "flightdeck", "version": env!("CARGO_PKG_VERSION")}});
        let initialized = self
            .send_request(self.next_id(), "initialize", params)
            .await?;
        let mut inner = self.lock();
        inner.auth_methods = initialized["authMethods"].clone();
        inner.agent_info = initialized["agentInfo"].clone();
        inner.display = initialized["_meta"][META]["display"].clone();
        Ok(())
    }

    /// The sign-ins the agent offers, starting it first if needed.
    pub async fn auth_methods(self: &Arc<Self>) -> Result<Value, Failure> {
        self.ensure().await?;
        Ok(self.lock().auth_methods.clone())
    }

    /// Sends a request, starting the agent first if needed; its result or error.
    pub async fn request(self: &Arc<Self>, method: &str, params: Value) -> Result<Value, Failure> {
        let id = self.next_id();
        self.request_numbered(id, method, params).await
    }

    /// Runs the sign-in `params` names; each page it opens is told the browsers with its
    /// `methodId` beside the agent's message, which does not name it.
    pub async fn authenticate(self: &Arc<Self>, params: Value) -> Result<Value, Failure> {
        let id = self.next_id();
        let method = params["methodId"].clone();
        (self.lock().signing).insert(id, method.clone());
        let result = self.request_numbered(id, "authenticate", params).await;
        let mut inner = self.lock();
        inner.signing.remove(&id);
        if result.is_ok() {
            signed_in(&mut inner.auth_methods, method.as_str(), true);
        }
        result
    }

    /// What a `logout` removed: the sign-in `method` names, or every one.
    pub fn signed_out(&self, method: Option<&str>) {
        signed_in(&mut self.lock().auth_methods, method, false);
    }

    /// An id for a request not sent yet, which the agent's messages about it may name.
    pub fn next_id(&self) -> u64 {
        let mut inner = self.lock();
        inner.next_id += 1;
        inner.next_id
    }

    /// `request`, under the id `next_id` gave.
    pub async fn request_numbered(
        self: &Arc<Self>,
        id: u64,
        method: &str,
        params: Value,
    ) -> Result<Value, Failure> {
        self.ensure().await?;
        self.send_request(id, method, params).await
    }

    async fn send_request(&self, id: u64, method: &str, params: Value) -> Result<Value, Failure> {
        let receiver = {
            let mut inner = self.lock();
            let (sender, receiver) = oneshot::channel();
            let opens =
                (method == "session/new").then(|| params["cwd"].as_str().unwrap_or("").to_owned());
            inner.waiting.insert(id, (sender, opens));
            let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
            if !write(&inner, &message) {
                inner.waiting.remove(&id);
                return Err(failure("The agent is not running"));
            }
            receiver
        };
        let mut response = receiver.await.map_err(|_| failure("The agent exited"))?;
        match response.get_mut("error") {
            Some(error) => Err(error.take()),
            None => Ok(response["result"].take()),
        }
    }

    pub fn notify(&self, method: &str, params: Value) -> bool {
        let message = json!({"jsonrpc": "2.0", "method": method, "params": params});
        write(&self.lock(), &message)
    }

    /// Answers the agent's request `id` with `answer` (`result` or `error`), unless another
    /// browser has.
    pub fn answer(&self, id: &Value, answer: Value) -> Result<(), Failure> {
        {
            let mut inner = self.lock();
            if inner.asked.remove(&id.to_string()).is_none() {
                return Err(failure("That request was already answered or withdrawn"));
            }
            let mut message = json!({"jsonrpc": "2.0", "id": id});
            if let (Some(message), Some(answer)) = (message.as_object_mut(), answer.as_object()) {
                message.extend(answer.clone());
            }
            write(&inner, &message);
        }
        let chosen = &answer["result"]["outcome"]["optionId"];
        let mut event = json!({"kind": "answered", "id": id});
        if chosen.is_string() {
            event["optionId"] = chosen.clone();
        }
        self.publish(event, false);
        Ok(())
    }

    fn received(&self, line: &str) {
        let Ok(mut message) = serde_json::from_str::<Value>(line) else {
            return eprintln!("flightdeck: the agent wrote a line that is not JSON");
        };
        let method = message["method"].as_str().map(str::to_owned);
        let Some(method) = method else {
            let waiting = message["id"]
                .as_u64()
                .and_then(|id| self.lock().waiting.remove(&id));
            let Some((sender, opens)) = waiting else {
                return;
            };
            // Opened before the next line is read, so the session's history holds the updates
            // that follow the answer.
            let result = &message["result"];
            if let (Some(cwd), Some(id)) = (opens, result["sessionId"].as_str()) {
                self.opened(id, &cwd, None);
                let opened = json!({"kind": "opened", "sessionId": id, "cwd": cwd,
                    "named": false, "configOptions": result["configOptions"],
                    "contextFiles": result["_meta"][META]["contextFiles"],
                    "path": result["_meta"][META]["path"]});
                self.publish(opened, true);
            }
            let _ = sender.send(message);
            return;
        };
        if method == "elicitation/create"
            && let Some(request) = message["params"]["requestId"].as_u64()
            && let Some(signing) = self.lock().signing.get(&request).cloned()
        {
            message["methodId"] = signing;
        }
        let session = message["params"]["sessionId"].as_str().map(str::to_owned);
        if session.as_deref().is_some_and(|id| self.is_quiet(id)) {
            return;
        }
        if let Some(session) = &session {
            self.finishing(session, &method, &mut message["params"]);
            self.replying(session, &message["params"]["update"]);
        }
        let params = &message["params"];
        if let Some(id) = message.get("id") {
            self.lock().asked.insert(id.to_string(), message.clone());
        } else if method == "$/cancel_request" {
            self.lock().asked.remove(&params["requestId"].to_string());
        } else if method == "elicitation/complete" {
            // A sign-in's page, done with: the agent no longer waits for its answer.
            let done = &params["elicitationId"];
            (self.lock().asked).retain(|_, asked| asked["params"]["elicitationId"] != *done);
        } else if params["update"]["sessionUpdate"] == "session_info_update"
            && let (Some(session), Some(title)) = (&session, params["update"]["title"].as_str())
            && let Some(known) = self.lock().known(session)
        {
            known.title = Some(title.to_owned());
        } else if method == DISPLAY {
            self.lock().display = params["display"].clone();
        } else if method == "_io.github.leanandmean.scramjet/question"
            && let Some(session) = &session
            && let Some(known) = self.lock().known(session)
        {
            known.question = params["question"].as_str().map(str::to_owned);
        }
        if let Some(session) = &session
            && let Some((what, wait)) = doing(&method, params)
            && let Some(known) = self.lock().known(session)
            && known.running > 0
            && (known.activity.as_ref())
                .is_none_or(|now| now.what != what || now.until.is_some() || wait.is_some())
        {
            known.activity = Some(Activity::new(what, wait));
        }
        if method == WATCH_RESET
            && let Some(session) = &session
        {
            // Shown again from its start: the pages' history of it starts here.
            let known = self.session(session);
            let (cwd, pid) = known.map_or((String::new(), Value::Null), |known| {
                (known.cwd, known.watched.unwrap_or(Value::Null))
            });
            let opened =
                json!({"kind": "opened", "sessionId": session, "cwd": cwd, "watched": pid});
            return self.publish(opened, true);
        }
        if method == WATCH_ENDED
            && let Some(session) = &session
            && let Some(known) = self.lock().known(session)
        {
            known.watch_ended = Some(params["message"].as_str().unwrap_or("").to_owned());
        }
        if method == "_io.github.leanandmean.scramjet/session_changed"
            && let Some(new) = params["newSessionId"].as_str()
        {
            let mut inner = self.lock();
            if let Some(old) = session
                && let Some(known) = inner.sessions.remove(&old)
            {
                // A fork, a fresh session or `/clear`: a branch's name is noted once it answers.
                inner.sessions.insert(
                    new.to_owned(),
                    Session {
                        named: Some(false),
                        ..known
                    },
                );
                if let Some(calls) = inner.finished.remove(&old) {
                    inner.finished.insert(new.to_owned(), calls);
                }
                if let Some(reply) = inner.replies.remove(&old) {
                    inner.replies.insert(new.to_owned(), reply);
                }
                inner.renamed.insert(old, new.to_owned());
            }
        }
        let message = json!({"kind": "acp", "message": message.take()});
        self.publish(message, false);
    }

    /// Notes `session`'s calls finishing; a permission request asked under one finished (a
    /// Claude Code command's `!` line) keeps only what it asks, as its call is not what it allows.
    fn finishing(&self, session: &str, method: &str, params: &mut Value) {
        let mut inner = self.lock();
        let calls = inner.finished.entry(session.to_owned()).or_default();
        if method == "session/request_permission" {
            let call = &mut params["toolCall"];
            if let Some(id) = call["toolCallId"].as_str()
                && calls.contains(id)
            {
                *call = json!({"toolCallId": id, "content": call["content"].take()});
            }
            return;
        }
        let update = &params["update"];
        let (Some("tool_call" | "tool_call_update"), Some(id)) = (
            update["sessionUpdate"].as_str(),
            update["toolCallId"].as_str(),
        ) else {
            return;
        };
        match update["status"].as_str() {
            Some("completed" | "failed") => calls.insert(id.to_owned()),
            // An id given again, after a move in the tree: its new call is not finished.
            _ if update["sessionUpdate"] == "tool_call" => calls.remove(id),
            _ => false,
        };
    }

    /// Notes `session`'s reply going on, or ended by the user's prompt, a thought or a call.
    fn replying(&self, session: &str, update: &Value) {
        let mut inner = self.lock();
        let reply = inner.replies.entry(session.to_owned()).or_default();
        match update["sessionUpdate"].as_str() {
            Some("agent_message_chunk") => {
                let Some(text) = update["content"]["text"].as_str() else {
                    return;
                };
                if !reply.open {
                    reply.text.clear();
                    reply.open = true;
                }
                if reply.text.len() < REPLY_KEPT {
                    reply.text.push_str(text);
                }
            }
            // A question's message comes as a reply, its answer as its call's update.
            Some(
                "user_message_chunk" | "agent_thought_chunk" | "tool_call" | "tool_call_update",
            ) => reply.open = false,
            _ => {}
        }
    }

    /// Sets `id`'s last reply aside, as the prompt just sent has none yet.
    pub fn prompted(&self, id: &str) {
        let id = self.current_id(id);
        let mut inner = self.lock();
        let reply = inner.replies.entry(id).or_default();
        reply.earlier = Some(std::mem::take(&mut reply.text));
        reply.open = false;
    }

    /// `id`'s last prompt left the conversation (`takenBack`): its last reply is again the one
    /// before it.
    pub fn taken_back(&self, id: &str) {
        let id = self.current_id(id);
        if let Some(reply) = self.lock().replies.get_mut(&id)
            && let Some(earlier) = reply.earlier.take()
        {
            reply.text = earlier;
            reply.open = false;
        }
    }

    fn exited(&self, status: Option<i32>) {
        {
            let mut inner = self.lock();
            inner.stdin = None;
            inner.waiting.clear();
            inner.asked.clear();
            inner.renamed.clear();
            // Kept, so every page can say what was lost and offer to open it again.
            for session in inner.sessions.values_mut() {
                session.running = 0;
                session.question = None;
                session.activity = None;
                session.ended = Some("agent_exited".into());
                session.ended_at = Some(now());
                session.exited = true;
                session.exit_code = status;
                session.reopening = false;
            }
        }
        eprintln!("flightdeck: the agent exited ({status:?})");
        self.publish(json!({"kind": "exited", "code": status}), false);
    }

    pub fn opened(&self, id: &str, cwd: &str, title: Option<String>) {
        let session = Session {
            cwd: cwd.to_owned(),
            title,
            named: Some(false),
            running: 0,
            question: None,
            updated: now(),
            ended: None,
            ended_at: None,
            watched: None,
            watch_ended: None,
            activity: None,
            exited: false,
            exit_code: None,
            reopening: false,
            saved: false,
        };
        let mut inner = self.lock();
        inner.renamed.remove(id);
        inner.sessions.insert(id.to_owned(), session);
    }

    /// `opened`, for a session Scramjet has a file of: loaded, resumed or watched.
    pub fn loaded(&self, id: &str, cwd: &str, title: Option<String>, named: Option<bool>) {
        self.opened(id, cwd, title);
        if let Some(known) = self.lock().known(id) {
            known.saved = true;
            known.named = named;
        }
    }

    /// Notes whether session `id`'s title is a name given, and tells every page.
    pub fn named(&self, id: &str, named: Option<bool>) {
        let known = self
            .lock()
            .known(id)
            .map(|known| known.named = named)
            .is_some();
        if known {
            self.publish(
                json!({"kind": "named", "sessionId": id, "named": named}),
                false,
            );
        }
    }

    /// Marks exited session `id` as being opened again, or not; whether it was exited.
    pub fn reopening(&self, id: &str, reopening: bool) -> bool {
        let mut inner = self.lock();
        let Some(known) = inner.known(id).filter(|known| known.exited) else {
            return false;
        };
        known.reopening = reopening;
        true
    }

    /// Keeps what the agent says of session `id` from the pages, or no longer.
    pub fn quiet(&self, id: &str, quiet: bool) {
        let mut inner = self.lock();
        match quiet {
            true => inner.quiet.insert(id.to_owned()),
            false => inner.quiet.remove(id),
        };
    }

    pub fn is_quiet(&self, id: &str) -> bool {
        self.lock().quiet.contains(id)
    }

    /// Marks session `id` as followed read-only, held by `holder` (`{pid, client}`).
    pub fn watching(&self, id: &str, holder: Value) {
        if let Some(known) = self.lock().known(id) {
            known.watched = Some(holder);
        }
    }

    pub fn closed(&self, id: &str) {
        let mut inner = self.lock();
        let mut id = id.to_owned();
        while let Some(new) = inner.renamed.remove(&id) {
            id = new;
        }
        inner.sessions.remove(&id);
        inner.finished.remove(&id);
        inner.replies.remove(&id);
    }

    /// Counts a turn in; whether any is left running.
    pub fn started(&self, id: &str) -> bool {
        self.running(id, true, None)
    }

    /// Counts a turn out, ended as `how`; whether any is left running.
    pub fn ended(&self, id: &str, how: &str) -> bool {
        self.running(id, false, Some(how))
    }

    fn running(&self, id: &str, running: bool, how: Option<&str>) -> bool {
        let mut inner = self.lock();
        let Some(session) = inner.known(id).filter(|session| !session.exited) else {
            return false;
        };
        match running {
            true => {
                session.running += 1;
                session.saved = true;
                session.question = None;
                if session.activity.is_none() {
                    session.activity = Some(Activity::new("Working".into(), None));
                }
            }
            false => {
                session.running = session.running.saturating_sub(1);
                if session.running == 0 {
                    session.activity = None;
                }
                session.ended = how.map(str::to_owned);
                session.ended_at = Some(now());
            }
        }
        session.running > 0
    }

    pub fn session(&self, id: &str) -> Option<Session> {
        self.lock().known(id).cloned()
    }

    /// The id session `id` goes on under now, after any `session_changed`.
    pub fn current_id(&self, id: &str) -> String {
        let inner = self.lock();
        let mut id = id;
        while let Some(new) = inner.renamed.get(id) {
            id = new;
        }
        id.to_owned()
    }
}

/// `signedIn` set on the method `id` names, or on every one, where the agent says it at all:
/// `initialize` gave it, and `authenticate` and `logout` change it unannounced.
fn signed_in(methods: &mut Value, id: Option<&str>, signed: bool) {
    let Some(methods) = methods.as_array_mut() else {
        return;
    };
    for method in methods {
        if id.is_some_and(|id| method["id"] != id) {
            continue;
        }
        let pointer = format!("/_meta/{META}/signedIn");
        if let Some(known) = method
            .pointer_mut(&pointer)
            .filter(|known| known.is_boolean())
        {
            *known = Value::Bool(signed);
        }
    }
}

fn write(inner: &Inner, message: &Value) -> bool {
    let Some(stdin) = &inner.stdin else {
        return false;
    };
    // ACP's stdio framing: one message per line, with U+2028 and U+2029 escaped.
    let line = message
        .to_string()
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    stdin.send(line + "\n").is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent() -> Arc<Agent> {
        Agent::new("/nonexistent/scramjet".into(), Vec::new())
    }

    fn update(session: &str) -> Value {
        json!({"kind": "acp", "message": {"method": "session/update", "params": {"sessionId": session}}})
    }

    #[test]
    fn sign_ins_and_outs_mark_the_methods_that_say_it() {
        let said = |signed: bool| json!({"_meta": {META: {"signedIn": signed}}});
        let mut methods = json!([
            {"id": "chatgpt", "_meta": said(false)["_meta"]},
            {"id": "copilot", "_meta": said(true)["_meta"]},
            {"id": "acme"},
        ]);
        signed_in(&mut methods, Some("chatgpt"), true);
        assert_eq!(methods[0]["_meta"][META]["signedIn"], true);
        assert_eq!(methods[1]["_meta"][META]["signedIn"], true);
        signed_in(&mut methods, Some("copilot"), false);
        assert_eq!(methods[0]["_meta"][META]["signedIn"], true);
        assert_eq!(methods[1]["_meta"][META]["signedIn"], false);
        signed_in(&mut methods, None, false);
        assert_eq!(methods[0]["_meta"][META]["signedIn"], false);
        // An older Scramjet's, which says nothing, stays saying nothing.
        assert_eq!(methods[2], json!({"id": "acme"}));
    }

    #[test]
    fn a_quiet_session_reaches_no_page_until_opened() {
        let agent = agent();
        let line = |session: &str| {
            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session,
                "update": {"sessionUpdate": "available_commands_update", "availableCommands": []}}})
            .to_string()
        };
        agent.quiet("a", true);
        agent.received(&line("a"));
        agent.received(&line("b"));
        let (held, _) = agent.since(0);
        assert_eq!(
            held.iter()
                .map(|event| event.session.as_deref())
                .collect::<Vec<_>>(),
            [Some("b")]
        );
        agent.quiet("a", false);
        agent.received(&line("a"));
        assert_eq!(agent.since(0).0.len(), 2);
    }

    #[test]
    fn catching_up_gives_what_came_after() {
        let agent = agent();
        let mut live = agent.subscribe();
        for _ in 0..3 {
            agent.publish(update("a"), false);
        }
        let (held, complete) = agent.since(1);
        assert_eq!(
            held.iter().map(|event| event.seq).collect::<Vec<_>>(),
            [2, 3]
        );
        assert!(complete);
        assert_eq!(live.try_recv().unwrap().seq, 1);
        let text: Value = serde_json::from_str(&held[0].text).unwrap();
        assert_eq!(text["seq"], 2);
        assert!(text["at"].as_u64().is_some_and(|at| at > 0));
    }

    #[test]
    fn a_session_history_starts_at_its_last_opening() {
        let agent = agent();
        agent.publish(update("a"), false);
        agent.publish(json!({"kind": "opened", "sessionId": "a"}), true);
        agent.publish(update("b"), false);
        agent.publish(update("a"), false);
        agent.publish(json!({"kind": "opened", "sessionId": "a"}), true);
        agent.publish(update("a"), false);
        let (events, complete) = agent.history("a");
        assert_eq!(
            events.iter().map(|event| event.seq).collect::<Vec<_>>(),
            [5, 6]
        );
        assert!(complete);
        let (events, complete) = agent.history("b");
        assert_eq!(events.len(), 1);
        assert!(!complete);
    }

    #[test]
    fn a_new_session_opens_before_the_updates_after_its_answer() {
        let agent = agent();
        let (sender, mut answer) = oneshot::channel();
        agent.lock().waiting.insert(1, (sender, Some("/p".into())));
        agent.received(r#"{"jsonrpc":"2.0","id":1,"result":{"sessionId":"a","configOptions":[]}}"#);
        agent.received(r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"a","update":{"sessionUpdate":"available_commands_update","availableCommands":[]}}}"#);
        assert_eq!(answer.try_recv().unwrap()["result"]["sessionId"], "a");
        let (events, complete) = agent.history("a");
        assert!(complete);
        assert_eq!(events.len(), 2);
        assert!(events[1].text.contains("available_commands_update"));
        assert_eq!(agent.session("a").unwrap().cwd, "/p");
    }

    #[test]
    fn the_oldest_go_when_too_much_is_held() {
        let agent = agent();
        let big = "x".repeat(HELD / 3);
        for _ in 0..4 {
            agent.publish(json!({"kind": "acp", "sessionId": "a", "text": big}), false);
        }
        let (held, complete) = agent.since(0);
        assert_eq!(held.first().map(|event| event.seq), Some(3));
        assert!(!complete);
        assert!(agent.since(2).1);
    }

    #[test]
    fn a_session_runs_until_its_last_turn_ends() {
        let agent = agent();
        agent.opened("a", "/p", None);
        assert!(agent.started("a"));
        assert!(agent.started("a"));
        assert!(agent.ended("a", "cancelled"));
        assert_eq!(agent.state()["sessions"][0]["running"], true);
        assert!(!agent.ended("a", "end_turn"));
        assert!(!agent.ended("a", "end_turn"));
        assert_eq!(agent.state()["sessions"][0]["running"], false);
        assert_eq!(agent.state()["sessions"][0]["ended"], "end_turn");
    }

    #[test]
    fn a_session_tells_when_it_last_did_anything() {
        let agent = agent();
        agent.opened("a", "/p", None);
        let opened = agent.state()["sessions"][0]["updated"].as_u64().unwrap();
        assert!(opened > 0);
        std::thread::sleep(std::time::Duration::from_millis(5));
        agent.publish(update("a"), false);
        let updated = agent.state()["sessions"][0]["updated"].as_u64().unwrap();
        assert!(updated > opened, "{updated} after {opened}");
        // Its clock, so a page elsewhere can time these by its own.
        assert!(agent.state()["now"].as_u64().unwrap() >= updated);
        assert_eq!(agent.state()["sessions"][0]["ended"], Value::Null);
    }

    #[test]
    fn a_running_session_tells_what_it_does_now() {
        let agent = agent();
        agent.opened("a", "/p", None);
        let said = |method: &str, params: Value| {
            let line = json!({"jsonrpc": "2.0", "method": method, "params": params});
            agent.received(&line.to_string());
            agent.state()["sessions"][0]["activity"]["what"].clone()
        };
        let update = |update: Value| json!({"sessionId": "a", "update": update});
        let thought = update(json!({"sessionUpdate": "agent_thought_chunk"}));
        assert_eq!(said("session/update", thought.clone()), Value::Null);
        agent.started("a");
        assert_eq!(agent.state()["sessions"][0]["activity"]["what"], "Working");
        assert_eq!(said("session/update", thought), "Thinking");
        let call = json!({"sessionUpdate": "tool_call", "toolCallId": "1", "name": "bash",
            "title": "cargo test", "status": "pending"});
        assert_eq!(
            said("session/update", update(call)),
            "Running bash cargo test"
        );
        let going = json!({"sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "in_progress"});
        assert_eq!(
            said("session/update", update(going)),
            "Running bash cargo test"
        );
        let done =
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "completed"});
        assert_eq!(said("session/update", update(done)), "Working");
        let wait = json!({"sessionId": "a", "text": "Retrying in 12s", "delayMs": 12000});
        assert_eq!(said(STATUS, wait), "Retrying in");
        let activity = &agent.state()["sessions"][0]["activity"];
        let (since, until) = (activity["since"].as_u64(), activity["until"].as_u64());
        assert_eq!(until.unwrap() - since.unwrap(), 12000);
        let plain = json!({"sessionId": "a", "text": "Compacting 2s"});
        assert_eq!(said(STATUS, plain), "Compacting 2s");
        agent.ended("a", "end_turn");
        assert_eq!(agent.state()["sessions"][0]["activity"], Value::Null);
    }

    #[test]
    fn a_session_tells_its_last_reply_first_line() {
        let agent = agent();
        let said = |update: Value| {
            let params = json!({"sessionId": "a", "update": update});
            let line = json!({"jsonrpc": "2.0", "method": "session/update", "params": params});
            agent.received(&line.to_string());
        };
        let text = |text: &str| json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}});
        let outcome = || agent.state()["sessions"][0]["outcome"].clone();
        // A load replays before its session is known.
        said(
            json!({"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "Hi"}}),
        );
        said(text("Earlier."));
        said(
            json!({"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "Go"}}),
        );
        said(text("\n  Looking "));
        said(text("now.\nMore"));
        agent.loaded("a", "/p", None, None);
        assert_eq!(outcome(), "Looking now.");
        said(json!({"sessionUpdate": "tool_call", "toolCallId": "1", "title": "ls"}));
        assert_eq!(outcome(), "Looking now.");
        said(json!({"sessionUpdate": "usage_update", "used": 1}));
        said(text("All "));
        said(json!({"sessionUpdate": "usage_update", "used": 2}));
        said(text("done."));
        assert_eq!(outcome(), "All done.");
        said(text("Which one?"));
        said(
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "completed"}),
        );
        said(text("Picked."));
        assert_eq!(outcome(), "Picked.");
        said(
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "1", "status": "completed"}),
        );
        said(text("\n```sh\nls -la\n```"));
        assert_eq!(outcome(), "ls -la");
        agent.prompted("a");
        assert_eq!(outcome(), Value::Null);
        said(text("Stopped be"));
        agent.taken_back("a");
        assert_eq!(outcome(), "ls -la");
        agent.prompted("a");
        said(text(&"x".repeat(500)));
        assert_eq!(outcome().as_str().unwrap().len(), OUTCOME);
        agent.received(r#"{"jsonrpc":"2.0","method":"_io.github.leanandmean.scramjet/session_changed","params":{"sessionId":"a","newSessionId":"b"}}"#);
        assert_eq!(outcome().as_str().unwrap().len(), OUTCOME);
        agent.closed("b");
        assert!(agent.lock().replies.is_empty());
    }

    #[test]
    fn a_name_given_is_kept_until_the_session_goes_on_in_another() {
        let agent = agent();
        let named = || agent.state()["sessions"][0]["named"].clone();
        agent.opened("a", "/p", None);
        assert_eq!(named(), false);
        agent.loaded("a", "/p", Some("t".into()), None);
        assert_eq!(named(), Value::Null);
        agent.named("a", Some(true));
        assert_eq!(named(), true);
        let told = agent.history("a").0;
        assert!(
            told.iter()
                .any(|event| event.text.contains(r#""kind":"named""#))
        );
        agent.received(r#"{"jsonrpc":"2.0","method":"_io.github.leanandmean.scramjet/session_changed","params":{"sessionId":"a","newSessionId":"b"}}"#);
        assert_eq!(named(), false);
        agent.named("a", Some(true));
        assert_eq!(agent.session("b").unwrap().named, Some(true));
    }

    #[test]
    fn a_question_waits_until_the_next_turn() {
        let agent = agent();
        agent.opened("a", "/p", None);
        agent.received(r#"{"jsonrpc":"2.0","method":"_io.github.leanandmean.scramjet/question","params":{"sessionId":"a","question":"Which one?"}}"#);
        assert_eq!(agent.state()["sessions"][0]["question"], "Which one?");
        agent.started("a");
        assert_eq!(agent.state()["sessions"][0]["question"], Value::Null);
    }

    #[test]
    fn a_session_going_on_under_a_new_id_is_listed_once() {
        let agent = agent();
        agent.opened("a", "/p", None);
        assert!(agent.started("a"));
        agent.received(r#"{"jsonrpc":"2.0","method":"_io.github.leanandmean.scramjet/session_changed","params":{"sessionId":"a","newSessionId":"b"}}"#);
        let listed = agent.state()["sessions"].clone();
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["sessionId"], "b");
        // The turn started under the old id ends under it.
        assert!(!agent.ended("a", "end_turn"));
        assert_eq!(agent.state()["sessions"][0]["running"], false);
        assert_eq!(agent.session("a").unwrap().cwd, "/p");
        assert_eq!(agent.current_id("a"), "b");
        assert_eq!(agent.current_id("b"), "b");
        agent.closed("a");
        assert!(agent.session("b").is_none());
    }

    #[test]
    fn an_exit_keeps_its_sessions_until_each_is_opened_again() {
        let agent = agent();
        agent.opened("a", "/p", None);
        agent.opened("b", "/q", None);
        agent.started("a");
        agent.received(r#"{"jsonrpc":"2.0","method":"_io.github.leanandmean.scramjet/question","params":{"sessionId":"b","question":"Which one?"}}"#);
        agent.exited(Some(9));
        // The turn the exit broke ends after it, as failed, which does not hide why.
        assert!(!agent.ended("a", "failed"));
        let listed = agent.state()["sessions"].clone();
        assert_eq!(listed.as_array().unwrap().len(), 2);
        for session in listed.as_array().unwrap() {
            assert_eq!(session["exited"], true);
            assert_eq!(session["exitCode"], 9);
            assert_eq!(session["ended"], "agent_exited");
            assert_eq!(session["running"], false);
            assert_eq!(session["question"], Value::Null);
            assert_eq!(session["activity"], Value::Null);
        }
        assert_eq!(listed[0]["saved"], true);
        assert_eq!(listed[1]["saved"], false);
        assert!(agent.reopening("a", true));
        assert_eq!(agent.state()["sessions"][0]["reopening"], true);
        agent.loaded("a", "/p", None, None);
        let listed = agent.state()["sessions"].clone();
        assert_eq!(listed[0]["exited"], false);
        assert_eq!(listed[0]["reopening"], false);
        assert_eq!(listed[0]["saved"], true);
        assert_eq!(listed[1]["exited"], true);
        // Only an exited session is reopened.
        assert!(!agent.reopening("a", true));
        assert!(agent.reopening("b", true));
        agent.exited(None);
        assert_eq!(agent.state()["sessions"][1]["reopening"], false);
    }

    #[test]
    fn an_answer_goes_once() {
        let agent = agent();
        agent.received(r#"{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{"sessionId":"a"}}"#);
        assert_eq!(agent.state()["asked"][0]["id"], 7);
        let result = json!({"result": {"outcome": {"outcome": "cancelled"}}});
        assert!(agent.answer(&json!(7), result.clone()).is_ok());
        assert!(agent.answer(&json!(7), result).is_err());
        assert_eq!(agent.state()["asked"], json!([]));
    }

    #[test]
    fn a_request_under_a_finished_call_keeps_only_what_it_asks() {
        let agent = agent();
        let ask = |id: u64| {
            let call = r#"{"toolCallId":"call-1","title":"seq 1 12","rawInput":{"command":"seq 1 12"},"content":[{"type":"content","content":{"type":"text","text":"Run it?"}}]}"#;
            agent.received(&format!(r#"{{"jsonrpc":"2.0","id":{id},"method":"session/request_permission","params":{{"sessionId":"a","toolCall":{call}}}}}"#));
            agent.state()["asked"].as_array().unwrap().last().unwrap()["params"]["toolCall"].clone()
        };
        let update = |fields: &str| {
            agent.received(&format!(r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"a","update":{{"toolCallId":"call-1",{fields}}}}}}}"#));
        };
        update(r#""sessionUpdate":"tool_call","title":"seq 1 12","status":"pending""#);
        assert_eq!(ask(1)["title"], "seq 1 12");
        update(r#""sessionUpdate":"tool_call_update","status":"completed""#);
        let asked = ask(2);
        assert_eq!(asked["title"], Value::Null);
        assert_eq!(asked["rawInput"], Value::Null);
        assert_eq!(asked["content"][0]["content"]["text"], "Run it?");
        // The id given again to a new call, after a move in the tree.
        update(r#""sessionUpdate":"tool_call","title":"seq 1 12","status":"pending""#);
        assert_eq!(ask(3)["title"], "seq 1 12");
    }

    #[test]
    fn a_completed_page_is_no_longer_asked() {
        let agent = agent();
        agent.received(r#"{"jsonrpc":"2.0","id":3,"method":"elicitation/create","params":{"mode":"url","elicitationId":"sign-in-1","url":"https://x.example/"}}"#);
        agent.received(r#"{"jsonrpc":"2.0","id":4,"method":"elicitation/create","params":{"mode":"url","elicitationId":"sign-in-2","url":"https://x.example/"}}"#);
        agent.received(r#"{"jsonrpc":"2.0","method":"elicitation/complete","params":{"elicitationId":"sign-in-1"}}"#);
        assert_eq!(agent.state()["asked"].as_array().unwrap().len(), 1);
        assert_eq!(agent.state()["asked"][0]["id"], 4);
    }

    #[test]
    fn a_sign_in_page_names_its_method() {
        let agent = agent();
        let id = agent.next_id() + 1;
        agent.lock().signing.insert(id, json!("chatgpt"));
        let page = format!(
            r#"{{"jsonrpc":"2.0","id":3,"method":"elicitation/create","params":{{"requestId":{id},"mode":"url","elicitationId":"sign-in-1","url":"https://x.example/"}}}}"#
        );
        agent.received(&page);
        agent.received(r#"{"jsonrpc":"2.0","id":4,"method":"elicitation/create","params":{"requestId":99,"mode":"url","elicitationId":"sign-in-2","url":"https://x.example/"}}"#);
        let asked = agent.state()["asked"].clone();
        assert_eq!(asked[0]["methodId"], "chatgpt");
        assert_eq!(asked[1]["methodId"], Value::Null);
    }

    #[test]
    fn a_withdrawn_request_is_forgotten() {
        let agent = agent();
        agent.received(r#"{"jsonrpc":"2.0","id":"x","method":"elicitation/create","params":{"sessionId":"a"}}"#);
        agent.received(
            r#"{"jsonrpc":"2.0","method":"$/cancel_request","params":{"requestId":"x"}}"#,
        );
        assert_eq!(agent.state()["asked"], json!([]));
    }
}
