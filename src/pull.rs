//! Each project's open pull request on GitHub, as Scramjet's footer finds it: `origin` on
//! GitHub and exactly one open pull request from the branch in `gh pr list`; nothing in every
//! other case. Looked up for a project or branch newly seen and after a turn there ends, at most
//! every 10 s, as the full screen looks after each turn; a turn's end is the time its session
//! records, so one no state read saw running still counts.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::process::Command;

const TIMEOUT: Duration = Duration::from_secs(3);
const AGAIN: Duration = Duration::from_secs(10);

pub struct Pulls {
    known: Arc<Mutex<HashMap<String, Known>>>,
    gh: OsString,
}

#[derive(Default)]
struct Known {
    /// The branch the last lookup was for, and the pull request it found.
    found: Option<(String, Option<u64>)>,
    asked: Option<Instant>,
    looking: bool,
    /// The last turn's end in the project when it was last looked up.
    ended: Option<u64>,
}

/// An open session as the lookups see it: its directory, its branch if one is checked out, and
/// when its last turn ended.
pub struct Open<'a> {
    pub cwd: &'a str,
    pub branch: Option<&'a str>,
    pub ended: Option<u64>,
}

impl Pulls {
    pub fn new() -> Self {
        Self::with("gh")
    }

    fn with(gh: impl Into<OsString>) -> Self {
        Self {
            known: Arc::default(),
            gh: gh.into(),
        }
    }

    /// Each open session's pull request as last found, looking again where one is due; the
    /// projects no session is open in any more are forgotten.
    pub fn read(&self, open: &[Open]) -> Vec<Option<u64>> {
        let mut ended: HashMap<&str, Option<u64>> = HashMap::new();
        for session in open {
            let last = ended.entry(session.cwd).or_default();
            *last = (*last).max(session.ended);
        }
        let mut known = self.known.lock().unwrap_or_else(|e| e.into_inner());
        known.retain(|cwd, _| ended.contains_key(cwd.as_str()));
        let mut asked: Vec<&str> = Vec::new();
        for session in open {
            let Some(branch) = session.branch else {
                continue;
            };
            if asked.contains(&session.cwd) {
                continue;
            }
            asked.push(session.cwd);
            let last = ended[session.cwd];
            let entry = known.entry(session.cwd.to_owned()).or_default();
            let stale = entry.found.as_ref().is_none_or(|(read, _)| read != branch);
            let again = last > entry.ended && entry.asked.is_none_or(|at| at.elapsed() >= AGAIN);
            if entry.looking || !(stale || again) {
                continue;
            }
            entry.looking = true;
            entry.asked = Some(Instant::now());
            entry.ended = last;
            let (known, gh) = (self.known.clone(), self.gh.clone());
            let (cwd, branch) = (session.cwd.to_owned(), branch.to_owned());
            tokio::spawn(async move {
                let number = lookup(&cwd, &branch, &gh).await;
                let mut known = known.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(entry) = known.get_mut(&cwd) {
                    entry.found = Some((branch, number));
                    entry.looking = false;
                }
            });
        }
        (open.iter())
            .map(|session| match known.get(session.cwd)?.found.as_ref()? {
                (read, number) if Some(read.as_str()) == session.branch => *number,
                _ => None,
            })
            .collect()
    }
}

async fn lookup(cwd: &str, branch: &str, gh: &OsStr) -> Option<u64> {
    let remote = run("git".as_ref(), &["remote", "get-url", "origin"], cwd).await?;
    if !remote.contains("github.com") {
        return None;
    }
    let args = [
        "pr", "list", "--head", branch, "--state", "open", "--json", "number",
    ];
    one(&run(gh, &args, cwd).await?)
}

/// The number of the only pull request in `gh pr list`'s JSON.
fn one(listed: &str) -> Option<u64> {
    match serde_json::from_str::<serde_json::Value>(listed).ok()? {
        serde_json::Value::Array(pulls) if pulls.len() == 1 => pulls[0]["number"].as_u64(),
        _ => None,
    }
}

