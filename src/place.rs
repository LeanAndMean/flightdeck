//! Where a session is, as Scramjet's footer names it: its directory with `~` for the home
//! directory, then the Git branch checked out there.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The place shown, and the branch checked out there if one is.
pub fn place(cwd: &str) -> (String, Option<String>) {
    let root = Path::new(cwd);
    if !root.is_absolute() {
        return (cwd.to_owned(), None);
    }
    let home = std::env::home_dir().filter(|home| home.parent().is_some());
    let shown = tilde(root, home.as_deref());
    match branch(root) {
        Some(branch) => {
            let shown = format!("{shown} ({branch})");
            (shown, Some(branch).filter(|branch| branch != "detached"))
        }
        None => (shown, None),
    }
}

fn tilde(path: &Path, home: Option<&Path>) -> String {
    match home.and_then(|home| path.strip_prefix(home).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_owned(),
        Some(rest) => Path::new("~").join(rest).display().to_string(),
        None => path.display().to_string(),
    }
}

/// The branch the nearest repository has checked out, `detached` when none is: the `HEAD` of
/// the nearest `.git` directory, or of the directory a `.git` file names (a worktree's).
fn branch(root: &Path) -> Option<String> {
    let (head, repository) = head(root)?;
    let text = std::fs::read_to_string(head).ok()?;
    Some(match text.trim().strip_prefix("ref: refs/heads/") {
        // A reftable repository names its branch only through Git.
        Some(".invalid") => symbolic_ref(&repository).unwrap_or_else(|| "detached".to_owned()),
        Some(branch) => branch.to_owned(),
        None => "detached".to_owned(),
    })
}

fn head(root: &Path) -> Option<(PathBuf, PathBuf)> {
    for directory in root.ancestors() {
        let git = directory.join(".git");
        let Ok(metadata) = std::fs::metadata(&git) else {
            continue;
        };
        let git_directory = if metadata.is_file() {
            let text = std::fs::read_to_string(&git).ok()?;
            directory.join(text.trim().strip_prefix("gitdir: ")?.trim())
        } else if metadata.is_dir() {
            git
        } else {
            continue;
        };
        let file = git_directory.join("HEAD");
        return file.exists().then(|| (file, directory.to_owned()));
    }
    None
}

fn symbolic_ref(repository: &Path) -> Option<String> {
    let output = Command::new("git")
        .args([
            "--no-optional-locks",
            "symbolic-ref",
            "--quiet",
            "--short",
            "HEAD",
        ])
        .current_dir(repository)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (output.status.success() && !branch.is_empty()).then_some(branch)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("flightdeck-place-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_home_directory_is_a_tilde() {
        let home = Path::new("/home/me");
        assert_eq!(tilde(home, Some(home)), "~");
        assert_eq!(tilde(&home.join("repos/x"), Some(home)), "~/repos/x");
        assert_eq!(tilde(Path::new("/home/meet"), Some(home)), "/home/meet");
        assert_eq!(tilde(Path::new("/srv/x"), None), "/srv/x");
    }

    #[test]
    fn the_branch_is_the_nearest_repositorys() {
        let dir = scratch("branch");
        std::fs::create_dir_all(dir.join("repo/.git")).unwrap();
        std::fs::create_dir_all(dir.join("repo/src")).unwrap();
        std::fs::write(dir.join("repo/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
        assert_eq!(branch(&dir.join("repo/src")).as_deref(), Some("main"));
        std::fs::write(dir.join("repo/.git/HEAD"), "0123abcd\n").unwrap();
        assert_eq!(branch(&dir.join("repo")).as_deref(), Some("detached"));

        std::fs::create_dir_all(dir.join("repo/.git/worktrees/w")).unwrap();
        std::fs::write(
            dir.join("repo/.git/worktrees/w/HEAD"),
            "ref: refs/heads/topic\n",
        )
        .unwrap();
        std::fs::create_dir_all(dir.join("w")).unwrap();
        std::fs::write(
            dir.join("w/.git"),
            format!("gitdir: {}\n", dir.join("repo/.git/worktrees/w").display()),
        )
        .unwrap();
        assert_eq!(branch(&dir.join("w")).as_deref(), Some("topic"));

        let plain = dir.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let (shown, branch) = place(plain.to_str().unwrap());
        assert!(!shown.ends_with(')') && branch.is_none(), "{shown}");
        assert_eq!(place(""), (String::new(), None));
        assert!(
            place(dir.join("repo").to_str().unwrap()).1.is_none(),
            "detached"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
