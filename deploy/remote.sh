#!/bin/bash
# Deploys and runs yanshu on its host, from a developer's machine, over SSH. Runbooks: DEPLOY.md, OPERATIONS.md.
# The host side is host.sh, sent along with each command. Needs here: bash, ssh, rsync, git with Git LFS, jq.
#
#   remote.sh [-n] <command>        -n: print what would run, connect to nothing
#
#   check                           read-only report: host, Docker, other projects, unattended restart, settings
#   setup <public-url> <admin> [<project>]
#                                   create ~/yanshu and its .env with random secrets, and put the nightly backup
#                                   into the user's crontab (a systemd user timer where the host has no cron). An
#                                   existing .env is kept. <project>: another name for the Compose project, when "check"
#                                   found yanshu taken on the host
#   setup --remove-job              take the nightly backup out again; no other line of the crontab is touched
#   code                            make the commit HEAD a release on the host. Refused unless every file is committed
#                                   and the backend API test of exactly these files, and of this logo, passed
#   up [<release>]                  build, dump, migrate, swap, wait until healthy, show status
#   rollback [--yes]                back to the version before the last "up", with its data if the database was changed
#   restart [service]               backend (default), db, web or tunnel
#   stop                            stop every container; "up" starts them again
#   status                          version, containers, answers inside Docker and through Cloudflare, files, backup, restart
#   logs [service] [-f]             db, backend, web or tunnel
#   backup                          dump the database now
#   restore [<dump>] [--yes] [--fresh] [--identity <key file>]
#                                   a file on this machine, or the name of a dump on the host; without a name: list them.
#                                   --fresh: into a new database, when the old one no longer starts.
#                                   --identity: the private key for an encrypted dump (.age); needs "age" here
#   pull <folder>                   copy the nightly and manual dumps from the host into a folder on this machine
#
# YANSHU_DEPLOY_HOST names the host as ssh knows it: in the environment, or as a line of private/deploy.env (private.sh).
# YANSHU_LOGO=required in that file: "code" refuses while private/brand holds no logo.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
# A silent stretch ("up" waits up to three minutes) must not look idle to what lies between, a jump host for one.
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
DRY=
HOST=
TMP=

die() { echo "ERROR: $*" >&2; exit 1; }
usage() { sed -n '5,29s/^# \{0,1\}//p' "$0"; exit 2; }
find_host() {
  local private
  HOST=${YANSHU_DEPLOY_HOST:-}
  if [ -z "$HOST" ]; then
    private=$("$ROOT/deploy/private.sh") || exit 1
    if [ -f "$private/deploy.env" ]; then HOST=$(sed -n 's/^YANSHU_DEPLOY_HOST=//p' "$private/deploy.env" | tail -n 1); fi
  fi
  if [ -z "$HOST" ] && [ -n "$DRY" ]; then HOST='<host>'; fi
  [ -n "$HOST" ] || die "Which host? Name it as ssh knows it: YANSHU_DEPLOY_HOST=<host> in the environment, or as a line of private/deploy.env."
  # Read as it stands: no quotes, no comment behind it.
  [[ $HOST == '<host>' || $HOST =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ]] || die "'$HOST' is no name of a host: write YANSHU_DEPLOY_HOST=<host> with nothing around or behind it."
}
run() {
  if [ -n "$DRY" ]; then printf '+'; printf ' %q' "$@"; echo; else "$@"; fi
}
on_host() {
  local remote
  remote="bash -s --$(printf ' %q' "$@")"
  if [ -n "$DRY" ]; then echo "+ ${SSH[*]} $HOST '$remote' < deploy/host.sh"; else "${SSH[@]}" "$HOST" "$remote" < "$ROOT/deploy/host.sh"; fi
}
copy() { # source... destination
  run rsync -a -e "${SSH[*]}" "$@"
}
temp() {
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/yanshu-remote.XXXXXX")
  trap 'rm -rf "$TMP"' EXIT
}
confirm() { # question
  local answer
  read -r -p "$1 Type yes: " answer
  [ "$answer" = yes ] || { echo "Nothing changed."; exit 1; }
}

