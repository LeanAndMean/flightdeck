//! The entries a path typed in the message box completes to, as the full screen's Tab lists
//! them (Scramjet's `completion.rs`, `Completion::path`).

use serde_json::{Value, json};
use std::fs;
use std::path::Path;

/// The entries of `directory` (as typed: `~/` for home, else under `cwd` unless absolute) whose
/// names start with `name` ignoring case, directories first (a link to one counts), then by name
/// ignoring case. `None` when the directory cannot be read.
pub fn entries(cwd: &Path, directory: &str, name: &str) -> Option<Vec<Value>> {
    let directory = match directory.strip_prefix("~/") {
        Some(rest) => std::env::home_dir()?.join(rest),
        None => cwd.join(directory),
    };
    let name = name.to_lowercase();
    let mut found: Vec<(bool, String)> = fs::read_dir(directory)
        .ok()?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let file = entry.file_name().into_string().ok()?;
            if !file.to_lowercase().starts_with(&name) {
                return None;
            }
            let kind = entry.file_type().ok()?;
            Some((
                kind.is_dir() || kind.is_symlink() && entry.path().is_dir(),
                file,
            ))
        })
        .collect();
    found.sort_by_cached_key(|(directory, file)| (!directory, file.to_lowercase()));
    let entries = found
        .into_iter()
        .map(|(directory, name)| json!({"name": name, "directory": directory}));
    Some(entries.collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_listed_as_the_full_screen_lists_them() {
        let root = std::env::temp_dir().join(format!("flightdeck-paths-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("Alpha-dir")).unwrap();
        for file in ["alpine.txt", "also.txt", "beta", "Alpha-dir/inner.rs"] {
            fs::write(root.join(file), "").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("Alpha-dir"), root.join("link")).unwrap();
        let names = |directory: &str, name: &str| {
            entries(&root, directory, name).map(|found| {
                (found.iter())
                    .map(|entry| {
                        let name = entry["name"].as_str().unwrap();
                        match entry["directory"].as_bool().unwrap() {
                            true => format!("{name}/"),
                            false => name.to_owned(),
                        }
                    })
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            names("", "AL").unwrap(),
            ["Alpha-dir/", "alpine.txt", "also.txt"]
        );
        assert_eq!(names("./Alpha-dir/", "").unwrap(), ["inner.rs"]);
        #[cfg(unix)]
        assert_eq!(names("", "li").unwrap(), ["link/"]);
        let absolute = format!("{}/", root.display());
        assert_eq!(names(&absolute, "b").unwrap(), ["beta"]);
        assert!(names("", "nothing").unwrap().is_empty());
        assert!(names("missing/", "a").is_none());
        assert!(names("~/", "").is_some());
        fs::remove_dir_all(&root).unwrap();
    }
}
