#!/usr/bin/env bash
# newer.sh <anser-launcher.tar.gz>: where it holds other files than that of the last release, its version has to be a higher one:
# "anser-launcher update" looks at nothing else. For GitHub Actions.
set -euo pipefail
new=${1:?usage: newer.sh <anser-launcher.tar.gz>}
old=$(mktemp)
trap 'rm -f "$old"' EXIT
said=$(curl -sSL --retry 3 -o "$old" -w '%{http_code}' "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/releases/latest/download/anser-launcher.tar.gz")
case $said in
  200) ;;
  404) echo "The last release has no launcher."; exit 0 ;;
  *) echo "::error::the launcher of the last release is not to be had: HTTP $said"; exit 1 ;;
esac
version() { tar -xzOf "$1" anser-launcher/package.json | jq -er .version; }
was=$(version "$old")
is=$(version "$new")
# Unpacked: another gzip may write the same in other bytes.
if [ "$(gzip -dc "$old" | sha256sum)" = "$(gzip -dc "$new" | sha256sum)" ]; then echo "$is, the same files as in the last release."
elif [ "$is" != "$was" ] && [ "$(printf '%s\n' "$was" "$is" | sort -V | tail -n 1)" = "$is" ]; then echo "$is, after $was."
else echo "::error file=launcher/package.json::the launcher has changed since the last release, which has $was: raise its version, now $is"; exit 1; fi