/// What `program` wrote, if it succeeded within `TIMEOUT`; killed when it does not.
async fn run(program: &OsStr, args: &[&str], cwd: &str) -> Option<String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(cwd)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    (output.status.success()).then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("flightdeck-pull-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("repo")).unwrap();
        dir
    }

    fn git(root: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(args)
            .current_dir(root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    /// A `gh` writing `listed`, counting its runs in `gh.log`.
    fn gh(dir: &Path, listed: &str) -> PathBuf {
        let script = dir.join("gh");
        let log = dir.join("gh.log");
        let body = format!("#!/bin/sh\necho \"$*\" >> '{}'\n{listed}\n", log.display());
        std::fs::write(&script, body).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    }

    fn runs(dir: &Path) -> usize {
        std::fs::read_to_string(dir.join("gh.log")).map_or(0, |log| log.lines().count())
    }

    async fn settled(pulls: &Pulls) {
        for _ in 0..200 {
            if pulls.known.lock().unwrap().values().all(|k| !k.looking) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("a lookup never ended");
    }

    #[tokio::test]
    async fn the_one_open_pull_request_of_a_github_branch() {
        let dir = scratch("github");
        let repo = dir.join("repo");
        git(&repo, &["init", "-q"]);
        let script = gh(&dir, "echo '[{\"number\":72}]'");
        let cwd = repo.to_str().unwrap();
        assert_eq!(
            lookup(cwd, "main", script.as_ref()).await,
            None,
            "no origin"
        );
        git(
            &repo,
            &["remote", "add", "origin", "https://gitlab.com/a/b"],
        );
        assert_eq!(lookup(cwd, "main", script.as_ref()).await, None);
        assert_eq!(runs(&dir), 0, "gh is not asked about GitLab");
        git(
            &repo,
            &["remote", "set-url", "origin", "git@github.com:a/b.git"],
        );
        assert_eq!(lookup(cwd, "main", script.as_ref()).await, Some(72));
        let log = std::fs::read_to_string(dir.join("gh.log")).unwrap();
        assert_eq!(log, "pr list --head main --state open --json number\n");
        for listed in [
            "echo '[]'",
            "echo '[{\"number\":1},{\"number\":2}]'",
            "echo nope",
        ] {
            gh(&dir, listed);
            assert_eq!(lookup(cwd, "main", script.as_ref()).await, None, "{listed}");
        }
        gh(&dir, "echo '[{\"number\":72}]'; exit 1");
        assert_eq!(
            lookup(cwd, "main", script.as_ref()).await,
            None,
            "gh failing"
        );
        gh(&dir, "exec sleep 30");
        let started = Instant::now();
        assert_eq!(lookup(cwd, "main", script.as_ref()).await, None);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "a hanging gh is stopped"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn looked_up_again_for_a_new_branch_and_after_a_turn() {
        let dir = scratch("again");
        let repo = dir.join("repo");
        git(&repo, &["init", "-q"]);
        git(
            &repo,
            &["remote", "add", "origin", "https://github.com/a/b"],
        );
        let pulls = Pulls::with(gh(&dir, "echo '[{\"number\":7}]'"));
        let cwd = repo.to_str().unwrap();
        let open = |branch, ended| [Open { cwd, branch, ended }];
        assert_eq!(pulls.read(&open(Some("main"), Some(100))), [None]);
        settled(&pulls).await;
        assert_eq!(pulls.read(&open(Some("main"), Some(100))), [Some(7)]);
        assert_eq!(pulls.read(&open(None, Some(100))), [None], "detached");
        assert_eq!(
            runs(&dir),
            1,
            "an earlier turn's end is not looked up again"
        );
        assert_eq!(pulls.read(&open(Some("topic"), Some(100))), [None]);
        settled(&pulls).await;
        assert_eq!(runs(&dir), 2, "a new branch");
        assert_eq!(pulls.read(&open(Some("topic"), Some(101))), [Some(7)]);
        assert_eq!(runs(&dir), 2, "a turn's end within 10 s of the last lookup");
        pulls.known.lock().unwrap().get_mut(cwd).unwrap().asked = Instant::now().checked_sub(AGAIN);
        pulls.read(&open(Some("topic"), Some(101)));
        settled(&pulls).await;
        assert_eq!(runs(&dir), 3, "that turn's end, once 10 s have passed");
        pulls.known.lock().unwrap().get_mut(cwd).unwrap().asked = Instant::now().checked_sub(AGAIN);
        pulls.read(&open(Some("topic"), Some(101)));
        settled(&pulls).await;
        assert_eq!(runs(&dir), 3, "no turn ended since");
        pulls.read(&open(Some("topic"), Some(160)));
        settled(&pulls).await;
        assert_eq!(runs(&dir), 4, "a turn no read saw running");
        pulls.read(&[]);
        assert!(pulls.known.lock().unwrap().is_empty(), "a project closed");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
