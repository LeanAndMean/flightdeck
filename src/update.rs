//! `flightdeck update`: the newest release of the public `LeanAndMean/flightdeck` replaces this
//! program, downloaded over HTTPS. The archive is checked against the release's `SHA256SUMS` and
//! the program in it must run and say the release's version before it is renamed into place.
//! A daily check of the release list tells the page when a newer one is out.

use axum::body::Body;
use axum::http::{Request, header};
use flate2::read::GzDecoder;
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::TcpStream;

const REPOSITORY: &str = "LeanAndMean/flightdeck";
const RELEASES: &str = "https://api.github.com/repos/LeanAndMean/flightdeck/releases?per_page=100";
const PROGRAM: &str = if cfg!(windows) {
    "flightdeck.exe"
} else {
    "flightdeck"
};
const CHECK_EVERY: u64 = 24 * 60 * 60;
const REDIRECTS: usize = 5;

/// `FLIGHTDECK_RELEASES` names another release list, for tests and the journey.
pub fn releases() -> String {
    std::env::var("FLIGHTDECK_RELEASES").unwrap_or_else(|_| RELEASES.to_owned())
}

/// The newest release the daily check found, whatever this program's version.
pub type Latest = Arc<Mutex<Option<String>>>;

/// The newest release when it is newer than `current`.
pub fn newer(latest: &Latest, current: &str) -> Option<String> {
    let latest = latest.lock().unwrap().clone()?;
    let running = Version::parse(current).ok()?;
    let found = Version::parse(&latest).ok()?;
    found.cmp_precedence(&running).is_gt().then_some(latest)
}

/// Looks at `file` (`version.json`) each hour for the life of the server, checks the release list
/// when its last check is a day old, and keeps what it found in `latest`.
pub async fn daily(latest: Latest, file: PathBuf, releases: String) {
    loop {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |at| at.as_secs());
        *latest.lock().unwrap() = look(&file, &releases, now).await;
        tokio::time::sleep(Duration::from_secs(60 * 60)).await;
    }
}

/// The newest release `file` records, checked again first when due. A failed check keeps the
/// version found before and says why, so it is tried again a day later rather than each hour.
async fn look(file: &Path, releases: &str, now: u64) -> Option<String> {
    let last: Value = std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let due = match last["checked"].as_u64() {
        Some(checked) => checked > now || now - checked >= CHECK_EVERY,
        None => true,
    };
    if !due {
        return last["latest"].as_str().map(str::to_owned);
    }
    let what = format!("{REPOSITORY}'s release list");
    let found = get(&what, releases, 16 << 20, Duration::from_secs(10))
        .await
        .and_then(|listed| {
            let listed: Value = serde_json::from_slice(&listed)
                .map_err(|error| format!("{what} is not JSON: {error}"))?;
            Ok(newest(&listed).map(|(version, _)| version.to_string()))
        });
    let record = match found {
        Ok(latest) => json!({"checked": now, "latest": latest}),
        Err(error) => json!({"checked": now, "latest": last["latest"], "error": error}),
    };
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let written = file.with_extension(format!("json.new-{}", std::process::id()));
    if std::fs::write(&written, format!("{record:#}\n")).is_ok() {
        let _ = std::fs::rename(&written, file);
    }
    record["latest"].as_str().map(str::to_owned)
}

/// `flightdeck update`: what it did, or why nothing was replaced.
pub async fn update_self() -> Result<String, String> {
    let program =
        std::env::current_exe().map_err(|error| format!("cannot find this program: {error}"))?;
    replace(
        &releases(),
        &program,
        env!("CARGO_PKG_VERSION"),
        std::env::consts::ARCH,
    )
    .await
}

/// The release archive for `version` on this platform, as the release workflow names it.
fn archive_name(version: &str, arch: &str) -> String {
    format!(
        "flightdeck-{version}-{arch}-{}.tar.gz",
        std::env::consts::OS
    )
}

