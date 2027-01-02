#!/bin/bash
# Deploys and runs anser on its host, from a developer's machine, over SSH. Runbooks: DEPLOY.md, OPERATIONS.md.
# The host side is host.sh, sent along with each command. Needs here: bash, ssh, rsync, git with Git LFS, jq.
#
#   remote.sh [-n] <command>        -n: print what would run, connect to nothing
#
#   check                           read-only report: host, Docker, other projects, unattended restart, settings
#   setup <public-url> <admin> [<project>]
#                                   create ~/anser and its .env with random secrets, and put the backup job into the
#                                   user's crontab (a systemd user timer where the host has no cron). An existing .env is
#                                   kept. <project>: another name for the Compose project, when "check" found anser taken
#   setup --remove-job              take the backup job out again; no other line of the crontab is touched
#   code                            make the commit HEAD a release on the host. Refused unless every file is committed
#                                   and the backend API test of exactly these files, and of this logo, passed
#   people                          before the update to private groups: who would be in which one. Goes into a file on the host
#                                   that only its account can read; printed are its path and two numbers
#   up [<release>]                  build, dump, migrate, swap, wait until healthy, show status
#   rollback [--yes] [--to-dump] [--open-all-groups]
#                                   back to the version before the last "up". A database that was changed is taken back with all that was
#                                   written since where its migrations can do that, else, or with --to-dump, to the dump from before.
#                                   Refused once groups are private and that version does not know it; the last word opens
#                                   every group to everybody: only with the yes of the hub's owner
#   restart [service]               backend (default), db, web or tunnel
#   stop                            stop every container; "up" starts them again
#   status                          version, containers, answers inside Docker and through Cloudflare, files, backup, restart
#   logs [service] [-f]             db, backend, web or tunnel
#   backup                          a backup now, to the destination in use. When and how many: the page Backup
#   backup list [<destination>]     what is there
#   backup test [<backup>] [--identity <key file>]
#                                   a trial restore of what really lies there
#   backup drop <backup> [--yes]    delete one, to make room
#   backup target                   the destinations
#   backup target <name> [<folder> | <user>@<machine>:<folder> [--port <n>] [--key <file>] [--fingerprint SHA256:...]]
#                                   [--adopt | --take-over | --remove] [--yes]
#                                   add one, a folder on the host or on another machine; with the name alone: test it again.
#                                   --adopt: another hub's backups, for restoring only; --take-over: use them; --remove: forget it
#   restore [<backup or dump>] [--from <destination>] [--yes] [--fresh] [--identity <key file>]
#                                   a backup, "newest", "stage" (the copy on the host), the name of a dump on the host, or a
#                                   folder or dump on this machine; without a name: list them.
#                                   --fresh: into a new database, when the old one no longer starts.
#                                   --identity: the private key for an encrypted one; needs "age" here
#   pull <folder> [<backup>] [--from <user>@<machine>:<folder>] [--identity <key file>]
#                                   copy a backup (default the newest) into a folder on this machine; --from: straight from
#                                   where it lies, without the hub; --identity: opened, for restoring on a new host
#
# ANSER_DEPLOY_HOST names the host as ssh knows it: in the environment, or as a line of private/deploy.env (private.sh).
# ANSER_LOGO=required in that file: "code" refuses while private/brand holds no logo.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
# A silent stretch ("up" waits up to three minutes) must not look idle to what lies between, a jump host for one.
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8)
DRY=
HOST=
TMP=

die() { echo "ERROR: $*" >&2; exit 1; }
usage() { sed -n '5,/^$/s/^# \{0,1\}//p' "$0" | sed '/^ANSER_DEPLOY_HOST/,$d'; exit 2; }
find_host() {
  local private
  HOST=${ANSER_DEPLOY_HOST:-}
  if [ -z "$HOST" ]; then
    private=$("$ROOT/deploy/private.sh") || exit 1
    if [ -f "$private/deploy.env" ]; then HOST=$(sed -n 's/^ANSER_DEPLOY_HOST=//p' "$private/deploy.env" | tail -n 1); fi
  fi
  if [ -z "$HOST" ] && [ -n "$DRY" ]; then HOST='<host>'; fi
  [ -n "$HOST" ] || die "Which host? Name it as ssh knows it: ANSER_DEPLOY_HOST=<host> in the environment, or as a line of private/deploy.env."
  # Read as it stands: no quotes, no comment behind it.
  [[ $HOST == '<host>' || $HOST =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ]] || die "'$HOST' is no name of a host: write ANSER_DEPLOY_HOST=<host> with nothing around or behind it."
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
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/anser-remote.XXXXXX")
  trap 'rm -rf "$TMP"' EXIT
}
confirm() { # question
  local answer
  read -r -p "$1 Type yes: " answer
  [ "$answer" = yes ] || { echo "Nothing changed."; exit 1; }
}

