#!/bin/sh
# Installs Flightdeck from its newest GitHub release, prereleases included:
#   curl -fsSL https://raw.githubusercontent.com/LeanAndMean/flightdeck/master/install.sh | sh
# FLIGHTDECK_INSTALL_DIR names the directory (default ~/.local/bin); FLIGHTDECK_VERSION a release
# (0.103.3) instead of the newest. The archive is checked against the release's SHA256SUMS, and
# the program must run and say the release's version before it replaces anything. Downloads are
# HTTPS only. Nothing else is changed: when the directory is not first on PATH for flightdeck, the
# line to add to your shell's startup file is shown.
set -eu

repo=LeanAndMean/flightdeck
dir=${FLIGHTDECK_INSTALL_DIR:-$HOME/.local/bin}

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

command -v curl >/dev/null || fail "needs curl"
command -v tar >/dev/null || fail "needs tar"

# HTTPS only, redirects included, and no TLS before 1.2.
fetch() {
  curl --proto '=https' --tlsv1.2 "$@"
}

case $(uname -s) in
  Linux) os=linux ;;
  Darwin) os=macos ;;
  *) fail "no release for $(uname -s); on Windows, run install.ps1 in PowerShell" ;;
esac
case $(uname -m) in
  x86_64 | amd64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *) fail "no release for $(uname -m) on $os" ;;
esac
# A shell under Rosetta says x86_64 on an Apple silicon Mac, which runs the arm64 build natively.
if [ "$os" = macos ] && [ "$arch" = x86_64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ]; then
  arch=aarch64
fi

# A command run with sudo can leave the directory, or the one it would be made in, root's.
existing=$dir
while [ ! -e "$existing" ]; do existing=$(dirname "$existing"); done
if [ ! -w "$existing" ] || [ ! -x "$existing" ]; then
  # shellcheck disable=SC2012 # one path; stat differs between Linux and macOS
  owner=$(ls -ld "$existing" | awk '{ print $3 }')
  if [ "$owner" = "$(id -un)" ]; then
    fail "$existing is yours but not writable. Run this, then this installer again:
  chmod u+rwx '$existing'"
  fi
  case $existing in
    "$HOME"/*) fail "cannot write $existing: it is owned by $owner, not you (a command run with sudo most likely made it so). Run this, then this installer again:
  sudo chown -R \"\$USER\" '$existing'" ;;
    *) fail "cannot write $existing, owned by $owner: name a directory of your own in FLIGHTDECK_INSTALL_DIR" ;;
  esac
fi

if [ -n "${FLIGHTDECK_VERSION:-}" ]; then
  version=${FLIGHTDECK_VERSION#v}
else
  listed=$(fetch -fsSL "https://api.github.com/repos/$repo/releases?per_page=1") ||
    fail "could not read $repo's releases"
  version=$(printf '%s\n' "$listed" | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p' | head -n 1)
  [ -n "$version" ] || fail "$repo has no release"
fi

name=flightdeck-$version-$arch-$os.tar.gz
base=https://github.com/$repo/releases/download/v$version
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "Downloading $name"
status=$(fetch -sSL -o "$work/$name" -w '%{http_code}' "$base/$name") || fail "could not download $base/$name"
if [ "$status" = 404 ]; then
  fail "v$version has no release with $name: not every version in the changelog is released, and the releases and their archives are listed at https://github.com/$repo/releases"
fi
[ "$status" = 200 ] || fail "could not download $base/$name (HTTP $status)"
fetch -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS" || fail "could not download $base/SHA256SUMS"

expected=$(awk -v name="$name" '$2 == name || $2 == "*" name { print $1 }' "$work/SHA256SUMS")
[ -n "$expected" ] || fail "SHA256SUMS does not list $name"
if command -v sha256sum >/dev/null; then
  actual=$(sha256sum "$work/$name" | awk '{ print $1 }')
elif command -v shasum >/dev/null; then
  actual=$(shasum -a 256 "$work/$name" | awk '{ print $1 }')
else
  fail "needs sha256sum or shasum to check the download"
fi
[ "$actual" = "$expected" ] || fail "$name does not match its checksum in SHA256SUMS; nothing was installed"

tar -xzf "$work/$name" -C "$work" flightdeck
said=$("$work/flightdeck" --version 2>"$work/error") ||
  fail "the downloaded program does not run here (Linux's need glibc 2.31 or newer): $(cat "$work/error")"
[ "$said" = "flightdeck $version" ] || fail "the downloaded program says '$said' rather than flightdeck $version; nothing was installed"
said=$version

mkdir -p "$dir"
before=
if [ -x "$dir/flightdeck" ]; then
  before=$("$dir/flightdeck" --version 2>/dev/null | head -n 1 | sed 's/^flightdeck //' || true)
fi
# Renamed in from the same directory, so a running flightdeck keeps its file.
cp "$work/flightdeck" "$dir/.flightdeck.new"
mv -f "$dir/.flightdeck.new" "$dir/flightdeck"
echo "Installed Flightdeck $said as $dir/flightdeck"

found=$(command -v flightdeck || true)
if [ "$found" != "$dir/flightdeck" ]; then
  if [ -n "$found" ]; then
    other=$("$found" --version 2>/dev/null | head -n 1 || true)
    echo "But $found (${other:-version unknown}) comes first on your PATH."
  else
    echo "But $dir is not on your PATH."
  fi
  case ${SHELL:-} in
    */zsh) rc=~/.zshrc ;;
    */bash) rc=~/.bashrc ;;
    *) rc="your shell's startup file" ;;
  esac
  echo "Add this line at the end of $rc, then open a new terminal:"
  echo "  export PATH=\"$dir:\$PATH\""
fi
if [ -n "$before" ] && [ "$before" != "$said" ]; then
  echo "To go back to $before:"
  given=
  [ -z "${FLIGHTDECK_INSTALL_DIR:-}" ] || given=" FLIGHTDECK_INSTALL_DIR=$dir"
  echo "  curl -fsSL https://raw.githubusercontent.com/$repo/master/install.sh | FLIGHTDECK_VERSION=$before$given sh"
fi
if ! command -v scramjet >/dev/null && [ ! -x "$dir/scramjet" ]; then
  echo "Flightdeck runs Scramjet, which is not on your PATH: install it first, from https://github.com/LeanAndMean/scramjet"
fi
echo "Then, in a project's directory: flightdeck -- --ask"
echo "Later releases: flightdeck update"