# The newest backend API test of exactly these files and this logo decides (doc/architecture.md, section 14). Sets RESULT.
gate() { # tree id, id of the logo or none
  local file failed other=
  command -v jq >/dev/null || die "'jq' is not installed on this machine: the test result is read with it."
  RESULT=
  # The folders are named by their time: the last one that fits is the newest.
  while IFS= read -r file; do
    if [ "$(jq -r '.snapshot | strings' "$file" 2>/dev/null)" = "$1" ]; then
      # A result without the field is one of a run that showed the product's own mark.
      if [ "$(jq -r '.brand // "none"' "$file")" = "$2" ]; then RESULT=$file; else other=$file; fi
    fi
  done < <(find "$ROOT/api_test" -mindepth 2 -maxdepth 2 -name result.json 2>/dev/null | LC_ALL=C sort)
  [ -n "$RESULT" ] || [ -z "$other" ] || die "The backend API test of these files ran with another logo than the one in private/brand now. Run it again, then 'code':
.agents/skills/backend-api-test/scripts/run_api_tests.py"
  [ -n "$RESULT" ] || die "No backend API test of these files: no api_test/*/result.json has the snapshot $1.
Run it, then 'code' again: .agents/skills/backend-api-test/scripts/run_api_tests.py"
  RESULT=${RESULT#"$ROOT"/}
  # true as a fact, not as a word.
  [ "$(jq -r '.passed == true' "$ROOT/$RESULT" 2>/dev/null)" = true ] ||
    die "The backend API test of these files did not pass: ${RESULT%/*}/report.md"
  failed=$(jq -r '[.counts | objects | (.FAIL, .fail, .failed) | select(. != null and . != 0)] | first // empty' "$ROOT/$RESULT" 2>/dev/null)
  [ -z "$failed" ] || die "$RESULT says passed, but counts $failed failed items: ${RESULT%/*}/report.md"
  # What a whole run leaves with every pass. This guards against a mistake (a file made or cut by hand), not against
  # intent: whoever writes the whole file writes these too.
  [ "$(jq -r '.counts | objects | .PASS | numbers | . > 0' "$ROOT/$RESULT" 2>/dev/null)" = true ] ||
    die "$RESULT says passed, but counts no item that passed: this is not what a whole run leaves. Run the test again."
  [ "$(jq -r '.reasons == []' "$ROOT/$RESULT" 2>/dev/null)" = true ] ||
    die "$RESULT says passed, but not that nothing speaks against it (reasons: $(jq -c '.reasons' "$ROOT/$RESULT" 2>/dev/null)). Run the whole test again."
  [ -s "$ROOT/${RESULT%/*}/report.md" ] ||
    die "$RESULT has no report.md beside it: this is not what a whole run leaves. Run the test again."
}

# Files that are still Git LFS's stand-ins for the real ones.
pointers() { # folder
  local file first
  find "$1" -type f -size -3 | while IFS= read -r file; do
    IFS= read -r first < "$file" || true
    if [ "$first" = "version https://git-lfs.github.com/spec/v1" ]; then echo "  ${file#"$1"/}"; fi
  done
}

# A release is the commit HEAD: only what is committed, and of that what the host builds and runs. Beside it brand/, the
# installation's own logo: outside every build context, so that no image can hold it.
code() {
  local what=(backend frontend deploy docker-compose.yml .env.example) info version snapshot head brand found
  [ $# = 0 ] || usage
  cd "$ROOT"
  info=$("$ROOT/deploy/snapshot.sh") || exit 1
  version=$(sed -n 's/^version=//p' <<< "$info")
  snapshot=$(sed -n 's/^snapshot=//p' <<< "$info")
  head=$(sed -n 's/^head=//p' <<< "$info")
  brand=$(sed -n 's/^brand=//p' <<< "$info")
  [ "$snapshot" = "$head" ] || die "The files here are not the commit ${version%-dirty}. Commit them, test, then 'code' again. What differs:
$("$ROOT/deploy/snapshot.sh" changes)"
  gate "$head" "$brand"
  echo "Commit $version; its backend API test: ${RESULT%/*}"
  echo "Logo: $([ "$brand" = none ] && echo "the product's own" || echo "private/brand, above the product's")"

  temp
  mkdir "$TMP/release"
  # Written as a checkout writes them: Git LFS puts the real files in place of its pointers. Our own index is not used.
  GIT_INDEX_FILE=$TMP/index git read-tree HEAD
  GIT_INDEX_FILE=$TMP/index git ls-files -z -- "${what[@]}" ':(exclude,glob)*/doc/**' |
    GIT_INDEX_FILE=$TMP/index git checkout-index -z --stdin --prefix="$TMP/release/" ||
    die "The commit could not be written out. If a file of Git LFS is missing on this machine: git lfs pull"
  [ "$(git rev-parse --short HEAD)" = "$version" ] || die "A new commit arrived while 'code' was working. Run it again."
  found=$(pointers "$TMP/release")
  [ -z "$found" ] || die "Git LFS did not put the real files in place of these. Run 'git lfs install' and 'git lfs pull', then 'code' again:
$found"
  if [ "$brand" != none ]; then
    rsync -r --exclude='.*' "$("$ROOT/deploy/private.sh" brand)/" "$TMP/release/brand/"
    [ "$("$ROOT/deploy/snapshot.sh" brand)" = "$brand" ] || die "The logo changed while 'code' was working. Run it again."
    # The same commit with another logo is another release.
    version=$version-${brand:0:7}
  fi
  # nginx reads the logo as a user of its own.
  find "$TMP/release" -path '*/brand*' -exec chmod a+rX {} +
  echo "$version" > "$TMP/release/VERSION"
  echo "${RESULT%/*}" > "$TMP/release/API_TEST"
  if [ -n "$DRY" ]; then
    echo "Files of release $version:"
    (cd "$TMP/release" && find . -type f | sed 's|^\./|  |' | sort)
  fi
  # A release on the host is never changed afterwards: this goes to a waiting place, and "release" gives it its name.
  on_host prepare
  copy --delete "$TMP/release/" "$HOST:yanshu/releases/.incoming/"
  on_host release "$version"
}

restore() {
  local dump='' yes='' fresh='' identity='' name result=0
  while [ $# != 0 ]; do
    case "$1" in
      --yes) yes=1 ;;
      --fresh) fresh=--fresh ;;
      --identity) identity=${2:-}; shift ;;
      *) dump=$1 ;;
    esac
    shift
  done
  if [ -z "$dump" ]; then on_host restore; return; fi
  name=$(basename "$dump")
  case "$name" in
    *.age)
      [ -n "$identity" ] || die "$name is encrypted. Give the private key: restore $name --identity <key file>"
      [ -n "$DRY" ] || [ -f "$identity" ] || die "No such key file: $identity"
      [ -n "$DRY" ] || command -v age >/dev/null || die "'age' is not installed on this machine (macOS: brew install age; Debian, Ubuntu: apt install age)"
      ;;
  esac
  if [ -z "$yes" ] && [ -z "$DRY" ]; then
    if [ -n "$fresh" ]; then confirm "Throw away the database server's data on $HOST and start a new one from $name? The old data is kept as a copy."
    else confirm "Replace the live database on $HOST with $name? Everything written or decided since that dump is undone. A safety copy is made first."; fi
  fi
  if [ "${name%.age}" != "$name" ]; then
    # Decrypted here, where the key is; the readable copy exists on both machines only for the restore.
    temp
    if [ -f "$dump" ]; then run cp "$dump" "$TMP/$name"; else copy "$HOST:yanshu/backups/$name" "$TMP/"; fi
    run age -d -i "$identity" -o "$TMP/${name%.age}" "$TMP/$name"
    dump=$TMP/${name%.age}
    name=${name%.age}
  fi
  if [ -f "$dump" ] || [ "$dump" = "$TMP/$name" ]; then
    name=upload_$name
    copy "$dump" "$HOST:yanshu/backups/$name"
    on_host restore "$name" ${fresh:+"$fresh"} || result=$?
    run "${SSH[@]}" "$HOST" "rm -f yanshu/backups/$(printf %q "$name")"
  else
    on_host restore "$name" ${fresh:+"$fresh"} || result=$?
  fi
  return $result
}

