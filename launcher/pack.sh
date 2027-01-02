#!/usr/bin/env bash
# The launcher's files of a release, into an empty folder: one archive for all systems, the two installers, their sums. From the commit alone,
# and the same bytes each time: release.yml packs anew what launcher.yml has tested. Linux, for GNU tar. Needs Node.js and npm's registry, for the
# two packages by the sums of package-lock.json.
set -euo pipefail
out=${1:?usage: pack.sh <folder>}
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 1; }
[ -z "$(git status --porcelain -- . ../LICENSE)" ] || { echo "not committed: launcher/ or LICENSE" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/anser-launcher"
# Without what .gitattributes keeps out (export-ignore).
git archive HEAD . | tar -xf - -C "$work/anser-launcher"
git show HEAD:LICENSE > "$work/anser-launcher/LICENSE"
mkdir "$work/packages"
for name in package.json package-lock.json; do git show "HEAD:./$name" > "$work/packages/$name"; done
npm ci --prefix "$work/packages" --ignore-scripts --omit=dev --no-audit --no-fund >&2
node lib/take-packages.mjs "$work/packages" "$work/anser-launcher"
tar --sort=name --mtime='2027-01-01 00:00Z' --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' -C "$work" -cf - anser-launcher | gzip -n9 > "$out/anser-launcher.tar.gz"
for kind in sh ps1; do git show "HEAD:./install.$kind" > "$out/anser-launcher-install.$kind"; done
(cd "$out" && sha256sum anser-launcher*) > "$work/sums"
mv "$work/sums" "$out/anser-launcher.sha256"
cat "$out/anser-launcher.sha256"