# --- backups ---

GENERATION='^[0-9]{6}_[0-9]{8}-[0-9]{6}(_manual)?$'
# Lines "<word>=<value>" are for this script, the others for a person. Sets SAID; the result is the command's.
SAID=
hear() { # words for the host
  local result=0
  if [ -n "$DRY" ]; then on_host "$@"; return; fi
  SAID=$(on_host "$@") || result=$?
  printf '%s\n' "$SAID" | grep -vE '^(generation|encrypted|fingerprint|public|confirm|too_young|login)=' || true
  return $result
}
said() { printf '%s\n' "$SAID" | sed -n "s/^$1=//p" | tail -n 1; }
yes_to() { # question; like "confirm", for a question whose "no" is not the end
  local answer
  read -r -p "$1 Type yes: " answer || answer=''
  [ "$answer" = yes ]
}
sums_good() { # folder: as many files good as its SHA256SUMS has lines
  local tool=(sha256sum) lines
  command -v sha256sum >/dev/null || tool=(shasum -a 256)
  lines=$(($(wc -l < "$1/SHA256SUMS")))
  [ "$lines" -gt 0 ] && [ "$(cd "$1" && "${tool[@]}" -c SHA256SUMS 2>/dev/null | grep -c ': OK$')" = "$lines" ]
}
need_age() { # key file
  [ -n "$1" ] || die "It is encrypted. Give the private key: --identity <key file>"
  [ -f "$1" ] || die "No such key file: $1"
  command -v age >/dev/null || die "'age' is not installed on this machine (macOS: brew install age; Debian, Ubuntu: apt install age)"
}
# An encrypted backup that was checked becomes a readable one, with sums of its own. SEAL stays over the encrypted form.
open_here() { # folder, key file
  local file tool=(sha256sum)
  command -v sha256sum >/dev/null || tool=(shasum -a 256)
  need_age "$2"
  (cd "$1" && find . -type f -name '*.age') | while IFS= read -r file; do
    age -d -i "$2" -o "$1/${file%.age}" "$1/$file" < /dev/null || exit 1
    rm -f "${1:?}/$file"
  done || die "It does not open with this key."
  mv "$1/SHA256SUMS" "$1/SHA256SUMS.sealed"
  # Of the list only: a file manager may have left something of its own beside them.
  (cd "$1" && cut -c67- SHA256SUMS.sealed | sed 's/\.age$//' | LC_ALL=C sort | while IFS= read -r file; do "${tool[@]}" "$file" || exit 1; done > SHA256SUMS) || die "It does not open whole."
}
forget() { run "${SSH[@]}" -n "$HOST" 'rm -rf anser/backups/restore anser/backups/restore.name'; } # what "--look" left on the host
to_host() { # folder with a backup: as what "restore opened" and "backup test ... opened" read
  forget
  run "${SSH[@]}" -n "$HOST" 'umask 077; mkdir -p anser/backups/restore'
  copy --chmod=Du=rwx,Dgo=,Fu=rw,Fgo= "$1/" "$HOST:anser/backups/restore/"
}
opened() { # key file: what "--look" put into restore/ on the host comes here, is opened and goes back
  temp
  mkdir "$TMP/backup"
  copy "$HOST:anser/backups/restore/" "$TMP/backup/"
  sums_good "$TMP/backup" || die "It did not arrive whole."
  open_here "$TMP/backup" "$1"
  to_host "$TMP/backup"
}