rollback() {
  if [ "${1:-}" != --yes ] && [ -z "$DRY" ]; then
    on_host rollback
    confirm "Go back?"
  fi
  on_host rollback --yes
}

pull() {
  local folder=${1:-} only=()
  [ -n "$folder" ] || usage
  [ -n "$DRY" ] || [ -d "$folder" ] || die "No such folder: $folder"
  if [ -d "$folder" ]; then folder=$(cd "$folder" && pwd -P); fi
  case "$folder" in
    *Dropbox* | *CloudStorage* | *"Mobile Documents"* | *OneDrive* | *"Google Drive"*)
      # A synced folder is somebody else's computer: only dumps that nobody there can read.
      echo "$folder is a synced folder: only encrypted dumps (.age) are copied."
      only=('--include=yanshu_nightly_*.dump.age' '--include=yanshu_manual_*.dump.age')
      ;;
    *) only=('--include=yanshu_nightly_*.dump*' '--include=yanshu_manual_*.dump*') ;;
  esac
  copy '--exclude=*.part' "${only[@]}" '--exclude=*' "$HOST:yanshu/backups/" "$folder/"
}

if [ "${1:-}" = -n ]; then DRY=1; shift; fi
command=${1:-}
[ $# = 0 ] || shift
case "$command" in "" | -h | --help | help) usage ;; esac
find_host
case "$command" in
  check | status | logs | restart | stop | up) on_host "$command" "$@" ;;
  backup) on_host backup manual ;;
  setup)
    if [ "${1:-}" != --remove-job ]; then
      # Our folder first, and only if nothing else has its name; then the template that "setup" fills in.
      on_host prepare
      copy "$ROOT/.env.example" "$HOST:yanshu/"
    fi
    on_host setup "$@"
    ;;
  code) code "$@" ;;
  rollback) rollback "$@" ;;
  restore) restore "$@" ;;
  pull) pull "$@" ;;
  *) usage ;;
esac
