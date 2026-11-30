#!/bin/sh
# Downloads the newest release of LeanAndMean/scramjet (prereleases included) for PLATFORM into
# DIR, checks it against the release's SHA256SUMS and unpacks it there, for scripts/smoke.py.
# Needs gh (GH_TOKEN in a workflow). Prints the program's path.
#   scripts/fetch-scramjet.sh PLATFORM DIR
set -e
[ $# -eq 2 ] || { echo "usage: $0 PLATFORM DIR" >&2; exit 2; }
platform=$1 dir=$2
mkdir -p "$dir"
tag=$(gh release list --repo LeanAndMean/scramjet --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName')
[ -n "$tag" ] || { echo "LeanAndMean/scramjet has no release" >&2; exit 1; }
archive=scramjet-${tag#v}-$platform.tar.gz
gh release download "$tag" --repo LeanAndMean/scramjet --dir "$dir" --clobber \
  --pattern "$archive" --pattern SHA256SUMS
cd "$dir"
grep " \*\{0,1\}$archive\$" SHA256SUMS >"$archive.sha256" || { echo "SHA256SUMS does not list $archive" >&2; exit 1; }
if command -v sha256sum >/dev/null; then sha256sum -c "$archive.sha256" >&2; else shasum -a 256 -c "$archive.sha256" >&2; fi
tar -xzf "$archive"
case $platform in
  *-windows) echo "$PWD/scramjet.exe" ;;
  *) echo "$PWD/scramjet" ;;
esac
