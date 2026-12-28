#!/bin/bash
# Names the files of this repository as they are now, so that a test run and a release can be tied to each other
# (doc/architecture.md, section 14). "remote.sh code" and the runners of the live-stack tests all ask here.
#
#   snapshot.sh              version=<short commit>, with -dirty when the files are not the ones of that commit
#                            snapshot=<git tree id of the files as they are: what a commit of them would hold>
#                            head=<the same for the commit HEAD>
#                            brand=<the same kind of id for the logo in private/brand, or none>
#   snapshot.sh <name>       only that value
#   snapshot.sh changes      the files that make it dirty, as "git status --short" prints them
#
# Clean means snapshot = head. What git ignores takes no part: private/, and the test evidence, which is written after the
# snapshot was taken. The logo lies there too but is shown to everybody, so it has an id of its own.
# Stages nothing: the index is a copy and new objects go to a temporary folder. The one trace it can leave is Git LFS's
# own copy of a new binary file.
set -euo pipefail

die() { echo "ERROR: $*" >&2; exit 1; }
cd "$(dirname "$0")/.."
[ "$(git rev-parse --show-cdup 2>/dev/null || echo no)" = "" ] || die "$PWD is not the top folder of a git repository"
git rev-parse -q --verify HEAD >/dev/null || die "this repository has no commit yet"

if [ "${1:-}" = changes ]; then
  git status --short
  exit
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/yanshu-snapshot.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/objects"
OBJECTS=$(git rev-parse --path-format=absolute --git-path objects)
scratch() { # index, git arguments: nothing reaches the real index or the repository's objects
  GIT_INDEX_FILE=$TMP/$1 GIT_OBJECT_DIRECTORY=$TMP/objects GIT_ALTERNATE_OBJECT_DIRECTORIES=$OBJECTS git "${@:2}"
}
logo() {
  local folder file
  folder=$(deploy/private.sh brand) || exit 1
  if [ -z "$folder" ]; then echo none; return; fi
  (cd "$folder" && find . -type f ! -name '.*' | LC_ALL=C sort | while IFS= read -r file; do
    echo "$(git hash-object --no-filters "$file") $file"
  done) | git hash-object --stdin
}

# From a copy of the real index: git then reads only the files that changed. With its time: git reads a file again
# when it changed in the same second as the index was written.
cp -p "$(git rev-parse --git-path index)" "$TMP/work" 2>/dev/null || scratch work read-tree HEAD
scratch work add -A
snapshot=$(scratch work write-tree)
head=$(git rev-parse 'HEAD^{tree}')
brand=$(logo)
version=$(git rev-parse --short HEAD)
[ "$snapshot" = "$head" ] || version=$version-dirty

case "${1:-}" in
  "") printf 'version=%s\nsnapshot=%s\nhead=%s\nbrand=%s\n' "$version" "$snapshot" "$head" "$brand" ;;
  version) echo "$version" ;;
  snapshot) echo "$snapshot" ;;
  head) echo "$head" ;;
  brand) echo "$brand" ;;
  *) die "usage: snapshot.sh [version | snapshot | head | brand | changes]" ;;
esac