# Another machine as destination: a person compares its host key, a key pair is made on the host, and with the person's own
# access from here the public half goes there, limited to this one job.
# shellcheck disable=SC2016
KEY_LINE='restrict,command="sh $HOME/.anser-backup/backup_target.sh %s" %s'
own() { # login, port: run a script there with one's own access
  "${SSH[@]}" -p "$2" "$1" "$3"
}
put_there() { # login, port, folder, public key, limited | open
  local line=$4 script=''
  # shellcheck disable=SC2059
  if [ "$5" = limited ]; then
    line=$(printf "$KEY_LINE" "$3" "$4")
    script='umask 077; mkdir -p ~/.anser-backup && cat > ~/.anser-backup/backup_target.sh.new && mv ~/.anser-backup/backup_target.sh.new ~/.anser-backup/backup_target.sh && '
    # sshd puts no $HOME into the line: the shell there does, as for every command.
  fi
  # A line with the same key goes: the first one would win.
  # shellcheck disable=SC2016
  script=$script'umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && k='$(printf %q "$(printf '%s' "$4" | cut -d ' ' -f 2)")' && { grep -vF "$k" ~/.ssh/authorized_keys || true; printf "%s\n" '$(printf %q "$line")'; } > ~/.ssh/authorized_keys.new && cat ~/.ssh/authorized_keys.new > ~/.ssh/authorized_keys && rm ~/.ssh/authorized_keys.new'
  own "$1" "$2" "$script" < "$ROOT/deploy/backup_target.sh"
}
show_lines() { # login, folder, public key
  echo "On ${1#*@}, as ${1%@*}:"
  echo "  1. put deploy/backup_target.sh of this repository there as ~/.anser-backup/backup_target.sh"
  echo "  2. add this one line to ~/.ssh/authorized_keys:"
  # shellcheck disable=SC2059
  printf "$KEY_LINE\n" "$2" "$3" | sed 's/^/     /'
}
machine() { # name, user@machine:folder, port, key file, fingerprint, yes: sets LIMIT, or ends
  local name=$1 login=${2%%:*} folder=${2#*:} port=$3 key=$4 print=$5 yes=$6 public answer
  hear backup scan "$name" "$2" "$port" || exit 1
  [ -z "$DRY" ] || { LIMIT=limited; return; }
  if [ -n "$print" ]; then [ "$print" = "$(said fingerprint | cut -d ' ' -f 1)" ] || die "${login#*@} shows another host key: $(said fingerprint). Nothing was changed."
  else
    echo "${login#*@} shows this host key:"
    echo "  $(said fingerprint)"
    echo "Compare it on that machine:  for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf \$f; done"
    [ -z "$yes" ] || die "With --yes the fingerprint has to be given: --fingerprint SHA256:..."
    yes_to "Is it one of those?" || { on_host backup undo "$name" "$2" "$port"; echo "Nothing changed."; exit 1; }
  fi
  on_host backup trust
  if [ -n "$key" ]; then
    [ -f "$key" ] || die "No such key file: $key"
    copy --chmod=F600 "$key" "$HOST:anser/backups/keys/$name"
    hear backup key "$name" given || exit 1
  else
    hear backup key "$name" || exit 1
    echo "A key pair was made on the host for this destination. The private half stays there."
  fi
  public=$(said public)
  LIMIT=limited
  [ -z "$yes" ] || { put_there "$login" "$port" "$folder" "$public" limited || die "Your own access to $login did not work."; return; }
  echo "The key should be able to do nothing on ${login#*@} but receive these backups. That takes one script and one line in"
  echo "authorized_keys of ${login%@*}. Put them there now, with your own SSH access from this machine?"
  while :; do
    read -r -p 'Type yes, "show" for the lines to paste, "open" for an ordinary key without the limit, or "done" when it is there: ' answer || answer=''
    case "$answer" in
      yes) if put_there "$login" "$port" "$folder" "$public" limited; then return; fi; echo "Your own access to $login did not work." ;;
      show) show_lines "$login" "$folder" "$public" ;;
      open) LIMIT=open; put_there "$login" "$port" "$folder" "$public" open || echo "Put this line into ~/.ssh/authorized_keys there: $public"; return ;;
      done) return ;;
      *) on_host backup undo "$name" "$2" "$port"; echo "Nothing changed."; exit 1 ;;
    esac
  done
}
own_way() { # "<folder> <port> <hub>" that the host printed, words of backup_target.sh: what the limited key may not do
  local place port hub login; read -r place port hub <<< "$1"
  login=${place%%:*}
  yes_to "Do it with your own SSH access from this machine?" || { echo "Nothing changed."; exit 1; }
  shift
  own "$login" "$port" "sh -s --$(printf ' %q' "${place#*:}" "$1" "$hub" "${@:2}")" < "$ROOT/deploy/backup_target.sh" || die "It was not done."
}
target() {
  local name=${1:-} place='' port=22 key='' print='' adopt='' yes='' mode='' login folder public
  if [ -z "$name" ]; then on_host backup targets; return; fi
  shift
  while [ $# != 0 ]; do
    case "$1" in
      --port) port=${2:-}; shift ;; --key) key=${2:-}; shift ;; --fingerprint) print=${2:-}; shift ;;
      --adopt) adopt=adopt ;; --take-over | --remove) mode=${1#--} ;; --yes) yes=1 ;; -*) usage ;; *) place=$1 ;;
    esac
    shift || usage
  done
  case "$mode" in
    remove) on_host backup remove "$name"; return ;;
    take-over)
      hear backup take-over "$name"
      [ -n "$yes" ] || [ -n "$DRY" ] || confirm "Take them over and use them from now on?"
      if ! hear backup take-over "$name" --yes; then
        [ -n "$(said too_young)" ] || exit 1
        own_way "$(said too_young)" init adopt
        on_host backup taken-over "$name"
      fi
      return ;;
  esac
  if [ -z "$place" ]; then
    if ! hear backup try "$name"; then
      # Another version of the script lies there, or the key's line is gone: the limited key cannot cure that.
      hear backup script "$name" || exit 1
      login=$(said login); [ -n "$login" ] || exit 1
      IFS='|' read -r login port folder public <<< "$login"
      yes_to "Put the key's line and this version's script on ${login#*@}, with your own SSH access from this machine?" || exit 1
      put_there "$login" "$port" "$folder" "$public" limited || exit 1
      hear backup try "$name" || exit 1
    fi
    if [ "$(said confirm)" = mark ]; then
      [ -n "$yes" ] || confirm "Write the mark again?"
      on_host backup mark "$name"
      hear backup try "$name" || exit 1
    fi
    if [ "$(said confirm)" = recipient ]; then
      [ -n "$yes" ] || confirm "Go on this way at $name from now on?"
      on_host backup confirm "$name"
    fi
    return
  fi
  LIMIT=
  case "$place" in *:*) machine "$name" "$place" "$port" "$key" "$print" "$yes" ;; esac
  hear backup try "$name" "$place" "$port" "$adopt" "$LIMIT" || { on_host backup undo "$name" "$place" "$port" || true; exit 1; }
  if [ -z "$yes" ] && [ -z "$DRY" ]; then
    if [ -n "$adopt" ]; then echo "$name will be attached for restoring; nothing is written there."; else echo "Backups go to $name from now on."; fi
    yes_to "" || { on_host backup undo "$name" "$place" "$port"; echo "Nothing changed."; exit 1; }
  fi
  on_host backup add "$name"
  [ -z "$adopt" ] || return 0
  if [ -n "$yes" ] || [ -n "$DRY" ] || yes_to "The first one now?"; then on_host backup now; fi
}
backup() {
  local word=${1:-} name='' yes='' identity=''
  case "$word" in
    '') on_host backup now ;;
    list) shift; on_host backup list "$@" ;;
    target) shift; target "$@" ;;
    drop)
      name=${2:-}; [ "${3:-}" != --yes ] || yes=1
      hear backup drop "$name" || exit 1
      [ -n "$yes" ] || [ -n "$DRY" ] || confirm "Delete $name?"
      if ! hear backup drop "$name" --yes; then
        [ -n "$(said too_young)" ] || exit 1
        own_way "$(said too_young)" drop "$name"
        on_host backup dropped "$name"
      fi
      ;;
    test)
      shift
      while [ $# != 0 ]; do
        case "$1" in --identity) identity=${2:-}; shift ;; *) name=$1 ;; esac
        shift || usage
      done
      if [ -z "$identity" ]; then on_host backup test ${name:+"$name"}; return; fi
      [ -n "$DRY" ] || need_age "$identity"
      hear restore "${name:-newest}" --look || exit 1
      if [ "$(said encrypted)" = yes ]; then opened "$identity"; on_host backup test "$(said generation)" opened
      else on_host backup test "$(said generation)"; fi
      ;;
    *) usage ;;
  esac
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
# installation's own logo: sent to no build, so that no image can hold it.
code() {
  local what=(backend frontend launcher deploy docker-compose.yml .env.example LICENSE .dockerignore) info version snapshot head brand found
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
  copy --delete "$TMP/release/" "$HOST:anser/releases/.incoming/"
  on_host release "$version"
}

