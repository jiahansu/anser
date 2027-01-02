#!/bin/sh
# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the home folder.
#   curl -fsSL https://<hub>/launcher/install.sh | sh -s -- https://<hub>
# The program comes from that hub. With --from-github behind the address it comes from the latest release there, now and at each update.
# Remove it: anser-launcher uninstall
set -eu

github() { echo https://github.com/jiahansu/anser/releases/latest/download ; }

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

safe() { # <address>: https, but for a hub on this very computer
  case $1 in
    *[!][A-Za-z0-9.:/_~%-]*) false ;;
    https://?*) true ;;
    http://localhost | http://localhost[:/]* | http://127.0.0.1 | http://127.0.0.1[:/]* | 'http://[::1]' | 'http://[::1]'[:/]*) true ;;
    *) false ;;
  esac
}

get() { # <address> <to>; a hub gives them itself, GitHub sends on to where they lie
  case $1 in "$(github)"/*) sent=yes hops=5 ;; *) sent='' hops=0 ;; esac
  if command -v curl > /dev/null; then curl -fsS ${sent:+-L} --proto "=${1%%:*}" --tlsv1.2 -A anser-launcher -o "$2" "$1"
  elif command -v wget > /dev/null; then wget -q --max-redirect="$hops" -U anser-launcher -O "$2" "$1"
  else die "Neither curl nor wget is here."; fi
}

main() {
  hub='' from=''
  for word in "$@"; do
    case $word in
      --from-github) from=$(github) ;;
      -*) die "Not known: $word" ;;
      *) hub=${word%/} ;;
    esac
  done
  [ -n "$hub" ] || die "Which hub? Put its address behind the command: sh -s -- https://<your hub>"
  safe "$hub" || die "The address of a hub begins with https://, and nothing stands behind it: $hub"
  site=${from:-$hub}
  case $(uname -s) in
    Darwin) how="brew install node, or the installer of https://nodejs.org" ;;
    Linux) how="https://nodejs.org/en/download" ;;
    *) die "This script is for Mac and Linux. Windows: $hub/launcher/install.ps1" ;;
  esac
  [ "$(id -u)" != 0 ] || [ "${CI:-}" = true ] || say "Note: this installs it for root. Agents of another account are not seen from there."
  command -v node > /dev/null || die "Node.js 24 or newer is needed: $how. Then open a new terminal and run this again."
  major=$(node -p 'process.versions.node.split(".")[0]')
  [ "$major" -ge 24 ] || die "Node.js 24 or newer is needed, this is $(node --version): $how. Then open a new terminal and run this again."

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  files=${from:-$hub/launcher}
  get "$files/anser-launcher.sha256" "$work/sums" || die "$site cannot be reached, or has no launcher to give. Nothing was installed."
  # An older hub answers with its page, whatever it is asked for.
  grep -E '^[0-9a-f]{64} [ *]anser-launcher\.tar\.gz$' "$work/sums" > "$work/sum" || die "$site has no launcher to give yet: it is of an older version. Nothing was installed."
  get "$files/anser-launcher.tar.gz" "$work/anser-launcher.tar.gz" || die "$site does not give anser-launcher.tar.gz. Nothing was installed."
  (cd "$work" && if command -v sha256sum > /dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi) > /dev/null 2>&1 ||
    die "anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed."
  tar -xzf "$work/anser-launcher.tar.gz" -C "$work"
  node "$work/anser-launcher/anser-launcher.mjs" install ${from:+--from-github}
  rm -rf "$work"
  trap - EXIT

  app=${XDG_DATA_HOME:-$HOME/.local/share}/anser-launcher/anser-launcher.mjs
  # Piped into sh, its input is this script: the questions go to the terminal. An agent has none, and hands the last line to its user.
  if [ -t 1 ] && (: < /dev/tty) 2> /dev/null; then exec node "$app" setup "$hub" < /dev/tty
  else node "$app" next "$hub"; fi
}

main "$@"