async fn replace(
    releases: &str,
    program: &Path,
    current: &str,
    arch: &str,
) -> Result<String, String> {
    let running =
        Version::parse(current).map_err(|error| format!("this version {current:?}: {error}"))?;
    let what = format!("{REPOSITORY}'s release list");
    let listed = get(&what, releases, 16 << 20, Duration::from_secs(30)).await?;
    let listed: Value =
        serde_json::from_slice(&listed).map_err(|error| format!("{what} is not JSON: {error}"))?;
    let Some((newest, release)) = newest(&listed) else {
        return Ok(format!(
            "flightdeck {current} is up to date ({REPOSITORY} has no release)"
        ));
    };
    let tag = release["tag_name"].as_str().unwrap_or_default();
    if newest.cmp_precedence(&running).is_le() {
        return Ok(format!(
            "flightdeck {current} is up to date (newest release {tag})"
        ));
    }
    let latest = newest.to_string();
    let name = archive_name(&latest, arch);
    let asset = |file: &str| {
        let assets = release["assets"].as_array().into_iter().flatten();
        let mut found = assets.filter(|asset| asset["name"] == file);
        found.find_map(|asset| asset["browser_download_url"].as_str())
    };
    let Some(url) = asset(&name) else {
        return Err(format!(
            "release {tag} of {REPOSITORY} has no {name} for this platform"
        ));
    };
    let sums = asset("SHA256SUMS")
        .ok_or_else(|| format!("release {tag} has no SHA256SUMS; nothing was replaced"))?;
    for linked in [url, sums] {
        if !secure_enough(releases, linked) {
            return Err(format!(
                "release {tag} links {linked}, not over HTTPS; nothing was replaced"
            ));
        }
    }
    let what = format!("SHA256SUMS of release {tag}");
    let sums = get(&what, sums, 1 << 20, Duration::from_secs(30)).await?;
    let what = format!("{name} of release {tag}");
    let archive = get(&what, url, 256 << 20, Duration::from_secs(600)).await?;
    checked(&String::from_utf8_lossy(&sums), &archive, &name, tag)?;
    let bytes = unpacked(&archive, PROGRAM)
        .ok_or_else(|| format!("{name} holds no {PROGRAM}; nothing was replaced"))?;
    let new = program.with_file_name(format!(".{PROGRAM}.new-{}", std::process::id()));
    let result = write_program(&new, &bytes)
        .map_err(|error| format!("cannot write {}: {error}", new.display()))
        .and_then(|()| check_version(&new, &latest))
        .and_then(|()| swap(&new, program));
    if result.is_err() {
        let _ = std::fs::remove_file(&new);
    }
    result?;
    Ok(format!(
        "Updated flightdeck: {current}..{latest} ({}). A running server keeps {current} until \
         restarted; its sessions stay saved, to reopen",
        program.display()
    ))
}

/// The newest of the `listed` releases with its version, prereleases included: Flightdeck's are
/// all prereleases until one is called stable.
fn newest(listed: &Value) -> Option<(Version, &Value)> {
    let releases = listed
        .as_array()?
        .iter()
        .filter(|release| release["draft"] != true);
    let versions = releases.filter_map(|release| {
        let tag = release["tag_name"].as_str()?;
        Some((
            Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?,
            release,
        ))
    });
    versions.max_by(|a, b| a.0.cmp_precedence(&b.0))
}

/// Fails unless `archive`'s SHA-256 is the one `sums` lists for `name`.
fn checked(sums: &str, archive: &[u8], name: &str, tag: &str) -> Result<(), String> {
    let expected = sums
        .lines()
        .find_map(|line| {
            let (hash, file) = line.split_once(char::is_whitespace)?;
            (file.trim_start().trim_start_matches('*') == name).then(|| hash.to_ascii_lowercase())
        })
        .ok_or_else(|| format!("SHA256SUMS of release {tag} does not list {name}"))?;
    let actual: String = Sha256::digest(archive)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    match actual == expected {
        true => Ok(()),
        false => Err(format!(
            "{name} does not match its checksum in SHA256SUMS; nothing was replaced"
        )),
    }
}

/// The file `name` in a gzipped tar archive, at its top or in a directory.
fn unpacked(archive: &[u8], name: &str) -> Option<Vec<u8>> {
    let mut tar = Vec::new();
    GzDecoder::new(archive).read_to_end(&mut tar).ok()?;
    let mut rest = tar.as_slice();
    while rest.len() >= 512 && rest[..512].iter().any(|&byte| byte != 0) {
        let (head, after) = rest.split_at(512);
        let field = |range: std::ops::Range<usize>| {
            let bytes = &head[range];
            let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
            String::from_utf8_lossy(&bytes[..end]).into_owned()
        };
        let size = u64::from_str_radix(field(124..136).trim(), 8).ok()? as usize;
        let path = match field(345..500) {
            prefix if prefix.is_empty() => field(0..100),
            prefix => format!("{prefix}/{}", field(0..100)),
        };
        let regular = matches!(head[156], b'0' | 0);
        let data = after.get(..size)?;
        if regular && path.rsplit('/').next() == Some(name) {
            return Some(data.to_vec());
        }
        rest = after.get(size.div_ceil(512) * 512..)?;
    }
    None
}

