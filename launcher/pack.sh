#!/usr/bin/env bash
# The launcher's files of a release, into an empty folder: one archive for all systems, the two installers, their sums. The same bytes each time and
# everywhere: a release has them, and the image of each hub, where there is no Git. LICENSE has to lie beside launcher/. Linux, for GNU tar and gzip.
# Needs Node.js and npm's registry, for the two packages by the sums of package-lock.json.
set -euo pipefail
export LC_ALL=C
out=${1:?usage: pack.sh <folder>}
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$(dirname "$0")"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty" >&2; exit 1; }
if git rev-parse --git-dir > /dev/null 2>&1; then
  [ -z "$(git status --porcelain -- . ../LICENSE)" ] || { echo "not committed: launcher/ or LICENSE" >&2; exit 1; }
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
app=$work/anser-launcher
mkdir -p "$app/lib" "$app/licenses" "$work/packages"
# By name: nothing else that lies here goes along.
cp package.json README.md ../LICENSE "$app"
cp lib/*.mjs "$app/lib"
cp licenses/*.txt "$app/licenses"
rm "$app/lib/take-packages.mjs"
cp package.json package-lock.json "$work/packages"
npm ci --prefix "$work/packages" --ignore-scripts --omit=dev --no-audit --no-fund >&2
node lib/take-packages.mjs "$work/packages" "$app"
find "$app" -type d -exec chmod 755 {} +
find "$app" -type f -exec chmod 644 {} +
install -m 755 anser-launcher.mjs install.sh "$app"
install -m 644 install.ps1 "$app"
tar --sort=name --mtime='2027-01-01 00:00Z' --owner=0 --group=0 --numeric-owner --format=gnu -C "$work" -cf - anser-launcher | gzip -n9 > "$out/anser-launcher.tar.gz"
for kind in sh ps1; do install -m 644 "install.$kind" "$out/anser-launcher-install.$kind"; done
(cd "$out" && sha256sum anser-launcher*) > "$work/sums"
mv "$work/sums" "$out/anser-launcher.sha256"
cat "$out/anser-launcher.sha256"