restore() {
  local dump='' yes='' fresh='' identity='' where=() name result=0
  while [ $# != 0 ]; do
    case "$1" in
      --yes) yes=1 ;;
      --fresh) fresh=--fresh ;;
      --identity) identity=${2:-}; shift ;;
      --from) where=(--from "${2:-}"); shift ;;
      *) dump=$1 ;;
    esac
    shift || usage
  done
  if [ -z "$dump" ]; then on_host restore; return; fi
  if [ -d "$dump" ]; then
    # A backup that was pulled. Checked here, and again on the host.
    [ -s "$dump/SHA256SUMS" ] || die "$dump is no backup: it has no SHA256SUMS."
    [ -n "$DRY" ] || sums_good "$dump" || die "$dump is not whole: a file is missing or damaged. Take another one."
    if [ -e "$dump/db/LIST.age" ]; then
      temp; mkdir "$TMP/backup"; run cp -R "$dump/." "$TMP/backup/"
      open_here "$TMP/backup" "$identity"; dump=$TMP/backup
    fi
    to_host "$dump"
    hear restore opened --look || exit 1
    name=opened
  elif [[ $dump =~ $GENERATION || $dump = newest || $dump = stage ]]; then
    hear restore "$dump" ${where[@]+"${where[@]}"} --look || exit 1
    name=$(said generation); [ "$dump" != stage ] || name=stage
    [ -z "$DRY" ] || name=$dump
    if [ "$(said encrypted)" = yes ]; then opened "$identity"; name=opened where=(); fi
  else
    restore_dump; return
  fi
  if [ -z "$yes" ] && [ -z "$DRY" ]; then
    ask "this backup" || { forget; echo "Nothing changed."; exit 1; }
  fi
  on_host restore "$name" ${where[@]+"${where[@]}"} ${fresh:+"$fresh"} || result=$?
  forget
  return $result
}
ask() { # what is loaded
  if [ -n "$fresh" ]; then yes_to "Throw away the database server's data on $HOST and start a new one from $1? The old data is kept as a copy."
  else yes_to "Replace the live database on $HOST with $1? Everything written or decided since then is undone. A safety copy is made first."; fi
}
restore_dump() { # a file of pg_dump, here or on the host: of "up", of "restore", or of the time before backup.sh
  name=$(basename "$dump")
  case "$name" in *.age) [ -n "$DRY" ] || need_age "$identity" ;; esac
  if [ -z "$yes" ] && [ -z "$DRY" ]; then ask "$name" || { echo "Nothing changed."; exit 1; }; fi
  if [ "${name%.age}" != "$name" ]; then
    # Decrypted here, where the key is; the readable copy exists on both machines only for the restore.
    temp
    if [ -f "$dump" ]; then run cp "$dump" "$TMP/$name"; else copy "$HOST:anser/backups/$name" "$TMP/"; fi
    run age -d -i "$identity" -o "$TMP/${name%.age}" "$TMP/$name"
    dump=$TMP/${name%.age}
    name=${name%.age}
  fi
  if [ -f "$dump" ] || [ "$dump" = "$TMP/$name" ]; then
    name=upload_$name
    copy "$dump" "$HOST:anser/backups/$name"
    on_host restore "$name" ${fresh:+"$fresh"} || result=$?
    run "${SSH[@]}" -n "$HOST" "rm -f anser/backups/$(printf %q "$name")"
  else
    on_host restore "$name" ${fresh:+"$fresh"} || result=$?
  fi
  return $result
}