fn write_program(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o755);
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn check_version(new: &Path, latest: &str) -> Result<(), String> {
    // A process another thread forks while the file is open for writing keeps it busy until it
    // execs (ETXTBSY).
    let mut tries = 0;
    let output = loop {
        let ran = Command::new(new)
            .arg("--version")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output();
        match ran {
            Err(error) if cfg!(unix) && error.raw_os_error() == Some(26) && tries < 20 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            ran => {
                break ran.map_err(|error| {
                    format!("the downloaded program does not run here: {error}")
                })?;
            }
        }
    };
    let said = String::from_utf8_lossy(&output.stdout);
    match output.status.success() && said.trim() == format!("flightdeck {latest}") {
        true => Ok(()),
        false => Err(format!(
            "the downloaded program says {:?} rather than flightdeck {latest}; nothing was replaced",
            said.trim()
        )),
    }
}

/// Renames `new` over `program`; Windows keeps a running `.exe` from being replaced or removed,
/// not from being renamed, so it is moved aside first to a free `.old` name. Those left by
/// earlier updates are removed here once nothing still runs them.
fn swap(new: &Path, program: &Path) -> Result<(), String> {
    let failed = |error: io::Error| format!("cannot replace {}: {error}", program.display());
    if cfg!(windows) {
        let name = program.file_name().unwrap_or_default().to_string_lossy();
        let aside = |n: usize| match n {
            0 => program.with_file_name(format!("{name}.old")),
            n => program.with_file_name(format!("{name}.old-{n}")),
        };
        for n in 0..100 {
            let _ = std::fs::remove_file(aside(n));
        }
        let old = (0..100)
            .map(aside)
            .find(|old| std::fs::symlink_metadata(old).is_err())
            .ok_or_else(|| {
                format!(
                    "cannot replace {}: 100 earlier copies still run",
                    program.display()
                )
            })?;
        std::fs::rename(program, &old).map_err(failed)?;
        if let Err(error) = std::fs::rename(new, program) {
            let _ = std::fs::rename(&old, program);
            return Err(failed(error));
        }
        return Ok(());
    }
    std::fs::rename(new, program).map_err(failed)
}

/// `url`'s body, following redirects (never from HTTPS to plain HTTP), within `limit` bytes and
/// `timeout`.
async fn get(what: &str, url: &str, limit: usize, timeout: Duration) -> Result<Vec<u8>, String> {
    let mut url = url.to_owned();
    for _ in 0..=REDIRECTS {
        let fetched = tokio::time::timeout(timeout, fetch(what, &url, limit)).await;
        let (status, location, body) =
            fetched.map_err(|_| format!("{what}: no answer in {} s", timeout.as_secs()))??;
        match status {
            200..=299 => return Ok(body),
            301 | 302 | 303 | 307 | 308 => url = redirected(what, &url, location)?,
            status => return Err(format!("{what} answered HTTP {status}")),
        }
    }
    Err(format!("{what} redirected more than {REDIRECTS} times"))
}

type Fetched = (u16, Option<String>, Vec<u8>);

