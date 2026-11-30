#!/bin/sh
# Prints a release's notes: README.md's Status section, then CHANGELOG.md's sections of VERSION
# and of each version after PREVIOUS (the release before), newest first. Without PREVIOUS (the
# first release), README.md's first paragraph (what Flightdeck is) before them, and only VERSION's
# section after them, with a link to the whole changelog.
#   scripts/release-notes.sh VERSION [PREVIOUS]
set -e
cd "$(dirname "$0")/.."
if [ $# -lt 1 ] || [ $# -gt 2 ]; then echo "usage: $0 VERSION [PREVIOUS]" >&2; exit 2; fi
grep -q "^## $1 — " CHANGELOG.md || { echo "CHANGELOG.md has no section for $1" >&2; exit 1; }
[ "$1" != "$2" ] || { echo "$1 is the release before itself" >&2; exit 1; }
if [ -n "$2" ] && ! grep -q "^## $2 — " CHANGELOG.md; then
  echo "CHANGELOG.md has no section for $2" >&2
  exit 1
fi
grep -q '^## Status$' README.md || { echo "README.md has no Status section" >&2; exit 1; }
if [ -z "$2" ]; then
  awk '/^# / { title = 1; next } title && NF { print; found = 1; next } found { exit }' README.md
  echo
fi
awk '/^## / { on = $0 == "## Status" } on' README.md
awk -v version="$1" -v previous="$2" '
  /^## / {
    if (index($0, "## " version " — ") == 1) on = 1
    else if (previous == "" ? on : index($0, "## " previous " — ") == 1) { on = 0; exit }
  }
  on { print }
' CHANGELOG.md
if [ -z "$2" ]; then
  printf '\nEarlier versions: [CHANGELOG.md](https://github.com/LeanAndMean/flightdeck/blob/v%s/CHANGELOG.md).\n' "$1"
fi