rollback() {
  local yes='' words=()
  while [ $# != 0 ]; do
    case "$1" in --yes) yes=1 ;; --to-dump | --open-all-groups) words+=("$1") ;; *) usage ;; esac
    shift
  done
  if [ -z "$yes" ] && [ -z "$DRY" ]; then
    on_host rollback ${words[@]+"${words[@]}"}
    confirm "Go back?"
  fi
  on_host rollback --yes ${words[@]+"${words[@]}"}
}

pull() {
  local folder='' name='' from='' identity='' port=22 synced='' login path hub
  while [ $# != 0 ]; do
    case "$1" in
      --from) from=${2:-}; shift ;; --identity) identity=${2:-}; shift ;; --port) port=${2:-}; shift ;; -*) usage ;;
      *) if [ -z "$folder" ]; then folder=$1; else name=$1; fi ;;
    esac
    shift || usage
  done
  [ -n "$folder" ] || usage
  [ -n "$DRY" ] || [ -d "$folder" ] || die "No such folder: $folder"
  if [ -d "$folder" ]; then folder=$(cd "$folder" && pwd -P); fi
  # A synced folder is somebody else's computer: only what nobody there can read.
  case "$folder" in *Dropbox* | *CloudStorage* | *"Mobile Documents"* | *OneDrive* | *"Google Drive"*) synced=1 ;; esac
  [ -z "$synced" ] || [ -z "$identity" ] || die "$folder is a synced folder: an opened backup does not go there."
  [ -z "$identity" ] || [ -n "$DRY" ] || need_age "$identity"
  if [ -n "$from" ]; then
    case "$from" in *@*:/*) ;; *) die "--from is <user>@<machine>:/<folder>" ;; esac
    login=${from%%:*} path=${from#*:}
    there() { own "$login" "$port" "sh -s --$(printf ' %q' "$path" "$@")" < "$ROOT/deploy/backup_target.sh"; }
    if [ -n "$DRY" ]; then echo "+ ${SSH[*]} -p $port $login 'sh -s -- $path list' < deploy/backup_target.sh"; return; fi
    SAID=$(there hello none) || die "$login does not answer as it should: $SAID"
    hub=$(said marker); [ -n "$hub" ] || die "$from has no backups of a hub."
    SAID=$(there list "$hub") || die "$SAID"
    echo "Backups at $from, newest last:"
    printf '%s\n' "$SAID" | sed -n 's/^generation=/  /p; s/^strange=\(.*\)/  \1 is not one of ours/p'
    [ -n "$name" ] || name=$(printf '%s\n' "$SAID" | sed -n 's/^generation=//p' | grep -v 'damaged=yes' | tail -n 1 | cut -d ' ' -f 1)
    [ -n "$name" ] || die "None that is whole."
    [[ $name =~ $GENERATION ]] || die "$name is no backup of a hub." # it becomes a folder here
    [ -z "$synced" ] || printf '%s\n' "$SAID" | grep "^generation=$name .*encrypted=yes" >/dev/null || die "$folder is a synced folder, and $name is not encrypted: anybody who can read that folder could read every conversation."
    SAID=$(there check "$hub" "$name") || die "$name is not whole there: $(printf '%s' "$SAID" | tr '\n' ' ')"
    run rsync -rt -e "${SSH[*]} -p $port" "$login:$path/$name/" "$folder/$name/"
  else
    hear restore "${name:-newest}" --look || exit 1
    [ -n "$DRY" ] || name=$(said generation)
    if [ -n "$synced" ] && [ -z "$DRY" ] && [ "$(said encrypted)" != yes ]; then
      forget
      die "$folder is a synced folder, and $name is not encrypted: anybody who can read that folder could read every conversation."
    fi
    copy "$HOST:anser/backups/restore/" "$folder/${name:-newest}/"
    forget
  fi
  [ -z "$DRY" ] || return 0
  sums_good "$folder/$name" || die "$folder/$name did not arrive whole. Run this again."
  if [ -n "$identity" ] && [ -e "$folder/$name/db/LIST.age" ]; then open_here "$folder/$name" "$identity"; echo "Opened, with .env and secrets/ in host/. Delete it when it is no longer needed."; fi
  echo "$folder/$name: whole. To restore it: remote.sh restore $(printf %q "$folder/$name")"
}

if [ "${1:-}" = -n ]; then DRY=1; shift; fi
command=${1:-}
[ $# = 0 ] || shift
case "$command" in "" | -h | --help | help) usage ;; esac
find_host
case "$command" in
  check | status | logs | restart | stop | people | up) on_host "$command" "$@" ;;
  backup) backup "$@" ;;
  setup)
    if [ "${1:-}" != --remove-job ]; then
      # Our folder first, and only if nothing else has its name; then the template that "setup" fills in.
      on_host prepare
      copy "$ROOT/.env.example" "$HOST:anser/"
    fi
    on_host setup "$@"
    ;;
  code) code "$@" ;;
  rollback) rollback "$@" ;;
  restore) restore "$@" ;;
  pull) pull "$@" ;;
  *) usage ;;
esac