async fn fetch(what: &str, url: &str, limit: usize) -> Result<Fetched, String> {
    let failed = |error: String| format!("{what}: {error}");
    let (https, rest) = match (url.strip_prefix("https://"), url.strip_prefix("http://")) {
        (Some(rest), _) => (true, rest),
        (_, Some(rest)) => (false, rest),
        _ => return Err(failed(format!("not an http(s) URL: {url}"))),
    };
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let (host, port) = match authority.rfind(':') {
        Some(colon) if !authority[colon..].contains(']') => {
            let port = authority[colon + 1..]
                .parse()
                .map_err(|_| failed(url.into()))?;
            (&authority[..colon], port)
        }
        _ => (authority, if https { 443 } else { 80 }),
    };
    let host = host.trim_matches(['[', ']']);
    let request = Request::get(if path.is_empty() { "/" } else { path })
        .header(header::HOST, authority)
        .header(
            header::USER_AGENT,
            concat!("flightdeck/", env!("CARGO_PKG_VERSION")),
        )
        .header(header::ACCEPT, "application/vnd.github+json")
        .body(Body::empty())
        .map_err(|error| failed(error.to_string()))?;
    let stream = (TcpStream::connect((host, port)).await)
        .map_err(|error| failed(format!("{authority}: {error}")))?;
    let response = if https {
        let name = rustls::pki_types::ServerName::try_from(host.to_owned())
            .map_err(|error| failed(error.to_string()))?;
        let stream = (crate::peers::tls()?.connect(name, stream).await)
            .map_err(|error| failed(format!("{authority}: {error}")))?;
        crate::peers::exchange(stream, request).await
    } else {
        crate::peers::exchange(stream, request).await
    }
    .map_err(failed)?;
    let status = response.status().as_u16();
    let location = (response.headers().get(header::LOCATION))
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = axum::body::to_bytes(Body::new(response.into_body()), limit)
        .await
        .map_err(|error| failed(format!("{error} (more than {limit} bytes?)")))?;
    Ok((status, location, body.to_vec()))
}

/// Where a redirect from `from` to `location` leads: an absolute URL, or a path on the same
/// host; never from HTTPS to plain HTTP.
fn redirected(what: &str, from: &str, location: Option<String>) -> Result<String, String> {
    let location = location.ok_or_else(|| format!("{what} redirected nowhere"))?;
    if secure_enough(from, &location) {
        return Ok(location);
    }
    if location.starts_with('/') && !location.starts_with("//") {
        let scheme = from.find("://").map_or(0, |at| at + 3);
        let origin = from[scheme..]
            .find('/')
            .map_or(from, |at| &from[..scheme + at]);
        return Ok(format!("{origin}{location}"));
    }
    Err(format!(
        "{what} redirected to {location}, which is not followed"
    ))
}

