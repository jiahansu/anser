#!/bin/sh
# Installs anser-launcher for this account and lets it in on a hub. No administrator, nothing outside the home folder.
#   curl -fsSL https://github.com/jiahansu/anser/releases/latest/download/anser-launcher-install.sh | sh -s -- https://<hub>
# Remove it: anser-launcher uninstall
set -eu

files() { echo https://github.com/jiahansu/anser/releases/latest/download ; }

say() { printf '%s\n' "$*"; }
die() { printf '%s\n' "$*" >&2; exit 1; }

get() { # <name> <to>; ANSER_LAUNCHER_FILES: a folder with the files of a release, to try one
  if [ -n "${ANSER_LAUNCHER_FILES:-}" ]; then cp "$ANSER_LAUNCHER_FILES/$1" "$2"
  elif command -v curl > /dev/null; then curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$(files)/$1"
  elif command -v wget > /dev/null; then wget -q --https-only -O "$2" "$(files)/$1"
  else die "Neither curl nor wget is here."; fi
}

main() {
  hub=${1:-}
  case $(uname -s) in
    Darwin) how="brew install node, or the installer of https://nodejs.org" ;;
    Linux) how="https://nodejs.org/en/download" ;;
    *) die "This script is for Mac and Linux. Windows: anser-launcher-install.ps1" ;;
  esac
  [ "$(id -u)" != 0 ] || [ "${CI:-}" = true ] || say "Note: this installs it for root. Agents of another account are not seen from there."
  command -v node > /dev/null || die "Node.js 24 or newer is needed: $how. Then open a new terminal and run this again."
  major=$(node -p 'process.versions.node.split(".")[0]')
  [ "$major" -ge 24 ] || die "Node.js 24 or newer is needed, this is $(node --version): $how. Then open a new terminal and run this again."

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  get anser-launcher.tar.gz "$work/anser-launcher.tar.gz"
  get anser-launcher.sha256 "$work/sums"
  (cd "$work" && grep ' [ *]*anser-launcher\.tar\.gz$' sums > sum &&
    if command -v sha256sum > /dev/null; then sha256sum -c sum; else shasum -a 256 -c sum; fi) > /dev/null 2>&1 ||
    die "anser-launcher.tar.gz is not the file that anser-launcher.sha256 names. Nothing was installed."
  tar -xzf "$work/anser-launcher.tar.gz" -C "$work"
  node "$work/anser-launcher/anser-launcher.mjs" install
  rm -rf "$work"
  trap - EXIT

  app=${XDG_DATA_HOME:-$HOME/.local/share}/anser-launcher/anser-launcher.mjs
  # Piped into sh, its input is this script: the questions go to the terminal. An agent has none, and hands the last line to its user.
  if [ -n "$hub" ] && [ -t 1 ] && (: < /dev/tty) 2> /dev/null; then exec node "$app" setup "$hub" < /dev/tty
  else node "$app" next ${hub:+"$hub"}; fi
}

main "$@"