/// HTTPS always, plain HTTP only from a page that was itself plain HTTP.
fn secure_enough(from: &str, to: &str) -> bool {
    to.starts_with("https://") || (to.starts_with("http://") && from.starts_with("http://"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::io::{BufRead, BufReader};
    use std::os::unix::fs::PermissionsExt;

    struct Release {
        directory: PathBuf,
        releases: String,
        program: PathBuf,
        requests: Arc<Mutex<Vec<String>>>,
    }

    impl Drop for Release {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }

    /// A scratch directory holding the program to replace, and a local server listing a draft,
    /// an older release and the release of `tag`, whose program prints `says` and whose assets
    /// redirect to where their files are, as GitHub's do.
    fn release(test: &str, tag: &str, says: &str, sums: impl Fn(&str) -> String) -> Release {
        let directory = std::env::temp_dir().join(format!(
            "flightdeck-update-test-{test}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        let (stage, assets) = (directory.join("stage"), directory.join("assets"));
        fs::create_dir_all(&stage).unwrap();
        fs::create_dir_all(&assets).unwrap();
        let staged = stage.join(PROGRAM);
        fs::write(&staged, format!("#!/bin/sh\necho {says}\n")).unwrap();
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o755)).unwrap();
        let licenses = stage.join("flightdeck-licenses");
        fs::create_dir_all(&licenses).unwrap();
        fs::write(licenses.join("LICENSE"), "Apache License\n").unwrap();
        fs::write(
            licenses.join("THIRD_PARTY_NOTICES"),
            "THIRD-PARTY NOTICES\n",
        )
        .unwrap();
        let name = archive_name(tag.trim_start_matches('v'), "x86_64");
        let made = Command::new("tar")
            .arg("-czf")
            .arg(assets.join(&name))
            .arg("-C")
            .arg(&stage)
            .arg(PROGRAM)
            .arg("flightdeck-licenses")
            .status()
            .unwrap();
        assert!(made.success());
        let hash: String = Sha256::digest(fs::read(assets.join(&name)).unwrap())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        fs::write(
            assets.join("SHA256SUMS"),
            sums(&format!("{hash}  {name}\n")),
        )
        .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let asset = |file: &str| json!({"name": file, "browser_download_url": format!("{base}/download/{tag}/{file}")});
        let listing = json!([
            {"tag_name": "v99.0.0", "draft": true, "assets": [asset(&name)]},
            {"tag_name": tag, "prerelease": true, "assets": [asset(&name), asset("SHA256SUMS")]},
            {"tag_name": "v0.1.0", "assets": []},
        ]);
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (served, logged) = (assets.clone(), requests.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let request = lines.next().unwrap().unwrap();
                while lines.next().is_some_and(|line| !line.unwrap().is_empty()) {}
                let path = request.split(' ').nth(1).unwrap().to_owned();
                logged.lock().unwrap().push(path.clone());
                let (status, header, body) = match path.split('/').collect::<Vec<_>>()[..] {
                    ["", "releases"] => (200, String::new(), listing.to_string().into_bytes()),
                    ["", "download", _, file] => {
                        (302, format!("Location: /assets/{file}\r\n"), vec![])
                    }
                    ["", "assets", file] => {
                        (200, String::new(), fs::read(served.join(file)).unwrap())
                    }
                    _ => (404, String::new(), vec![]),
                };
                let head = format!(
                    "HTTP/1.1 {status} X\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        let program = directory.join(PROGRAM);
        fs::write(&program, "old").unwrap();
        Release {
            directory,
            releases: format!("{base}/releases"),
            program,
            requests,
        }
    }

    fn requests(release: &Release) -> Vec<String> {
        release.requests.lock().unwrap().clone()
    }

    fn leftovers(release: &Release) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&release.directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn a_newer_release_replaces_the_program_after_its_checks() {
        for (test, tag, running) in [
            ("newer", "v0.103.0", "0.102.0"),
            ("major", "v1.0.0", "0.140.0"),
            ("alpha", "v1.0.0-alpha.10", "1.0.0-alpha.9"),
        ] {
            let latest = &tag[1..];
            let release = release(test, tag, &format!("flightdeck {latest}"), str::to_owned);
            let said = replace(&release.releases, &release.program, running, "x86_64")
                .await
                .unwrap();
            assert!(
                said.starts_with(&format!("Updated flightdeck: {running}..{latest} (")),
                "{said}"
            );
            assert_eq!(
                fs::read_to_string(&release.program).unwrap(),
                format!("#!/bin/sh\necho flightdeck {latest}\n")
            );
            let mode = fs::metadata(&release.program).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o755);
            let name = archive_name(latest, "x86_64");
            assert_eq!(
                requests(&release),
                [
                    "/releases".to_owned(),
                    format!("/download/{tag}/SHA256SUMS"),
                    "/assets/SHA256SUMS".to_owned(),
                    format!("/download/{tag}/{name}"),
                    format!("/assets/{name}"),
                ]
            );
            assert_eq!(leftovers(&release), ["assets", PROGRAM, "stage"]);
        }
    }

    #[tokio::test]
    async fn the_same_or_an_older_release_downloads_nothing() {
        for (test, tag, running) in [
            ("same", "v0.102.0", "0.102.0"),
            ("older", "v0.102.0", "0.103.0"),
            ("final", "v1.0.0-alpha.3", "1.0.0"),
        ] {
            let release = release(test, tag, "flightdeck x", str::to_owned);
            let said = replace(&release.releases, &release.program, running, "x86_64")
                .await
                .unwrap();
            assert_eq!(
                said,
                format!("flightdeck {running} is up to date (newest release {tag})")
            );
            assert_eq!(fs::read_to_string(&release.program).unwrap(), "old");
            assert_eq!(requests(&release), ["/releases"]);
        }
    }

    #[tokio::test]
    async fn a_wrong_checksum_or_version_replaces_nothing() {
        let wrong_hash = |line: &str| format!("{}{}", "0".repeat(64), &line[64..]);
        let other_file = |line: &str| line.replace("flightdeck-", "other-");
        type Sums<'a> = &'a dyn Fn(&str) -> String;
        let cases: [(&str, &str, Sums, &str); 3] = [
            (
                "hash",
                "flightdeck 0.103.0",
                &wrong_hash,
                "does not match its checksum in SHA256SUMS",
            ),
            (
                "listed",
                "flightdeck 0.103.0",
                &other_file,
                "SHA256SUMS of release v0.103.0 does not list",
            ),
            (
                "says",
                "flightdeck 0.102.0",
                &str::to_owned,
                "the downloaded program says \"flightdeck 0.102.0\" rather than flightdeck 0.103.0",
            ),
        ];
        for (test, says, sums, problem) in cases {
            let release = release(test, "v0.103.0", says, sums);
            let error = replace(&release.releases, &release.program, "0.102.0", "x86_64")
                .await
                .unwrap_err();
            assert!(error.contains(problem), "{test}: {error}");
            assert_eq!(fs::read_to_string(&release.program).unwrap(), "old");
            assert_eq!(leftovers(&release), ["assets", PROGRAM, "stage"]);
        }
    }

    #[tokio::test]
    async fn a_release_without_this_platform_or_an_unreachable_list_says_so() {
        let release = release("platform", "v0.103.0", "flightdeck 0.103.0", str::to_owned);
        let error = replace(&release.releases, &release.program, "0.102.0", "riscv64")
            .await
            .unwrap_err();
        assert_eq!(
            error,
            format!(
                "release v0.103.0 of LeanAndMean/flightdeck has no {} for this platform",
                archive_name("0.103.0", "riscv64")
            )
        );
        let gone = release.releases.replace("/releases", "/gone");
        let error = replace(&gone, &release.program, "0.102.0", "x86_64")
            .await
            .unwrap_err();
        assert_eq!(
            error,
            "LeanAndMean/flightdeck's release list answered HTTP 404"
        );
        assert_eq!(fs::read_to_string(&release.program).unwrap(), "old");
    }

    #[tokio::test]
    async fn the_daily_check_reads_the_list_once_a_day() {
        let release = release("daily", "v0.103.0", "flightdeck 0.103.0", str::to_owned);
        let file = release.directory.join("state/version.json");
        let read = || serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(
            look(&file, &release.releases, 1000).await.as_deref(),
            Some("0.103.0")
        );
        assert_eq!(read(), json!({"checked": 1000, "latest": "0.103.0"}));
        let later = look(&file, &release.releases, 1000 + CHECK_EVERY - 1).await;
        assert_eq!(later.as_deref(), Some("0.103.0"));
        assert_eq!(requests(&release), ["/releases"]);
        let gone = release.releases.replace("/releases", "/gone");
        let failed = look(&file, &gone, 1000 + CHECK_EVERY).await;
        assert_eq!(failed.as_deref(), Some("0.103.0"));
        assert_eq!(
            read(),
            json!({
                "checked": 1000 + CHECK_EVERY,
                "latest": "0.103.0",
                "error": "LeanAndMean/flightdeck's release list answered HTTP 404",
            })
        );
        look(&file, &release.releases, 500).await;
        assert_eq!(read()["checked"], 500, "a clock set back checks again");
        fs::write(&file, "{not json").unwrap();
        assert_eq!(
            look(&file, &release.releases, 600).await.as_deref(),
            Some("0.103.0")
        );
        let latest: Latest = Arc::new(Mutex::new(Some("0.103.0".into())));
        assert_eq!(newer(&latest, "0.102.0").as_deref(), Some("0.103.0"));
        for current in ["0.103.0", "0.104.0", "not a version"] {
            assert_eq!(newer(&latest, current), None, "{current}");
        }
    }

    #[test]
    fn the_newest_is_by_version_drafts_left_out() {
        let newest = |tags: Value| newest(&tags).map(|(version, _)| version.to_string());
        let tags = json!([
            {"tag_name": "v1.0.0-alpha.9"},
            {"tag_name": "v1.0.0-alpha.10", "prerelease": true},
            {"tag_name": "v0.117.0"},
            {"tag_name": "v3.0.0", "draft": true},
            {"tag_name": "not-a-version"},
        ]);
        assert_eq!(newest(tags).unwrap(), "1.0.0-alpha.10");
        assert_eq!(newest(json!([])), None);
    }

    #[test]
    fn redirects_never_go_from_https_to_http() {
        let to = |from: &str, location: &str| redirected("x", from, Some(location.into()));
        assert_eq!(to("https://a/b", "/c").unwrap(), "https://a/c");
        assert_eq!(to("https://a/b", "https://c/d").unwrap(), "https://c/d");
        assert!(to("https://a/b", "http://c/d").is_err());
        assert!(to("https://a/b", "//c/d").is_err());
        assert_eq!(to("http://a:1/b", "http://c/d").unwrap(), "http://c/d");
        assert!(!secure_enough("https://list", "http://c/archive"));
        assert!(secure_enough("https://list", "https://c/archive"));
        assert!(secure_enough("http://list", "http://c/archive"));
    }
}
