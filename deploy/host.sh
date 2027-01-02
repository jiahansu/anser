#!/bin/bash
# The host side of remote.sh, which streams it over SSH. The regular backups are backup.sh, which reads this file and runs
# from the release on the host. For Linux: bash 4 or newer, GNU tools, Docker Engine with the Compose and buildx plugins, and
# a user who may use Docker. Nothing here needs root. The host is shared with other projects; this script touches only:
#
# ~/anser                  .env, secrets/, backups/ (backup.sh lists what is in it; people.txt: of "people", until the next
#                           "up"), releases/<short commit>/ (from "remote.sh code"), current -> the release that runs,
#                           rollback (what "rollback" returns to; rollback.next: of an "up" at work), project (the name
#                           under which Docker things were made from here), .lock (who is changing things right now)
# The Compose project       anser, or COMPOSE_PROJECT_NAME of .env: its containers, networks, images <project>-*
#                           and volumes <project>_db (the database), <project>_files (what agents hand each other, in no
#                           backup)
# The user's scheduler      one line in the crontab, or where cron is missing two units anser-backup.* of a
#                           systemd user timer. "setup" installs it, "setup --remove-job" takes it out again
# A destination of backups  only through backup.sh: a folder that was named with "remote.sh backup target"
set -euo pipefail
if [ "${BASH_VERSINFO[0]}" -lt 4 ] || [ "$(uname -s)" != Linux ]; then
  echo "ERROR: host.sh is the side of the Linux host and needs bash 4 or newer. On your own machine use deploy/remote.sh" >&2
  exit 1
fi

DIR=$HOME/anser
BACKUPS=$DIR/backups
KEEP_RELEASES=3
UNITS=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
UNIT=anser-backup
# The end of our line in the crontab: what it is found by. _BEFORE: of releases without backup.sh, for the way back to one.
MARK='# anser: backup'
MARK_BEFORE='# anser: nightly backup'
# shellcheck disable=SC2016
JOB='* * * * * [ ! -e "$HOME/anser/current/deploy/backup.sh" ] || /bin/bash "$HOME/anser/current/deploy/backup.sh" tick >> "$HOME/anser/backups/backup.log" 2>&1'
# shellcheck disable=SC2016
JOB_BEFORE='30 3 * * * /bin/bash "$HOME/anser/current/deploy/host.sh" backup nightly >> "$HOME/anser/backups/nightly.log" 2>&1'
RELEASE=
VERSION=
# cron starts a job with /usr/bin:/bin only.
PATH=$PATH:/usr/local/bin:/usr/bin:/bin:/snap/bin

die() { echo "ERROR: $*" >&2; exit 1; }
BAD=0
ok() { printf '  ok     %s\n' "$*"; }
bad() { printf '  FAIL   %s\n' "$*"; BAD=1; }
# What a shell cannot see or this user may not read: a person has to look. Not a failure.
unknown() { printf '  ?      %s\n' "$*"; }
note() { printf '  -      %s\n' "$*"; }
env_value() { { sed -n "s/^$1=//p" "$DIR/.env" 2>/dev/null || true; } | tail -n 1 | sed -e "s/^'\(.*\)'\$/\1/" -e 's/^"\(.*\)"$/\1/'; }
# "if f" and "f || ..." switch "set -e" off inside f. This keeps it on; the result is in TRY.
try() { set +e; (set -e; "$@"); TRY=$?; set -e; }
at_least() { [ "$(printf '%s\n' "$2" "$1" | sort -V | head -n 1)" = "$2" ]; } # version, the oldest that will do
me() { id -un; }

# The account's own environment (~/.bashrc, sshd's SetEnv) may hold settings of Compose for another project on this
# host: COMPOSE_FILE made "up" start that project's service under our name. None of them is obeyed, and cron, which
# starts the backup job, never had them. FOUND keeps their names for "check". Which Docker is asked (DOCKER_HOST,
# DOCKER_CONTEXT, DOCKER_CONFIG) stays the account's choice: a Docker without root is reached that way.
FOUND=$(compgen -v | grep -E '^(COMPOSE_|DOCKER_DEFAULT_PLATFORM$|BUILDX_BUILDER$)' | xargs || true)
# shellcheck disable=SC2086
[ -z "$FOUND" ] || unset $FOUND
# For deploy/tests only: their pretended host has this file from its administrator, as nobody else can write it. It
# names the project before .env exists, and Compose files to lay over the release's own (a stub for the application).
HOOK=/etc/anser-test
hook_value() { { sed -n "s/^$1=//p" "$HOOK" 2>/dev/null || true; } | tail -n 1; }
# Another name is the way out when something else on the host is called anser already.
COMPOSE_PROJECT_NAME=$(env_value COMPOSE_PROJECT_NAME)
[ -n "$COMPOSE_PROJECT_NAME" ] || COMPOSE_PROJECT_NAME=$(hook_value project)
export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-anser}
P=$COMPOSE_PROJECT_NAME
[[ $P =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "COMPOSE_PROJECT_NAME must be small letters, digits, - and _: $P"
OURS="label=com.docker.compose.project=$P"

connect() {
  local out
  command -v docker >/dev/null || die "docker is not installed on this host, or not on the PATH of a shell without a terminal."
  out=$(docker version --format '{{.Server.Version}}' 2>&1) ||
    die "Docker does not answer $(me): $(tail -n 1 <<< "$out"). 'remote.sh check' says what is missing."
  # buildx keeps its notes here and not in ~/.docker; the user's own Docker settings are read as they are.
  export BUILDX_CONFIG=$DIR/.buildx
}
use_docker() {
  local out
  connect
  out=$(taken)
  [ -z "$out" ] || die "Something else on this host has names of the project $P; this command could change or remove it, so nothing was done:
$out
Ask whose it is. To run under another name: COMPOSE_PROJECT_NAME=<name> in $DIR/.env; other addresses: NET_PREFIX (DEPLOY.md, step 1)."
}

REQUIRED="POSTGRES_PASSWORD ANSER_KEY_SECRET ANSER_PUBLIC_URL ANSER_ADMIN_EMAIL"
need_env() {
  local key
  [ -f "$DIR/.env" ] || die "$DIR/.env is missing. Run: remote.sh setup"
  chmod 700 "$DIR"
  chmod 600 "$DIR/.env"
  for key in $REQUIRED; do
    [ -n "$(env_value "$key")" ] || die "$key is empty in $DIR/.env"
  done
  if [ -n "$(env_value ANSER_DEV_LOGIN)" ] && [ -n "$(env_value TUNNEL_TOKEN)" ]; then
    die "ANSER_DEV_LOGIN and TUNNEL_TOKEN are both set in .env. The developer sign-in never runs behind the tunnel: remove that line."
  fi
  file_limit >/dev/null || die "ANSER_FILE_MAX_MB in .env must be a number from 1 to 95: Cloudflare refuses larger uploads."
  heic_known || die "HEIC_DECODER in .env must be 1 (the page has a decoder for HEIC pictures) or 0."
}
heic_known() { [[ $(env_value HEIC_DECODER) =~ ^[01]?$ ]]; }
# What a way to sign in still lacks when a part of it is set: the page would have no button for it, and say nothing.
# Asked by "up" and "check" only: a backup does not end for it.
half_way() { # MICROSOFT or GOOGLE
  local by=$1 key begun='' proof='' lacks='' needs=CLIENT_ID proofs="CLIENT_SECRET_FILE CLIENT_SECRET"
  if [ "$by" = MICROSOFT ]; then needs="TENANT_ID CLIENT_ID" proofs="CERTIFICATE_FILE $proofs"
  elif [ -n "$(env_value ANSER_AUTH_GOOGLE_WORKSPACE)" ]; then begun=1; fi
  for key in $needs; do
    if [ -n "$(env_value "ANSER_AUTH_${by}_$key")" ]; then begun=1; else lacks+=" ANSER_AUTH_${by}_$key"; fi
  done
  for key in $proofs; do [ -z "$(env_value "ANSER_AUTH_${by}_$key")" ] || begun=1 proof=1; done
  [ -n "$proof" ] || lacks+=" ANSER_AUTH_${by}_${proofs%% *}"
  [ -z "$begun" ] || echo "${lacks# }"
}
# MB per file. nginx and the backend both read the setting; above 95 an upload would not get through Cloudflare (100 MB).
file_limit() {
  local mb
  mb=$(env_value ANSER_FILE_MAX_MB)
  [[ ${mb:=50} =~ ^[1-9][0-9]?$ ]] && [ "$mb" -le 95 ] && echo "$mb"
}
# The backend's process is not this user. It reads secrets/ through this user's group (docker-compose.yml, group_add);
# on the host nobody else gets as far: $DIR is closed to them.
open_secrets() {
  [ -d "$DIR/secrets" ] || return 0
  chgrp -R "$(id -g)" "$DIR/secrets"
  chmod 750 "$DIR/secrets"
  find "$DIR/secrets" -mindepth 1 -type f -exec chmod 640 {} +
}

# --- a shared host ---

subnet() { local net; net=$(env_value NET_PREFIX); echo "${net:-10.213.71}.0/24"; }
number() { local a b c d; IFS=. read -r a b c d <<< "${1%/*}"; echo $(((a << 24) + (b << 16) + (c << 8) + d)); }
overlap() { # two IPv4 networks, each as address/bits
  local bits=$((${1#*/} < ${2#*/} ? ${1#*/} : ${2#*/}))
  [ $(($(number "$1") >> (32 - bits))) = $(($(number "$2") >> (32 - bits))) ]
}

images() { # [filter]: what has a name under which we build
  docker image ls --format '{{.Repository}}:{{.Tag}}' --filter "reference=$P-*" "$@" | grep -E "^$P-(backend|web|age):" || true
}
# What has one of our names and is not ours: "up" would take it over, or remove it as a leftover of the project.
# One line each. Reads only. $DIR/project says that Docker things were already made from here under this name.
taken() {
  local name owner from net named built mine='' nets=0
  [ "$(cat "$DIR/project" 2>/dev/null)" != "$P" ] || mine=1
  while IFS='|' read -r name owner from; do
    if [ "$owner" = "$P" ]; then
      case "$from" in
        "$DIR"/releases/*) ;;
        *) echo "  the container $name belongs to another Compose project that is also named $P (started from ${from:-an unknown folder})" ;;
      esac
    elif [[ $name =~ ^$P-(db|backend|web|tunnel|age)- ]]; then
      echo "  the container $name is not of this project, and has a name that ours would get"
    fi
  done < <(docker ps -a --format '{{.Names}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}')
  while IFS='|' read -r name owner; do
    case "$name" in "${P}_db" | "${P}_files") ;; *) continue ;; esac
    if [ "$owner" != "$P" ]; then echo "  the volume $name exists and was not made by a Compose project $P"
    elif [ -z "$mine" ]; then echo "  the volume $name exists, but nothing was started from $DIR yet: it is someone else's, or left by an earlier installation"; fi
  done < <(docker volume ls --format '{{.Name}}|{{.Label "com.docker.compose.project"}}' --filter "name=${P}_")
  while IFS='|' read -r name owner; do
    case "$name" in "${P}_edge" | "${P}_app") ;; *) continue ;; esac
    nets=$((nets + 1))
    if [ "$owner" != "$P" ]; then echo "  the network $name exists and was not made by a Compose project $P"
    elif [ -z "$mine" ]; then echo "  the network $name exists, but nothing was started from $DIR yet"; fi
  done < <(docker network ls --format '{{.Name}}|{{.Label "com.docker.compose.project"}}')
  # In this order: an image of ours that a build finishes in between is in the second list at least.
  named=$(images)
  built=$(images --filter "$OURS")
  while read -r name; do
    [ -n "$name" ] || continue
    if ! grep -qxF "$name" <<< "$built"; then echo "  the image $name was not built by a Compose project $P"
    elif [ -z "$mine" ]; then echo "  the image $name exists, but nothing was started from $DIR yet"; fi
  done <<< "$named"
  # Docker refuses a network whose addresses another one has: found here, before anything is built or started.
  if [ "$nets" != 2 ]; then
    while read -r name from; do
      case "$name" in "${P}_edge" | "${P}_app") continue ;; esac
      for net in $from; do
        [[ $net =~ ^[0-9.]+/[0-9]+$ ]] || continue
        ! overlap "$net" "$(subnet)" ||
          echo "  the Docker network $name has the addresses $net; ours would be $(subnet). Put three other numbers into NET_PREFIX in .env"
      done
    done < <(docker network ls -q | xargs -r docker network inspect -f '{{.Name}}{{range .IPAM.Config}} {{.Subnet}}{{end}}' 2>/dev/null)
  fi
}

# --- the backup job ---

running() { grep -qsxE "$1" /proc/[0-9]*/comm; } # a process of that name, whoever owns it
lingers() { [ -e "/var/lib/systemd/linger/$(me)" ]; }
cron_lines() { # this user's crontab; fails when cron does not let this user have one
  local out
  if out=$(crontab -l 2>/dev/null); then [ -z "$out" ] || printf '%s\n' "$out"
  else [[ $(crontab -l 2>&1 || true) == *"no crontab for"* ]]; fi
}
user_systemd() {
  command -v systemctl >/dev/null || return 1
  # Missing in a session that did not come through the login service, such as a cron job.
  export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
  systemctl --user show-environment >/dev/null 2>&1
}
scheduler() { # cron | systemd | none
  if command -v crontab >/dev/null && cron_lines >/dev/null 2>&1; then echo cron
  elif user_systemd; then echo systemd
  else echo none; fi
}

# Which job belongs to the release that runs. Before the first "up" the one of today: it is silent until then.
regular() { [ ! -e "$DIR/current/VERSION" ] || [ -e "$DIR/current/deploy/backup.sh" ]; }
ours_in() { grep -F -e "$MARK" -e "$MARK_BEFORE" <<< "$1"; } # lines of a crontab

install_job() {
  local lines line="$JOB $MARK" what='Backup job (every minute it looks whether a backup is due)' runs='*-*-* *:*:00'
  # Only the process itself is ended with the service: what hangs on a silent mount cannot be, and systemd would wait for it.
  local service=('ConditionPathExists=%h/anser/current/deploy/backup.sh' '' '[Service]' 'Type=oneshot' 'KillMode=process'
    'ExecStart=/bin/bash %h/anser/current/deploy/backup.sh tick' 'StandardOutput=append:%h/anser/backups/backup.log')
  if ! regular; then
    line="$JOB_BEFORE $MARK_BEFORE" what='Nightly backup (03:30)' runs='*-*-* 03:30:00'
    service=('' '[Service]' 'Type=oneshot' 'ExecStart=/bin/bash %h/anser/current/deploy/host.sh backup nightly'
      'StandardOutput=append:%h/anser/backups/nightly.log')
    # From now on "status" expects a dump every night.
    date '+%F %T' > "$BACKUPS/nightly.since"
  fi
  case "$(scheduler)" in
    cron)
      # Never written unless it could be read: every other line goes back as it was.
      lines=$(cron_lines) || die "The crontab of $(me) could not be read, so it was not changed."
      { [ -z "$lines" ] || grep -vF -e "$MARK" -e "$MARK_BEFORE" <<< "$lines" || true; echo "$line"; } | crontab -
      remove_units
      echo "$what: one line in the crontab of $(me)."
      ;;
    systemd)
      mkdir -p "$UNITS"
      printf '%s\n' "# Installed by anser's \"setup\"; \"setup --remove-job\" takes it out." '[Unit]' \
        'Description=anser: backup' "${service[@]}" 'StandardError=inherit' > "$UNITS/$UNIT.service"
      printf '%s\n' "# Installed by anser's \"setup\"; \"setup --remove-job\" takes it out." '[Unit]' \
        'Description=anser: backup' '' '[Timer]' "OnCalendar=$runs" 'AccuracySec=5s' '' \
        '[Install]' 'WantedBy=timers.target' > "$UNITS/$UNIT.timer"
      systemctl --user daemon-reload
      systemctl --user enable -q "$UNIT.timer"
      systemctl --user restart "$UNIT.timer"
      echo "$what: the systemd user timer $UNIT.timer, as this host has no cron for $(me)."
      lingers || echo "NOTE: it runs only while $(me) is logged in, until the administrator has run once: sudo loginctl enable-linger $(me)"
      ;;
    none)
      echo "NOTE: nothing on this host can start the backups: no cron for $(me), and no systemd user session. See 'remote.sh check'."
      ;;
  esac
}
# After another release began to run: is the job that is installed the one that belongs to it? One that was taken out stays out.
switch_job() {
  local mark=$MARK other=$MARK_BEFORE lines='' word='backup.sh tick'
  regular || mark=$MARK_BEFORE other=$MARK word='backup nightly'
  if command -v crontab >/dev/null && lines=$(cron_lines) && ours_in "$lines" >/dev/null; then
    if grep -qF "$mark" <<< "$lines" && ! grep -qF "$other" <<< "$lines"; then return; fi
  elif [ -e "$UNITS/$UNIT.service" ]; then
    ! grep -qF "$word" "$UNITS/$UNIT.service" || return 0
  else return 0; fi
  install_job
}
remove_units() {
  [ -e "$UNITS/$UNIT.timer" ] || [ -e "$UNITS/$UNIT.service" ] || return 0
  ! user_systemd || systemctl --user disable -q --now "$UNIT.timer" 2>/dev/null || true
  rm -f "$UNITS/$UNIT.timer" "$UNITS/$UNIT.service"
  ! user_systemd || systemctl --user daemon-reload
  # The folders too, when nothing else is in them.
  rmdir "$UNITS/timers.target.wants" "$UNITS" "${UNITS%/user}" 2>/dev/null || true
  echo "The systemd user timer $UNIT.timer is removed."
}
remove_job() {
  local lines rest
  if command -v crontab >/dev/null && lines=$(cron_lines) && ours_in "$lines" >/dev/null; then
    rest=$(grep -vF -e "$MARK" -e "$MARK_BEFORE" <<< "$lines" || true)
    if [ -n "$rest" ]; then printf '%s\n' "$rest" | crontab -; else crontab -r; fi
    echo "The backup job is out of the crontab of $(me); its other lines are as they were."
  fi
  remove_units
}
# For "check" and "status": is it installed, does it run, and will it without anyone logged in.
job() {
  local how name='the backup job' mark=$MARK often='every minute' looked age=''
  regular || name='the nightly backup' mark=$MARK_BEFORE often='03:30'
  how=$(scheduler)
  if [ "$mark" = "$MARK" ] && [ -e "$DIR/current/VERSION" ]; then
    looked=$(stat -c %Y "$BACKUPS/.looked" 2>/dev/null || stat -c %Y "$DIR/current")
    age=$(($(date +%s) - looked))
    [ ! -e "$BACKUPS/.looked" ] || often="$often; last look $(if [ "$age" -lt 120 ]; then echo "$age s"; else echo "$((age / 60)) minutes"; fi) ago"
  fi
  case "$how" in
    cron)
      if ! grep -qF "$mark" <<< "$(cron_lines)"; then how=''
      elif ! running 'cron|crond' && ! systemctl is-active -q cron crond 2>/dev/null; then
        bad "$name is in the crontab, but no cron runs on this host. The administrator: sudo systemctl enable --now cron"
        age=''
      else ok "$name: a line in the crontab of $(me), $often"; fi
      ;;
    systemd)
      lingers || bad "no cron here, and a systemd user timer runs only while $(me) is logged in. The administrator, once: sudo loginctl enable-linger $(me)"
      if ! systemctl --user is-active -q "$UNIT.timer" 2>/dev/null; then how=''
      else ok "$name: systemd user timer $UNIT.timer, $often; next $(systemctl --user show "$UNIT.timer" -p NextElapseUSecRealtime --value)"; fi
      ;;
    none)
      bad "nothing here can start the backups: no cron for $(me), and no systemd user session. The administrator: install cron, or sudo loginctl enable-linger $(me)"
      return
      ;;
  esac
  if [ -n "$how" ]; then
    # While a run is at work there are no looks.
    if [ "${age:-0}" -gt 600 ] && { [ ! -e "$BACKUPS/.backup.lock" ] || flock -n "$BACKUPS/.backup.lock" true; }; then
      bad "$name has not looked for $((age / 60)) minutes, although it is installed: see $BACKUPS/backup.log, and this host's log of cron"
    fi
  elif [ -e "$DIR/.env" ]; then bad "$name is not installed: run 'setup'"
  else note "the backup job comes with 'setup' ($(scheduler))"; fi
}

# --- releases ---

# A release is named by its commit, which tells no order: ARRIVED counts the calls of "code".
releases() { # ids, oldest first
  local file
  for file in "$DIR"/releases/*/ARRIVED; do
    [ -f "$file" ] || continue
    echo "$(cat "$file") $(basename "$(dirname "$file")")"
  done | sort -n | cut -d ' ' -f 2
}
newest_release() { # the newest one that was not rolled back
  local id newest=''
  for id in $(releases); do
    [ -e "$DIR/releases/$id/ROLLED_BACK" ] || newest=$id
  done
  echo "$newest"
}
use_release() { # [id]; without: the one that runs, or before the first "up" the newest
  local id=${1:-}
  [ -n "$id" ] || id=$(cat "$DIR/current/VERSION" 2>/dev/null || newest_release)
  [ -n "$id" ] || die "No release on this host. Run: remote.sh code"
  [ -f "$DIR/releases/$id/docker-compose.yml" ] || die "No release $id in $DIR/releases"
  # Always the same spelling of the folder: Compose recreates a container whose paths changed.
  RELEASE=$DIR/releases/$id
  VERSION=$id
}
# Always the release's own file, named here: never what Compose would find by itself or be told by the environment.
compose() {
  local files=(-f docker-compose.yml) file logo=()
  for file in $(hook_value files | tr ':' ' '); do files+=(-f "$file"); done
  # The logo that came with the release; without one what .env names, or the product's own mark.
  [ ! -d "$RELEASE/brand" ] || logo=(BRAND_DIR=./brand)
  (cd "$RELEASE" && ANSER_VERSION=$VERSION ANSER_ENV_FILE=$DIR/.env ANSER_SECRETS_DIR=$DIR/secrets \
    ANSER_HOST_GID=$(id -g) env "${logo[@]}" docker compose -p "$P" --env-file "$DIR/.env" "${files[@]}" "$@")
}
rollback_value() { sed -n "s/^$1=//p" "$DIR/rollback" 2>/dev/null || true; }
# One at a time: two commands that dump, load or swap at the same moment write one file, or take the database from
# under each other. Held until this process ends. The file says who holds it.
alone() { # what, seconds to wait
  # Nothing of ours here yet: the command says so itself, and leaves no file behind.
  [ -d "$DIR" ] || return 0
  exec 9>> "$DIR/.lock"
  if ! flock -w "$2" 9; then
    die "Another command is changing things on this host: $(head -n 1 "$DIR/.lock" 2>/dev/null). Run this one again when that has ended."
  fi
  echo "'$1' of $(me), started $(date '+%F %T'), process $$" > "$DIR/.lock"
}
container() { docker ps -q --filter "$OURS" --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False; }
# For "check" and "status", which only look: every container of ours in one question to Docker. By service: its id,
# "status (health)", start time, the release id of its image, that image, restart policy, ports taken on the host.
declare -A CID=() STATE=() SINCE=() RUNS=() IMAGE=() POLICY=() PORTS=()
# The health is asked for by "index": a container that never started has none, and Docker ends the whole answer at a
# field that is not there.
look() {
  local id service status health since runs image policy ports
  # shellcheck disable=SC2016
  local ask='{{.Id}}|{{index .Config.Labels "com.docker.compose.service"}}|{{.State.Status}}|{{with index .State "Health"}}{{.Status}}{{else}}no health check{{end}}|{{.State.StartedAt}}|{{index .Config.Labels "org.opencontainers.image.version"}}|{{.Image}}|{{.HostConfig.RestartPolicy.Name}}|{{range $port, $to := .HostConfig.PortBindings}}{{$port}} {{end}}'
  CID=() STATE=() SINCE=() RUNS=() IMAGE=() POLICY=() PORTS=()
  while IFS='|' read -r id service status health since runs image policy ports; do
    [ -n "$service" ] || continue
    CID[$service]=$id STATE[$service]="$status ($health)" SINCE[$service]=$since RUNS[$service]=$runs IMAGE[$service]=$image
    POLICY[$service]=$policy PORTS[$service]=$ports
  done < <(docker ps -aq --filter "$OURS" --filter label=com.docker.compose.oneoff=False | xargs -r docker inspect -f "$ask")
}
# The regular backups: backup.sh of the release that runs, or before the first "up" of the newest one.
has_backups() { [ -e "$RELEASE/deploy/backup.sh" ]; }
backups() { bash "$RELEASE/deploy/backup.sh" "$@" < /dev/null 9>&-; }
regular_backup() { # words of backup.sh
  use_release
  if has_backups; then exec bash "$RELEASE/deploy/backup.sh" "$@"; fi
  # A release from before them: a dump of now, by its own script.
  [ $# = 0 ] || [ "$1" = now ] || die "The version that runs here ($VERSION) has no such backups, only a nightly dump. First 'code' and 'up' of a newer one."
  exec bash "$RELEASE/deploy/host.sh" backup manual
}
# For "check" and "status", with a release here.
backup_section() {
  local last
  echo "Backup"
  job
  [ -e "$DIR/current/VERSION" ] || return 0
  use_release
  if has_backups; then backups status || BAD=1; return 0; fi
  last=$(find "$BACKUPS" -maxdepth 1 -name 'anser_nightly_*.dump*' ! -name '*.part' -mmin -1560 2>/dev/null | sort | tail -n 1)
  if [ -n "$last" ]; then ok "last nightly: $(basename "$last")"
  elif [ -n "$(find "$BACKUPS/nightly.since" -mmin +1560 2>/dev/null)" ]; then bad "no nightly dump in the last 26 hours: see $BACKUPS/nightly.log"
  else note "no nightly dump yet (03:30)"; fi
}
schema() { compose exec -T db psql -qtAX -U anser -d anser -c 'select version_num from alembic_version' 2>/dev/null || true; }

# Our folder, and nothing else that happens to have its name. Before the first file of ours arrives.
prepare() {
  if [ -d "$DIR" ] && [ ! -e "$DIR/.env" ] && [ ! -e "$DIR/.env.example" ] && [ ! -d "$DIR/releases" ] && [ -n "$(ls -A "$DIR")" ]; then
    die "$DIR exists and is something else. Move it away, or deploy from another account."
  fi
  umask 077
  mkdir -p "$DIR/releases"
  chmod 700 "$DIR"
}

release() { # id: takes over what "remote.sh code" copied into releases/.incoming
  local id=${1:-} incoming=$DIR/releases/.incoming last
  [[ $id =~ ^[0-9a-f]{7,40}(-[0-9a-f]{7})?$ ]] || die "not a release id: $id"
  [ "$(cat "$incoming/VERSION" 2>/dev/null)" = "$id" ] || die "The copy is incomplete. Run 'code' again."
  last=$(releases | tail -n 1)
  last=$(cat "$DIR/releases/$last/ARRIVED" 2>/dev/null || echo 0)
  if [ -d "$DIR/releases/$id" ]; then
    # The same commit and logo have the same files; the folder that containers were started from stays as it is.
    rm -rf "$incoming"
    rm -f "$DIR/releases/$id/ROLLED_BACK"
    echo "Nothing new: release $id is on the host already. Start it with: remote.sh up"
  else
    mv "$incoming" "$DIR/releases/$id"
    echo "Release $id is on the host. Start it with: remote.sh up"
  fi
  # Asked for last, so it is what "up" starts.
  echo $((last + 1)) > "$DIR/releases/$id/ARRIVED"
}

# Only releases and images of ours: the build cache and everything else in Docker belong to the whole host.
prune() { # keeps the running release, the one "rollback" returns to, and the newest few
  local keep id n=0
  keep=" $(cat "$DIR/current/VERSION") $(rollback_value release) "
  for id in $(releases | tac); do
    n=$((n + 1))
    case "$keep" in *" $id "*) continue ;; esac
    [ "$n" -gt "$KEEP_RELEASES" ] || continue
    rm -rf "$DIR/releases/$id"
    docker image rm "$P-backend:$id" "$P-web:$id" >/dev/null 2>&1 || true
  done
  docker image prune -f --filter "$OURS" >/dev/null 2>&1 || true
}

# --- first installation ---

setup() { # <public-url> <admin> [<project>]; --remove-job
  local url=${1:-} email=${2:-} name=${3:-} new=$DIR/.env.new key found
  if [ "$url" = --remove-job ]; then
    remove_job
    return
  fi
  umask 077
  mkdir -p "$DIR/secrets" "$DIR/releases" "$BACKUPS"
  chmod 700 "$DIR" "$BACKUPS"
  open_secrets
  if [ -e "$DIR/.env" ]; then
    echo ".env exists: kept unchanged"
    install_job
    return
  fi
  [[ $url =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] ||
    die "First setup needs the public address, without a trailing slash: setup https://anser.example.com admin@example.com"
  [[ $email =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || die "First setup needs the first administrator's e-mail as second argument"
  # A third argument: the name of the Compose project, when "check" found anser taken on this host.
  if [ -n "$name" ]; then
    [[ $name =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "The project name must be small letters, digits, - and _: $name"
    P=$name
    OURS="label=com.docker.compose.project=$P"
  fi
  connect
  if docker volume inspect "${P}_db" >/dev/null 2>&1; then
    die "A Docker volume ${P}_db exists already. The database of an earlier installation here? Then put its .env back: a new one would not match its password. Someone else's? Then give another project name: setup $url $email <name>"
  fi
  PW=$(random 24) KEY=$(random 32) URL=$url EMAIL=$email NAME=$name awk '
    /^POSTGRES_PASSWORD=/        { print "POSTGRES_PASSWORD=" ENVIRON["PW"]; next }
    /^ANSER_KEY_SECRET=/        { print "ANSER_KEY_SECRET=" ENVIRON["KEY"]; next }
    /^ANSER_PUBLIC_URL=/        { print "ANSER_PUBLIC_URL=" ENVIRON["URL"]; next }
    /^ANSER_ADMIN_EMAIL=/       { print "ANSER_ADMIN_EMAIL=" ENVIRON["EMAIL"]; next }
    /^#COMPOSE_PROJECT_NAME=/ && ENVIRON["NAME"] != "" { print "COMPOSE_PROJECT_NAME=" ENVIRON["NAME"]; next }
    { print }' "$DIR/.env.example" > "$new"
  [ -z "$name" ] || grep -q "^COMPOSE_PROJECT_NAME=$name\$" "$new" || { rm "$new"; die ".env.example has no line #COMPOSE_PROJECT_NAME="; }
  for key in $REQUIRED; do
    grep -q "^$key=." "$new" || { rm "$new"; die ".env.example has no line $key="; }
  done
  mv -n "$new" "$DIR/.env"
  echo ".env written with new random secrets (mode 600)"
  install_job
  found=$(taken)
  [ -z "$found" ] || printf '%s\n' "NOTE: these on this host have names or addresses of the project $P; 'up' refuses until that is settled ('remote.sh check'):" "$found"
}
random() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; } # bytes, as hex

# --- check ---

check_host() {
  local os tool missing='' free total avail
  echo "Host"
  # shellcheck disable=SC1091
  os=$(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-}")
  ok "Linux on $(uname -m), ${os:-an unnamed system}, bash ${BASH_VERSION%%[^0-9.]*}"
  for tool in awk comm curl df find findmnt flock grep gzip lsblk od rsync sed setsid sha256sum sort stat tac tar xargs; do
    command -v "$tool" >/dev/null || missing="$missing $tool"
  done
  if [ -n "$missing" ]; then
    bad "missing on this host:$missing"
    return 1
  elif date -u -d '2026-01-01 00:00:00' +%s >/dev/null 2>&1 && stat -c %a / >/dev/null 2>&1 && df -BG --output=avail / >/dev/null 2>&1 &&
    find / -maxdepth 0 -mmin +0 -printf '' 2>/dev/null && sort -V /dev/null && xargs -r true < /dev/null && sed --version >/dev/null 2>&1; then
    ok "the GNU tools the scripts use are here"
  else
    bad "date, stat, df, find, sort, xargs or sed is not the GNU one: the scripts would misread their answers"
    return 1
  fi
  for tool in ssh ssh-keygen ssh-keyscan; do
    command -v "$tool" >/dev/null || note "no $tool: backups cannot go to another machine over SSH"
  done
  command -v openssl >/dev/null || note "no openssl: 'status' cannot read when a sign-in certificate ends"
  if [ "$(id -u)" = 0 ]; then note "logged in as root: no command here needs it, an ordinary user who may use Docker is enough"
  else ok "$(me) is an ordinary user; no command here asks for root"; fi
  free=$(df -BG --output=avail "$HOME" | tail -n 1 | tr -dc 0-9)
  if [ "$free" -ge 5 ]; then ok "$free GB free in $HOME, for releases and backups"; else bad "$free GB free in $HOME, 5 needed for releases and backups"; fi
  total=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)
  avail=$(awk '/^MemAvailable/ { print int($2 / 1024) }' /proc/meminfo)
  if [ "$total" -lt 3800 ]; then bad "$total MB of memory, 4096 needed (the build of the web page takes most)"
  elif [ "$avail" -lt 1024 ]; then bad "$avail MB of $total MB memory are free now, 1024 needed: other projects use the rest"
  else ok "$avail MB of $total MB memory are free now"; fi
}

# Asked once: where Docker keeps its data, whether it runs without root, whether it keeps containers over its restart.
INFO=
info() { # number of the answer
  [ -n "$INFO" ] || INFO=$(docker info --format '{{.DockerRootDir}}|{{.SecurityOptions}}|{{.LiveRestoreEnabled}}' 2>/dev/null || echo '||')
  cut -d '|' -f "$1" <<< "$INFO"
}
# Images, the build cache, the database and shared files lie where Docker keeps its data. GB, or nothing where it cannot be
# measured. After "look".
free_room() {
  local root free=''
  root=$(info 1)
  if [ -d "$root" ]; then free=$(df -BG --output=avail "$root" 2>/dev/null | tail -n 1 | tr -dc 0-9)
  elif [ "${STATE[db]:-}" = "running (healthy)" ]; then
    # Docker runs elsewhere, or keeps its data out of this user's sight: measured from a container of ours.
    free=$(docker exec "${CID[db]}" df -BG --output=avail /var/lib/postgresql 2>/dev/null | tail -n 1 | tr -dc 0-9)
  fi
  echo "$free"
}
ROOM=10 # GB
room() {
  local root free
  root=$(info 1)
  free=$(free_room)
  if [ -z "$free" ]; then unknown "free room for Docker's data${root:+ ($root)} cannot be measured before 'up'"
  elif [ "$free" -ge "$ROOM" ]; then ok "$free GB free for Docker's data${root:+ ($root)}"
  else bad "$free GB free for Docker's data${root:+ ($root)}, $ROOM needed. It is shared: ask before removing anything that is not ours"; fi
}

# What the account's environment says about Docker and Compose. Reads only.
check_environment() {
  local name
  for name in $FOUND; do
    note "$name is set in the environment of $(me) (for another project?): our commands do not obey it"
  done
  for name in DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG; do
    [ -z "${!name-}" ] ||
      unknown "$name is set in the environment of $(me): these commands ask the Docker it names. The backup job is started without it: make sure it reaches the same Docker (see 'Backup' in 'status')"
  done
}

check_docker() { # fails when Docker cannot be used
  local out
  if ! command -v docker >/dev/null; then
    bad "docker is not installed, or not on the PATH of a shell without a terminal"
    return 1
  fi
  if ! out=$(docker version --format '{{.Server.Version}}' 2>&1); then
    case "$out" in
      *"permission denied"*) bad "$(me) may not use Docker. The administrator, once: sudo usermod -aG docker $(me). Then log out and in again" ;;
      *) bad "Docker does not answer: $(tail -n 1 <<< "$out")" ;;
    esac
    return 1
  fi
  if at_least "$out" 25.0; then ok "Docker Engine $out, and $(me) may use it without sudo"
  else bad "Docker Engine $out: 25.0 or newer is needed (the health checks of docker-compose.yml)"; fi
  out=$(docker compose version --short 2>/dev/null || true)
  if [ -z "$out" ]; then bad "the Compose plugin is missing: 'docker compose version' fails"
  elif at_least "${out#v}" 2.20.2; then ok "Compose ${out#v}"
  else bad "Compose ${out#v}: 2.20.2 or newer is needed"; fi
  if out=$(docker buildx version 2>/dev/null); then ok "buildx $(awk '{ print $2 }' <<< "$out")"
  else bad "the buildx plugin is missing: the images cannot be built here"; fi
  room
  [[ $(info 2) != *rootless* ]] ||
    note "Docker runs without root, as a service of $(me): it starts with the machine only when lingering is on (loginctl enable-linger)"
}

# The registries the images come from, and with the same answer how far this host's clock is from theirs.
check_outside() {
  local head theirs off sync
  if ! head=$(curl -sI -m 10 https://registry-1.docker.io/v2/ 2>/dev/null) || [ -z "$head" ]; then
    bad "no answer from https://registry-1.docker.io within 10 s: without outbound HTTPS no image can be fetched and the tunnel cannot connect"
    return
  fi
  ok "outbound HTTPS works (Docker Hub answers)"
  sync=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)
  theirs=$(date -u -d "$(sed -n 's/^[Dd]ate: *//p' <<< "$head" | tr -d '\r')" +%s 2>/dev/null) || theirs=''
  if [ -z "$theirs" ]; then unknown "the clock could not be compared with another machine's${sync:+; this host says synchronised: $sync}"
  else
    off=$(($(date +%s) - theirs))
    if [ "${off#-}" -le 30 ]; then ok "the clock is right (${off#-} s from Docker Hub's${sync:+; synchronised: $sync})"
    else bad "the clock is ${off#-} s off: sign-in with Microsoft fails with a wrong clock. The administrator: a time service (timedatectl set-ntp true)"; fi
  fi
}

# A container that holds the Docker socket can replace ours, for example an image updater.
check_others() {
  local found
  found=$(taken)
  if [ -z "$found" ]; then ok "nothing else has a name of the project $P, and the addresses $(subnet) are free or ours"
  else
    bad "these have names or addresses of the project $P. 'up' refuses until that is settled: ask whose they are, or take another name (COMPOSE_PROJECT_NAME in .env) or other addresses (NET_PREFIX)"
    echo "$found"
  fi
  # Docker does not look at the host's own routes: with our networks, addresses the host reaches today would end in them.
  found=$(ip -4 route show 2>/dev/null | awk '$1 ~ "/" && $0 !~ / dev (docker0|br-[0-9a-f]+)( |$)/ { print $1 }' |
    while read -r net; do ! overlap "$net" "$(subnet)" || echo "$net"; done | xargs)
  [ -z "$found" ] ||
    unknown "this host has its own route to $found, and our containers would take $(subnet): machines with those addresses could no longer be reached from here. If there are such machines, set NET_PREFIX in .env"
  found=$(docker ps -aq | xargs -r docker inspect -f '{{.Name}}{{range .Mounts}} {{.Source}}{{end}}' 2>/dev/null |
    awk '/docker[a-z.]*\.sock/ { sub("^/", "", $1); print $1 }' | xargs || true)
  if [ -z "$found" ]; then ok "no container holds the Docker socket"
  else unknown "these hold the Docker socket: $found. If one updates images by itself, make sure it leaves the project $P alone (DEPLOY.md, step 1)"; fi
}

# Whether Docker starts with the machine. Reads only.
boot() {
  local unit state=''
  if [ ! -d /run/systemd/system ] || ! command -v systemctl >/dev/null; then
    unknown "this host has no systemd: ask its administrator whether Docker starts when the machine starts"
    return
  fi
  if [[ $(info 2) == *rootless* ]]; then
    if ! user_systemd || [ "$(systemctl --user is-enabled docker.service 2>/dev/null || true)" != enabled ]; then
      bad "Docker runs as a service of $(me) that is not enabled: systemctl --user enable docker"
    elif lingers; then ok "Docker starts when the machine starts (a service of $(me), lingering is on)"
    else bad "Docker runs as a service of $(me) and stops when $(me) logs out. The administrator, once: sudo loginctl enable-linger $(me)"; fi
    return
  fi
  for unit in docker.service snap.docker.dockerd.service; do
    state=$(systemctl is-enabled "$unit" 2>/dev/null || true)
    [ -z "$state" ] || [ "$state" = not-found ] || break
  done
  case "$state" in
    enabled) ok "Docker starts when the machine starts ($unit is enabled)" ;;
    "" | not-found) unknown "no docker.service on this host: ask its administrator how Docker starts when the machine starts" ;;
    *) bad "Docker does not start when the machine starts ($unit is $state). The administrator, once: sudo systemctl enable $unit" ;;
  esac
  [ "$(info 3)" != true ] ||
    note "Docker keeps containers running while its service restarts (live restore): such a restart is no stand-in for a reboot"
}
up_since() { date -d "@$(($(date +%s) - $(cut -d. -f1 /proc/uptime)))" '+%F %H:%M'; }

# Docker starts an image it has, whatever processor it is for: one that another project fetched for another processor
# then runs under emulation, or not at all. After "look".
processors() {
  local service ours theirs
  ours=$(docker version --format '{{.Server.Arch}}' 2>/dev/null || true)
  [ -n "$ours" ] || return 0
  for service in db backend web tunnel; do
    [ -n "${CID[$service]:-}" ] || continue
    theirs=$(docker image inspect -f '{{.Architecture}}' "${IMAGE[$service]}" 2>/dev/null || true)
    if [ -z "$theirs" ] || [ "$theirs" = "$ours" ]; then continue; fi
    bad "$service: its image is built for $theirs, and this host is $ours: it runs under emulation, or not at all. Fetch or build it for this host (for a pinned image: docker pull --platform linux/$ours <the image of $service in docker-compose.yml>), then 'up'"
  done
}

check_services() { # after "look"
  local service
  if [ "${#CID[@]}" = 0 ]; then
    note "no containers yet: run 'up', then 'check' again"
    return
  fi
  processors
  for service in db backend web tunnel; do
    if [ -z "${CID[$service]:-}" ]; then
      if [ "$service" = tunnel ] && [ -z "$(env_value TUNNEL_TOKEN)" ]; then note "tunnel: no TUNNEL_TOKEN, switched off"
      else bad "$service: no container"; fi
      continue
    fi
    case "${POLICY[$service]} ${STATE[$service]%% *}" in
      "always "* | "unless-stopped running" | "unless-stopped restarting") ok "$service: restart policy ${POLICY[$service]}" ;;
      "unless-stopped "*) bad "$service: ${STATE[$service]%% *}, and Docker leaves a stopped container stopped. Run 'up'" ;;
      *) bad "$service: restart policy ${POLICY[$service]}" ;;
    esac
    [ -z "${PORTS[$service]}" ] || bad "$service: takes a port of the host (${PORTS[$service]}). On a shared host we take none: start it with 'up', not by hand"
  done
}

# The database keeps the password of its first start. By its name in the network: from 127.0.0.1 it asks for none.
db_password() {
  local id said
  id=$(container db 2>/dev/null); [ -n "$id" ] || return 0
  said=$(PGPASSWORD=$(env_value POSTGRES_PASSWORD) docker exec -e PGPASSWORD "$id" psql -qtAX -h db -U anser -d postgres -c 'select 1' 2>&1 < /dev/null) || true
  ! grep -q 'password authentication failed' <<< "$said" ||
    bad "the database here does not take POSTGRES_PASSWORD of .env: it has the one it was first started with. Was an old .env put in place of the one 'setup' made? Put that one back and take single values over (OPERATIONS.md, 'Moving to another machine')"
}
check() {
  local mode key crypt=''
  check_host || return 1
  echo "Docker"
  if command -v docker >/dev/null; then look 2>/dev/null || true; fi
  check_environment
  if check_docker; then
    check_outside
    echo "Other projects on this host"
    check_others
    echo "Restart without anyone at the machine"
    boot
    check_services
  else
    echo "Restart without anyone at the machine"
    unknown "Docker could not be asked: its start with the machine and the restart policies are not checked"
  fi
  note "the machine runs since $(up_since)"
  ! grep -qx crypt <<< "$(lsblk -rno TYPE 2>/dev/null)" || crypt=" An encrypted disk is in use here."
  unknown "not visible from a shell: whether the machine asks for a passphrase when it starts.$crypt Ask its administrator (DEPLOY.md, step 2)"
  unknown "not visible from a shell: whether the machine switches itself on again after a power cut. Ask its administrator (DEPLOY.md, step 2)"
  [ "$(cat /sys/fs/selinux/enforce 2>/dev/null)" != 1 ] ||
    unknown "SELinux is enforcing: the backend may be refused the files in secrets/ (OPERATIONS.md, 'When something is wrong')"

  if [ -f "$DIR/.env" ] && docker version >/dev/null 2>&1; then backup_section; else echo "Backup"; job; fi

  echo "Settings"
  if [ ! -f "$DIR/.env" ]; then
    note "no .env yet: run 'setup'"
  else
    mode=$(stat -c %a "$DIR/.env")
    if [ "$mode" = 600 ]; then ok ".env is readable by its owner only"; else bad ".env has mode $mode, not 600"; fi
    mode=$(stat -c %a "$DIR")
    if [ "$mode" = 700 ]; then ok "$DIR is closed to every other user of this host"; else bad "$DIR has mode $mode, not 700: other users of this host can read secrets and dumps"; fi
    for key in $(sed -n 's/^\([A-Z_][A-Z0-9_]*\)=.*/\1/p' "$DIR/.env" | sort | uniq -d); do
      bad "$key stands twice in .env, and only the last line counts. Remove the other"
    done
    for key in $REQUIRED; do
      [ -n "$(env_value "$key")" ] || bad "$key is empty in .env"
    done
    db_password
    [ -z "$(env_value ANSER_DEV_LOGIN)" ] || bad "ANSER_DEV_LOGIN is set: the developer sign-in needs no proof of who signs in. Remove the line"
    file_limit >/dev/null || bad "ANSER_FILE_MAX_MB must be a number from 1 to 95: Cloudflare refuses larger uploads"
    heic_known || bad "HEIC_DECODER must be 1 or 0"
    [ -n "$(env_value TUNNEL_TOKEN)" ] || note "TUNNEL_TOKEN is empty: the site answers inside Docker only"
    for key in MICROSOFT GOOGLE; do
      [ -z "$(half_way $key)" ] || bad "ANSER_AUTH_${key}_* is not complete, so nobody can sign in that way. Empty: $(half_way $key)"
    done
    [ -n "$(env_value ANSER_AUTH_MICROSOFT_CLIENT_ID)$(env_value ANSER_AUTH_GOOGLE_CLIENT_ID)" ] ||
      note "ANSER_AUTH_MICROSOFT_CLIENT_ID and ANSER_AUTH_GOOGLE_CLIENT_ID are empty: nobody can sign in"
    [ -n "$(env_value BACKUP_AGE_RECIPIENT)" ] || note "BACKUP_AGE_RECIPIENT is empty: backups are not encrypted, and .env and secrets/ are in none"
  fi
  return "$BAD"
}

# --- database ---

start_db() { # fails early when the server keeps crashing, as with a damaged volume
  local i id
  compose up -d --no-deps db >/dev/null 2>&1 || { compose up -d --no-deps db; return 1; }
  for ((i = 0; i < 150; i++)); do
    id=$(compose ps -aq db)
    case "$(docker inspect -f '{{.State.Health.Status}} {{.RestartCount}}' "$id" 2>/dev/null || true)" in
      healthy*) return 0 ;;
      *" 0" | *" 1" | *" 2" | "") ;;
      *) return 1 ;;
    esac
    sleep 1
  done
  return 1
}
# For a look: a database that answers stays the container it is. The release at hand may name another image than the one that
# runs, and Compose would make the container anew.
see_db() {
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$(compose ps -q --status running db)" 2>/dev/null)" = healthy ] || start_db
}
# Before anything is stopped: this release's image of the database is here, or comes now. Somebody may have cleaned it away.
get_db() {
  local image
  image=$(compose config --images | grep -E '(^|/)postgres:')
  docker image inspect "$image" > /dev/null 2>&1 || docker pull -q "$image" > /dev/null
}
sql() { compose exec -T db psql -qX -v ON_ERROR_STOP=1 -U anser -d postgres -c "$1"; }

# Dumped and read back inside the container, so only a complete archive leaves it.
dump_out() {
  compose exec -T db sh -c 'f=/tmp/anser.$$.dump; trap "rm -f $f" EXIT
    pg_dump -U anser -Fc -f $f anser && pg_restore -f /dev/null $f && cat $f'
}

LAST_DUMP=
# What "rollback" and an undone restore read on this machine: few, and never encrypted. The regular ones: backup.sh.
backup() { # update | restore | rollback
  local kind=$1 file part keep
  umask 077
  mkdir -p "$BACKUPS"
  file=$BACKUPS/anser_${kind}_$(date +%Y%m%d_%H%M%S).dump
  part=$file.$$.part
  if dump_out > "$part"; then mv "$part" "$file"; fi
  if [ ! -f "$file" ]; then
    rm -f "${part:?}"
    die "$(date '+%F %T') the dump failed"
  fi
  # Each kind has its own quota. Beside it stays the one that "rollback" would load, however many tries came after it. Those that "rollback"
  # makes stay until the next update has succeeded: they alone hold what a step back threw away.
  keep=$(rollback_value dump)
  [ "$kind" = rollback ] || find "$BACKUPS" -maxdepth 1 -name "anser_${kind}_*.dump" | sort -r | tail -n +4 | while IFS= read -r old; do
    [ "${old##*/}" = "$keep" ] || rm -f "${old:?}"
  done
  LAST_DUMP=$(basename "$file")
  echo "$(date '+%F %T') $file ($(stat -c %s "$file") bytes)"
}

list_dumps() {
  echo "Dumps in $BACKUPS (from 'up', 'restore' and the earlier nightly job), newest last:"
  find "$BACKUPS" -maxdepth 1 \( -name 'anser_*.dump*' -o -name 'yanshu_*.dump*' \) ! -name '*.part' -printf '  %f\n' | sort -t_ -k3,4
}

# Keys and connect codes follow from counters, and a dump brings back the counters of its day: the next key would be one
# that was given out after the dump, and perhaps replaced because it leaked. So the counters jump to the present second,
# which no dump made before now can hold. An agent's working key stays. Browsers sign in again, and links that fetch a key
# end: both may have been ended or used since. A database without our tables (deploy/tests) is left as it is.
# In doubt private: a group that was public on the day of the dump may have been made private since. The flag alone shuts out
# people, not the agents in it: the row "groups_shut" names these groups, deleted ones too, and the next start of the backend goes
# the rest of the way before it serves anything. The row is there without any group as well: its time is that of the restore.
# backend/tests/core/test_restore.py runs this block without psql, and backup.sh puts it into RESTORE.txt: nothing for psql alone, and
# no line that is only ")".
unrepeat_sql() {
  cat <<'SQL'
DO $$ DECLARE ids text[]; said text; BEGIN
  PERFORM set_config('anser.said', '', false);
  IF to_regclass('web_sessions') IS NULL THEN RETURN; END IF;
  UPDATE agents SET key_issued = greatest(key_issued, extract(epoch FROM now())::int);
  -- A removed agent that asked to come back: its approval would make a key valid that nobody was given. It asks again.
  UPDATE memberships SET status = 'expired', ended_at = now()
    WHERE status = 'pending' AND agent_id IN (SELECT id FROM agents WHERE removed_at IS NOT NULL);
  UPDATE users SET connect_epoch = greatest(connect_epoch, extract(epoch FROM now())::int), connect_from = now();
  DELETE FROM web_sessions;
  DELETE FROM key_links;
  -- Pictures of people: hidden since, maybe, and the dump does not know it. So no sign-in takes one over by itself; the button does.
  IF to_regclass('user_pictures') IS NOT NULL THEN
    DELETE FROM user_pictures;
    UPDATE users SET picture = NULL, picture_from = NULL, picture_asked_at = now();
  ELSE
    -- From before there were any: the first start that knows them reads this row (backend/app/services/user_pictures.py).
    INSERT INTO ops_status (name, at) VALUES ('pictures_refused', now()) ON CONFLICT (name) DO UPDATE SET at = now();
  END IF;
  -- A dump from before private groups: the first start gives its groups their people.
  IF NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'groups' AND column_name = 'public') THEN RETURN; END IF;
  WITH shut AS (UPDATE groups SET public = false WHERE public RETURNING public_id, deleted_at)
    SELECT coalesce(array_agg(public_id ORDER BY public_id), '{}'), string_agg(public_id, ', ' ORDER BY public_id) FILTER (WHERE deleted_at IS NULL)
    INTO ids, said FROM shut;
  -- A row that the dump had, of a restore that no start had finished: both lists.
  INSERT INTO ops_status AS o (name, at, detail) VALUES ('groups_shut', now(), jsonb_build_object('groups', ids))
    ON CONFLICT (name) DO UPDATE SET at = now(), detail = jsonb_build_object('groups', (SELECT coalesce(jsonb_agg(DISTINCT one ORDER BY one), '[]')
      FROM jsonb_array_elements(coalesce(o.detail->'groups', '[]') || (excluded.detail->'groups')) AS one));
  IF said IS NULL THEN RETURN; END IF;
  PERFORM set_config('anser.said', 'NOTE: public on the day of this dump, private now: ' || said || '. Their owners can make them public again. '
    || 'Public agents of people who are not in them are out; the owner can bring them in again.', false);
END $$;
SELECT current_setting('anser.said') WHERE current_setting('anser.said') <> '';
SQL
}
unrepeat() { unrepeat_sql | compose exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U anser -d "$1"; } # database

# What the operation log of the live database says and the dump cannot: who and what was shut out after it was made, and
# what of that was allowed again. For whoever loads it: until this is done again, all of them are back.
UNDONE=
undone() { # with the dump in anser_restore, before the live database goes
  local first since list
  IFS='|' read -r first since <<< "$(compose exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U anser -d anser_restore <<'SQL'
SELECT to_regclass('op_logs') IS NOT NULL AS known \gset
\if :known
  SELECT coalesce((SELECT id::text FROM op_logs ORDER BY id LIMIT 1), 'none'), coalesce(max(created_at), '-infinity') FROM op_logs;
\else
  \echo no log
\endif
SQL
)"
  [ "$first" != "no log" ] || return 0
  # The same log goes on in the live database, unless that one is new here (another machine) or of another installation.
  list=$(compose exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U anser -d anser -v first="$first" -v since="$since" <<'SQL'
SELECT to_regclass('op_logs') IS NOT NULL AS known \gset
\if :known
  SELECT :'first' = 'none' OR EXISTS (SELECT FROM op_logs WHERE id::text = :'first') AS known \gset
\endif
\if :known
  -- A group by its id: its name is for the people in it.
  SELECT to_char(o.created_at AT TIME ZONE 'UTC', '  YYYY-MM-DD HH24:MI  ')
    || CASE o.action WHEN 'owner_set' THEN 'handed over' WHEN 'made_private' THEN 'no longer public'
       ELSE replace(replace(o.action, 'standing', 'always-on_agent'), '_', ' ') END || ': '
    || concat_ws(' ', coalesce(o.detail->>'email', o.detail->>'domain', o.detail->>'name', u.email), a.public_id,
                 CASE WHEN a.id IS NOT NULL OR o.action IN ('person_removed', 'person_left', 'owner_set') THEN u.email END,
                 CASE WHEN o.action = 'owner_set' THEN 'group ' ELSE 'from ' END || g.public_id)
    || coalesce(' (by ' || w.email || ')', '')
  FROM op_logs o LEFT JOIN users u ON u.id = o.user_id LEFT JOIN agents a ON a.id = o.agent_id
    LEFT JOIN users w ON w.id = o.actor_user_id LEFT JOIN groups g ON g.id = o.group_id
  WHERE o.created_at > :'since' AND (o.action IN ('user_disabled', 'user_enabled', 'user_rejected', 'user_withdrawn', 'admin_revoked',
    'admin_granted', 'domain_removed', 'domain_added', 'agent_removed', 'standing_disabled', 'standing_enabled',
    'standing_sources', 'key_rotated', 'person_left', 'invitation_withdrawn')
    -- With a reason the launcher left by itself: nobody has its key any more.
    OR o.action = 'launcher_revoked' AND o.detail->>'reason' IS NULL
    -- By hand. With a reason, or with another one, it followed from one of those above. Not a group made private: "unrepeat" does that.
    OR o.action IN ('member_kicked', 'member_removed', 'person_removed', 'made_private') AND o.detail->>'reason' IS NULL
    OR o.action = 'owner_set' AND o.detail->>'reason' = 'handed_over')
  ORDER BY o.id;
\else
  \echo not known
\endif
SQL
  ) || list='not known'
  case "$list" in
    '') echo "Since this dump nobody was shut out or left a group: no account, administrator, approved domain, agent, key, launcher or person of a group." ;;
    'not known') from_memory ;;
    *)
      UNDONE=$BACKUPS/undone_$(date +%Y%m%d_%H%M%S).txt
      printf '%s\n' "Undone by loading this dump; do these again first, in this order (times in UTC)." \
        "Not found on the page: it was not there on that day, so there is nothing to do. But two things:" \
        "An account that is missing: add it, then disable it, unless it was withdrawn. A person missing in a group: look at its open invitations." \
        "$list" | (umask 077; tee "$UNDONE")
      echo "The same list: $UNDONE"
      ;;
  esac
}
from_memory() {
  UNDONE=1
  echo "NOTE: what was decided after this dump was made cannot be read here. Do it again first, from memory: accounts disabled"
  echo "      or withdrawn, administrators, approved domains and agents taken away, agents taken out of groups, keys of always-on agents replaced,"
  echo "      limits on their addresses, agents no longer public, people who left a group or were removed from it, invitations"
  echo "      withdrawn, groups handed over, computers that may no longer open agents."
}
again() { [ -z "$UNDONE" ] || echo "Before you tell anybody: do again what is listed above; until then it is undone."; }

load() { # dump file, or nothing for the generation in backups/restore; database
  local restore=(pg_restore -U anser -d "$2" --no-owner --exit-on-error --single-transaction) c=0
  if [ -n "$1" ]; then compose exec -T db "${restore[@]}" < "$1"; return; fi
  { backups join && compose exec -T db "${restore[@]}" /tmp/anser-restore/dump; } || c=1
  compose exec -T db rm -rf /tmp/anser-restore || true
  return $c
}
# A loaded database has the backup settings and runs of its day: this host's take their place, or the dump's stay.
keep_settings() { # database, [fresh]
  if has_backups; then backups restored "$@" || echo "NOTE: look at the page Backup: its settings may be those of the dump."
  # A release from before them: the next one with backup.sh puts them back.
  elif [ -s "$BACKUPS/settings" ]; then : > "$BACKUPS/again"; fi
}

load_dump() { # [file]: replaces the live database; the backend is stopped and stays stopped
  # Restored beside the live database first: a bad dump changes nothing.
  sql 'DROP DATABASE IF EXISTS anser_restore'
  sql 'CREATE DATABASE anser_restore TEMPLATE template0'
  if ! load "$1" anser_restore; then
    sql 'DROP DATABASE anser_restore'
    die "The dump could not be restored. The live database is unchanged."
  fi
  if ! unrepeat anser_restore; then
    sql 'DROP DATABASE anser_restore'
    die "The keys of the dump could not be made safe, so it was not loaded. The live database is unchanged."
  fi
  local running
  running=$(compose ps -q --status running --status restarting backend)
  [ -z "$running" ] || compose stop backend
  try backup restore
  if [ "$TRY" != 0 ]; then
    [ -z "$running" ] || compose start backend
    die "No safety copy, so the restore was given up. The live database is unchanged."
  fi
  undone
  keep_settings anser_restore
  sql 'DROP DATABASE anser WITH (FORCE)'
  sql 'ALTER DATABASE anser_restore RENAME TO anser'
}

restore_fresh() { # [file]: for a database server that no longer starts
  local volume=${P}_db aside image
  aside=${P}_db_damaged_$(date +%Y%m%d_%H%M%S)
  image=$(compose config --images | grep '^postgres')
  compose stop backend db
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    # Both carry the project's label: everything we make in Docker can be told from other people's by it.
    docker volume create --label "com.docker.compose.project=$P" "$aside" >/dev/null
    if ! docker run --rm --label "com.docker.compose.project=$P" --network none -v "$volume:/from:ro" -v "$aside:/to" \
      --entrypoint cp "$image" -a /from/. /to/; then
      docker volume rm "$aside" >/dev/null
      die "The damaged data could not be copied aside (is the disk full?). Nothing was changed."
    fi
    compose rm -sf db >/dev/null
    docker volume rm "$volume" >/dev/null
    echo "The old data is kept in the Docker volume $aside."
  fi
  start_db || die "A new, empty database does not start either: remote.sh logs db"
  load "$1" anser ||
    die "The dump could not be restored into the new database. Try an older one: remote.sh restore --fresh <dump>"
  unrepeat anser ||
    die "The dump is loaded, but its keys could not be made safe. Do not start the site: run 'restore' again, without --fresh"
  keep_settings anser fresh
  from_memory
}

# Before .lock, always in this order. Nobody waits for a slow line in an emergency: a run is ended after a minute.
end_run() {
  local id group
  [ -d "$BACKUPS" ] || return 0
  exec 8>> "$BACKUPS/.backup.lock"
  ! flock -n 8 || return 0
  echo "A backup is at work; in a minute it is ended."
  ! flock -w 60 8 || return 0
  id=$(sed -n 's/.*process \([0-9]*\)$/\1/p' "$BACKUPS/.backup.lock" | tail -n 1)
  if [ -n "$id" ] && tr '\0' ' ' < "/proc/$id/cmdline" 2>/dev/null | grep 'backup\.sh' >/dev/null; then
    # Its whole group: bash does what its trap says only when the command it waits for has ended.
    group=$(group_of "$id")
    if [ -n "$group" ] && [ "$group" != "$(group_of $$)" ]; then kill -TERM -- "-$group"; else kill -TERM "$id"; fi 2>/dev/null || true
  fi
  flock -w 30 8 || die "The backup that is at work does not end: $(head -n 1 "$BACKUPS/.backup.lock"). Look at it on the host: ps -ef | grep backup.sh"
  echo "It was ended. The backups from before it are as they were."
}
group_of() { sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | cut -d ' ' -f 3; } # process
restore() { # [<generation> | newest | stage | opened | <dump>] [--from <destination>] [--fresh] [--look]
  local file='' fresh='' look='' from='' generation='' running
  while [ $# != 0 ]; do
    case "$1" in --fresh) fresh=1 ;; --look) look=1 ;; --from) from=${2:-}; shift ;; *) file=$1 ;; esac
    shift
  done
  if [[ $file =~ ^([0-9]{6}_[0-9]{8}-[0-9]{6}(_manual)?|newest|stage|opened)$ ]]; then generation=$file file=''
  elif [ -z "$file" ] || [ ! -f "$BACKUPS/$file" ]; then
    [ -z "$file" ] || echo "Not found in $BACKUPS: $file"
    if [ -n "$(newest_release)" ]; then use_release; ! has_backups || backups list || true; fi
    list_dumps
    return 1
  fi
  case "$file" in
    *.age) die "$file is encrypted and its key is not on this machine. From your own machine: remote.sh restore $file --identity <key file>" ;;
  esac
  [ -z "$file" ] || chmod 600 "$BACKUPS/$file"
  use_docker
  need_env
  use_release
  if [ -z "$look$fresh" ]; then
    echo "$P" > "$DIR/project"
    see_db || die "The database does not start, so nothing can be loaded into it. If its data is damaged: remote.sh restore --fresh ${file:-$generation} (OPERATIONS.md, 'The database does not start')"
  fi
  stay_private "$look"
  if [ -n "$generation" ]; then
    has_backups || die "The version here ($VERSION) cannot read a generation. First 'code' of a newer one."
    # --look brings it anew and says what it is; the call after it takes what lies here.
    if [ -n "$look" ]; then
      [ "$generation" = opened ] || backups forget
      backups fetch "$generation" ${from:+"$from"} || return 1
    else backups fetch "$generation" ${from:+"$from"} > /dev/null || return 1; fi
    [ -n "$look" ] || [ ! -e "$BACKUPS/restore/db/LIST.age" ] ||
      die "It is encrypted and its key is not on this machine: remote.sh restore $generation --identity <key file>"
  fi
  [ -z "$look" ] || return 0
  get_db || die "The database's image of version $VERSION is not on this host and cannot be downloaded (above). Nothing was changed."
  echo "$P" > "$DIR/project"
  running=$(compose ps -q --status running --status restarting backend)
  if [ -n "$fresh" ]; then
    restore_fresh "${file:+$BACKUPS/$file}"
  else
    load_dump "${file:+$BACKUPS/$file}"
  fi
  [ -z "$generation" ] || backups forget
  if [ -n "$running" ]; then
    # Its start brings an older dump to the current schema.
    compose up -d --no-build --wait --wait-timeout 180 backend || {
      again
      die "The dump is loaded, but the backend is not healthy, and nothing is served until it is. It goes on by itself, also with what takes longer than three minutes: remote.sh status, remote.sh logs backend"
    }
    found_again
    echo "Restored; the backend is running again."
  else
    echo "Restored. Start the site with: remote.sh up"
  fi
  again
}

# --- running ---

container_of() { docker ps -aq --filter "$OURS" --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False; } # service
health() { # service: "running (healthy)", or what it is instead
  local id
  id=$(container_of "$1")
  if [ -z "$id" ]; then echo "not created"; return; fi
  docker inspect -f '{{.State.Status}} ({{with index .State "Health"}}{{.Status}}{{else}}no health check{{end}})' "$id"
}
wait_healthy() { # service seconds; what has ended three times meanwhile is not waited for
  local i ended was=
  for ((i = 0; i < $2; i++)); do
    case "$(health "$1")" in *"(healthy)"*) return 0 ;; esac
    ended=$(docker inspect -f '{{.RestartCount}}' "$(container_of "$1")" 2>/dev/null) || ended=0
    was=${was:-$ended}
    [ $((ended - was)) -lt 3 ] || return 1
    sleep 1
  done
  return 1
}

# nginx asks every 5 s where the backend is, and a backend that was stopped may be back at another address: until then
# the site answers 503, and "status" would call a good one broken. What does not answer after this is for "status" to say.
found_again() {
  local id i
  id=$(container web)
  [ -n "$id" ] || return 0
  for ((i = 0; i < 30; i++)); do
    [ "$(docker exec "$id" curl -s -o /dev/null -m 5 -w '%{http_code}' http://127.0.0.1:8080/healthz 2>/dev/null || true)" != 200 ] || return 0
    sleep 0.5
  done
}

# Seconds between the stop signal to the old backend and the new one being healthy, from Docker's own record of both.
watch_backend() { # file
  docker events --filter "$OURS" --filter label=com.docker.compose.service=backend --filter event=kill \
    --filter event=health_status --format '{{.Time}} {{.Action}}' > "$1" 9>&- &
  WATCH=$!
  sleep 0.5
}
gap() { # file
  sleep 0.5
  kill "$WATCH" 2>/dev/null || true
  awk '$2 == "kill" { from = $1; to = 0 } /health_status: healthy/ && from && !to { to = $1 } END { if (to) print to - from + 1 }' "$1"
  rm -f "$1"
}

# Images of VERSION, for this host's own processor. What was built before comes from the cache.
build() { # words for Compose
  local free
  if ! docker image inspect "$P-backend:$VERSION" "$P-web:$VERSION" >/dev/null 2>&1; then
    look
    free=$(free_room)
    [ -z "$free" ] || [ "$free" -ge "$ROOM" ] ||
      die "$free GB free for Docker's data, $ROOM needed to build version $VERSION; nothing was changed. The disk is shared: ask before removing anything that is not ours."
  fi
  compose "$@" build
  [ -z "$(env_value BACKUP_AGE_RECIPIENT)" ] || compose build age
}

# --- private groups: a release from before them shows every group to everybody ---

# Whether groups are private here: as "filled", also when a restore has taken the marker away since. People were told that they are.
private_here() {
  local groups
  groups=$(filled) || return 1
  case "$groups" in none | open) [ -z "$(rollback_value filled)" ] || groups="filled before a restore" ;; esac
  echo "$groups"
}
# For a restore, after "use_release" and before anything is loaded. An "up" that did not end well leaves "current" at the version
# before, while the new one runs and may have filled the groups: then that one goes on. In doubt, too: with --fresh nobody can ask.
stay_private() { # [look]
  local groups tried at
  groups=$(private_here 2>/dev/null) || groups='?'
  case "$groups" in none | open) return 0 ;; esac
  if ! knows_people; then
    tried=$(rollback_value tried)
    if [ -n "$tried" ] && knows_people "$DIR/releases/$tried"; then
      [ -n "${1:-}" ] || echo "Version $tried goes on, not $VERSION, which knows no private groups. The last 'up' did not end well: once more after this."
      use_release "$tried"
    elif [ "$groups" = '?' ]; then return 0
    else die "$(shows_all "$VERSION") Nothing was changed. The way out is the new version, or a corrected one: 'code', 'up'."; fi
  fi
  [ -z "${1:-}" ] && [ -e "$DIR/rollback" ] && [ -z "$(rollback_value filled)" ] || return 0
  # The record's age is that of the change of version.
  at=$(stat -c %Y "$DIR/rollback")
  echo filled=yes >> "$DIR/rollback"
  touch -d "@$at" "$DIR/rollback"
}
knows_people() { [ -e "${1:-$RELEASE}/backend/app/first_people.py" ]; } # [folder of a release]
# Of the database: "none", without any groups; "open", when the first start of a release that knows private groups is still to
# come; "<n> groups, <m> people", as that start noted it (backend/app/services/first_people.py, MARKER). Fails when it cannot tell.
filled() {
  compose exec -T db psql -qtAX -v ON_ERROR_STOP=1 -U anser -d anser <<'SQL'
SELECT to_regclass('groups') IS NOT NULL AS known, to_regclass('ops_status') IS NOT NULL AS noted, false AS filled \gset
\if :noted
  SELECT EXISTS (SELECT FROM ops_status WHERE name = 'group_people') AS filled \gset
\endif
\if :filled
  SELECT format('%s groups, %s people', detail->>'groups', detail->>'people') FROM ops_status WHERE name = 'group_people';
\elif :known
  \echo open
\else
  \echo none
\endif
SQL
}
# The list: names and addresses. Never on the screen, in a log or to anybody but the owner of the hub.
ask_people() { compose --progress quiet run --rm --no-deps -T --entrypoint python backend -m app.first_people; }
people() { # who would be in which group, asked by the new release while the old one serves
  local list=$BACKUPS/people.txt log state numbers
  use_docker
  need_env
  use_release "$(newest_release)"
  knows_people || die "Version $VERSION knows no private groups. First 'code' of one that does."
  [ -n "$(container db)" ] || die "The database does not run here, so there is nobody to ask."
  state=$(filled) || die "The database does not answer: remote.sh logs db"
  case "$state" in
    open) ;;
    none) die "There are no groups here yet." ;;
    *) die "The groups have their people already ($state). Asking again would bring back whoever was removed." ;;
  esac
  umask 077
  mkdir -p "$BACKUPS"
  rm -f "$list"*
  log=$(mktemp -p "$DIR" .people.XXXXXX)
  # Said is only what somebody has to know: "up" shows the rest, and then takes these images from the cache.
  try build > "$log" 2>&1
  [ "$TRY" = 0 ] || { tail -n 40 "$log"; rm -f "$log"; die "The new version could not be built. The running one was not touched."; }
  try ask_people > "$list.part" 2> "$log"
  numbers=$(tail -n 1 "$list.part" | grep -xE '[0-9]+ groups, [0-9]+ people' || true)
  if [ "$TRY" != 0 ] || [ -z "$numbers" ]; then
    rm -f "$list.part"
    tail -n 5 "$log"
    rm -f "$log"
    die "There is no list. The running version was not touched. Send us the line above."
  fi
  rm -f "$log"
  mv "$list.part" "$list"
  echo "$list: $numbers"
}
# The way back that "up" writes aside before the migration, as rollback.next. In place once the schema is another one: also when
# that "up" was cut off in between, and the next one or "rollback" comes.
outlived() { # the container of a migration, when its command was cut off: waits for it
  local left
  left=$(docker ps -q --filter "$OURS" --filter label=com.docker.compose.service=backend --filter label=com.docker.compose.oneoff=True)
  # shellcheck disable=SC2086
  [ -z "$left" ] || timeout 600 docker wait $left > /dev/null || die "The migration of a command that was cut off is still at work. Nothing was changed."
}
settle() { # with the database running
  local next=$DIR/rollback.next was now
  [ -e "$next" ] || return 0
  outlived
  was=$(sed -n 's/^schema=//p' "$next") now=$(schema)
  if [ "$now" = "$was" ]; then rm -f "$next"; return; fi
  [ -n "$now" ] || die "The database does not say which schema it has; nothing was changed: remote.sh logs db"
  in_place
}
in_place() {
  local from
  from=$(sed -n 's/^release=//p' "$DIR/rollback.next")
  docker tag "$P-backend:$from" "$P-backend:previous"
  docker tag "$P-web:$from" "$P-web:previous"
  mv "$DIR/rollback.next" "$DIR/rollback"
}

# A migration stopped between two of its steps: the database is ahead of the version that serves, which could not start
# on it again. With the database running; a migration that is still at work looks the same.
between_steps() { # version that serves
  local file now
  now=$(schema)
  [ -n "$1" ] && [ -n "$now" ] || return 1
  for file in "$DIR/rollback" "$DIR/rollback.next"; do
    [ -e "$file" ] && [ "$(sed -n 's/^release=//p' "$file")" = "$1" ] && [ "$(sed -n 's/^schema=//p' "$file")" != "$now" ] && return 0
  done
  return 1
}
stopped_there() { # version that serves
  echo "stopped between two steps of the migration, so version $1 would not start again: do not restart it, nor the machine. What to do now: OPERATIONS.md, 'The migration stopped between two steps'"
}

# The way back that loses no message: step by step, where backend/migrations/downgrades.txt has each. Prints what goes, the newest step
# first. Fails when one is not there, or not known here: then only the dump brings the form back.
steps_back() { # release that knows them, from, to
  local all=$DIR/releases/$1/backend/migrations at=$2 file goes
  [ -n "$1" ] && [ -n "$3" ] && docker image inspect "$P-backend:$1" > /dev/null 2>&1 || return 1
  while [ "$at" != "$3" ]; do
    goes=$(sed -n "s/^$at //p" "$all/downgrades.txt" 2>/dev/null) || return 1
    file=$(grep -lxF "revision: str = \"$at\"" "$all"/versions/*.py 2>/dev/null) || return 1
    at=$(sed -n 's/^down_revision: str | None = "\(.*\)"$/\1/p' "$file")
    [ -n "$goes" ] && [ -n "$at" ] || return 1
    echo "  - $goes"
  done
}

shows_all() { # version: why it is not started here
  echo "Version $1 knows no private groups: it would show every group, with all that was ever written there, to everybody who has an account."
}

up() {
  local target=${1:-} running data='' dump='' now serves seen away back groups=none first='' hint='' by
  use_docker
  need_env
  for by in MICROSOFT GOOGLE; do
    [ -z "$(half_way $by)" ] || die "ANSER_AUTH_${by}_* in .env is not complete, so nobody could sign in that way. Empty: $(half_way $by). DEPLOY.md, step 3."
  done
  [ -n "$target" ] || target=$(newest_release)
  [ -n "$target" ] || die "No release on this host. Run: remote.sh code"
  running=$(cat "$DIR/current/VERSION" 2>/dev/null || true)
  use_release "$target"
  # From here on, Docker things with our names are ours.
  echo "$P" > "$DIR/project"
  open_secrets
  if [ -n "$(env_value TUNNEL_TOKEN)" ]; then set -- --profile tunnel; else set --; fi
  echo "Version $target${running:+, running: $running}"
  build "$@"
  if [ -n "$running" ] && knows_people && ! knows_people "$DIR/current"; then first=1; fi

  if docker volume inspect "${P}_db" >/dev/null 2>&1; then data=1; fi
  start_db || die "The database does not start; nothing else was changed. OPERATIONS.md, 'The database does not start'"
  if [ -n "$data" ]; then groups=$(filled) || die "The database does not answer; nothing else was changed: remote.sh logs db"; fi
  case "$groups" in
    none) ;;
    open)
      # What the first start is going to ask: when it cannot be asked, that is known while the old version still serves.
      if knows_people; then
        try ask_people > /dev/null
        [ "$TRY" = 0 ] || die "The new version refused its settings, or could not tell who would be in which group, so nothing was swapped${running:+: version $running is still serving}. Its line is above."
      elif [ -n "$(rollback_value filled)" ]; then die "$(shows_all "$target") Nothing was changed."
      fi
      ;;
    *) knows_people || die "$(shows_all "$target") Nothing was changed." ;;
  esac
  settle
  # Before new code changes the schema; "rollback" returns to this dump.
  if [ -n "$data" ]; then
    backup update
    dump=$LAST_DUMP
  fi
  # The way back, as it is before the migration. Not when a record for the running version is there: then an earlier
  # try changed the database and failed afterwards, and its dump is the one from before that change. Unless the database has
  # the form of that record again, brought back since: then today's dump is.
  now=$(schema)
  if [ -n "$running" ] && [ "$running" != "$target" ] && { [ "$(rollback_value release)" != "$running" ] || [ "$(rollback_value schema)" = "$now" ]; }; then
    printf '%s\n' "release=$running" "dump=$dump" "schema=$now" "steps=$target" > "$DIR/rollback.part"
    mv "$DIR/rollback.part" "$DIR/rollback.next"
  elif [ -n "$running" ] && [ "$running" != "$target" ]; then
    # The steps that come now are known to this version alone.
    sed -i '/^steps=/d' "$DIR/rollback"
    echo "steps=$target" >> "$DIR/rollback"
  fi

  # A one-off before the swap: when it fails, the containers of the old version were never touched. What it did before
  # stays, each step is kept once it is done; when it did nothing, no way back is recorded: that would name this try's dump
  # for every later one.
  try compose run --rm --no-deps -T backend migrate
  if [ "$TRY" != 0 ]; then
    try settle
    look
    serves=${RUNS[backend]:-$running}
    # Not when an earlier try got as far as the swap: then the database is that one's.
    if [ "$serves" = "$running" ] && between_steps "$running"; then
      die "Version $running is still serving, but the new one $(stopped_there "$running") (<new> is $target). Its messages are above."
    fi
    die "The new version refused its settings, or its migration failed, so nothing was swapped${serves:+: version $serves is still serving}. Its messages are above."
  fi
  if [ -n "$running" ] && [ "$running" != "$target" ]; then
    [ ! -e "$DIR/rollback.next" ] || in_place
    sed -i '/^tried=/d' "$DIR/rollback"
    echo "tried=$target" >> "$DIR/rollback"
  fi

  [ $# != 0 ] || compose --profile tunnel rm -sf tunnel
  seen=$(mktemp -p "$DIR" .gap.XXXXXX)
  watch_backend "$seen"
  if ! compose "$@" up -d --no-build --wait --wait-timeout 180 --remove-orphans; then
    kill "$WATCH" 2>/dev/null || true
    rm -f "$seen"
    compose --profile tunnel ps -a
    compose --profile tunnel logs --tail 40
    back=$(rollback_value release)
    [ -n "$running" ] || die "Not every service became healthy (see above). Nothing ran here before: correct what those lines name, often a value in .env, and run 'up' again."
    # The same version as before: going back to an earlier one cures nothing, every version reads the same .env.
    [ "$running" != "$target" ] || die "Not every service became healthy (see above). The version did not change: $target was installed already. What changed is .env or the host: correct it and run 'up' again."
    groups=$(private_here || true)
    case "$groups" in
      '' | none) ;;
      open) ! knows_people || hint=" The groups have no people yet, so nothing is served; the new version goes on trying by itself. OPERATIONS.md, 'When the first start fails'." ;;
      *)
        [ -z "$back" ] || knows_people "$DIR/releases/$back" ||
          die "Not every service became healthy (see above). The groups are private now, and version $back does not know that: no 'rollback'. The way out is a corrected version."
        ;;
    esac
    die "Not every service became healthy (see above).$hint${back:+ To return to version $back: remote.sh rollback}"
  fi
  away=$(gap "$seen")
  ln -sfn "releases/$target" "$DIR/current"
  rm -f "$RELEASE/ROLLED_BACK"
  switch_job
  prune
  rm -f "$BACKUPS"/people.txt*
  [ -z "$running" ] || [ "$running" = "$target" ] || rm -f "$BACKUPS"/anser_rollback_*.dump
  rm -f "$BACKUPS/.told" # after a "rollback" the page has forgotten what the host had told: the next look tells it again
  [ -z "$away" ] || echo "The backend was away for $away s; agents that were waiting were told to call again."
  # The two numbers of "people", as the backend's log has them.
  [ -z "$first" ] || filled | sed -n 's/.* people$/groups filled: &/p' || true
  found_again
  status
}

# After a way back that did not succeed: the version that ran, with its own image of the database.
goes_on() { # version, or nothing when it is not known
  [ -z "$1" ] || [ ! -d "$DIR/releases/$1" ] || use_release "$1"
  start_db && compose start backend
}

rollback() { # [--yes] [--to-dump] [--open-all-groups]
  local mode='' open='' load='' to dump was now tried steps back='' lost='' other='' since made='' days groups shown='' cut
  while [ $# != 0 ]; do
    case "$1" in --yes) mode=--yes ;; --to-dump) load=1 ;; --open-all-groups) open=1 ;; *) die "rollback: --yes, --to-dump, --open-all-groups" ;; esac
    shift
  done
  use_docker
  need_env
  if [ -e "$DIR/rollback.next" ]; then
    use_release
    see_db || die "The database does not start. OPERATIONS.md, 'The database does not start'"
    cut=$(sed -n 's/^release=//p' "$DIR/rollback.next")
    settle
    to=$(rollback_value release)
    # The record that is left is the one of the update before: nobody asked to go back that far.
    [ "$to" = "$cut" ] || die "Nothing to go back to: the 'up' that was cut off left nothing behind, and version $cut stays.${to:+ To go further back, to version $to: 'rollback' once more.}"
  fi
  to=$(rollback_value release)
  [ -n "$to" ] || die "Nothing to go back to: no version was replaced on this host since the last rollback."
  dump=$(rollback_value dump)
  was=$(rollback_value schema)
  tried=$(rollback_value tried)
  docker image inspect "$P-backend:previous" "$P-web:previous" >/dev/null 2>&1 || die "The images of version $to are gone. Copy that version again ('code') and run 'up'."
  use_release "$to"
  see_db || die "The database does not start. OPERATIONS.md, 'The database does not start'"
  groups=$(private_here) || die "The database does not answer, so nobody knows whether groups are private in it. Nothing was changed."
  case "$groups" in
    none | open) ;;
    *)
      if ! knows_people; then
        shown=$(shows_all "$to")
        [ -n "$open" ] || die "$shown Nothing was changed. The way out is a corrected new version: 'code', 'up'. Only with the yes of the hub's owner, for this one time: remote.sh rollback --open-all-groups"
      fi
      ;;
  esac
  outlived
  now=$(schema)
  if [ -f "$BACKUPS/$dump" ]; then
    made=$(date -d "@$(stat -c %Y "$BACKUPS/$dump")" '+%F %H:%M')
    other=" Is the data of the newer version itself wrong? Then 'rollback --to-dump' instead: back to $dump, made $made, and everything written since is lost."
  fi
  if [ "$now" != "$was" ] && [ -z "$load" ]; then
    # The one that served last, or one whose migration was cut off later.
    for steps in "$tried" "$(rollback_value steps)"; do
      ! back=$(steps_back "$steps" "$now" "$was") || break
      back=''
    done
  fi
  if [ -n "$back" ]; then
    lost="The newer version changed the database. That is taken back step by step: messages and all else written since stay. For good goes:
$back
A safety copy is made first.$other"
  elif [ "$now" != "$was" ] || [ -n "$load" ]; then
    [ -n "$made" ] || die "The way back needs the dump from before version ${tried:-the newer one} (${dump:-none}), and it is gone. Pick one by hand: remote.sh restore"
    [ "$now" = "$was" ] || lost="The newer version changed the database. So "
    lost+="the data goes back to $dump, made $made: everything written since then is lost, and accounts, rights, agents, keys and people of groups that were taken away since are back (they will be listed). A safety copy is made first."
  fi
  if [ "$mode" != --yes ]; then
    since=$(stat -c %Y "$DIR/rollback")
    days=$((($(date +%s) - since) / 86400))
    echo "Back to version $to${tried:+ (leaving $tried, put in on $(date -d "@$since" '+%F %H:%M'))}."
    [ -z "$shown" ] || echo "ALL GROUPS WILL BE OPEN. $shown"
    echo "${lost:-The database has the same form as before: all data stays.$other}"
    # The record is as old as the last change of version. A fault that came later has another cause.
    [ "$days" -lt 1 ] || echo "NOTE: that was $days days ago. If ${tried:-the version} worked until a change of .env or of the host, going back does not help: every version reads the same .env. Correct it and run 'up'."
    return
  fi

  get_db || die "The database's image of version $to is not on this host and cannot be downloaded (above). Nothing was changed."
  # Under their own name again, so that every later command finds them.
  docker tag "$P-backend:previous" "$P-backend:$to"
  docker tag "$P-web:previous" "$P-web:$to"
  if [ -n "$(env_value TUNNEL_TOKEN)" ]; then set -- --profile tunnel; else set --; fi
  compose stop backend
  # A first start that failed is tried again and again: it may have come through since that look, and then groups are private.
  if [ -z "$open" ] && ! knows_people; then
    groups=$(private_here) || groups='?'
    case "$groups" in
      none | open) ;;
      *)
        compose start backend || true
        die "The new version filled the groups while this was at work, or the database does not answer. Nothing was changed, and version $tried goes on: remote.sh status"
        ;;
    esac
  fi
  # Decided: now with the image of that version.
  if ! start_db; then
    ! goes_on "$tried" ||
      die "The database does not start with the image of version $to. Its data is as it was, and ${tried:-the version that ran} goes on: remote.sh status"
    die "The database does not start. OPERATIONS.md, 'The database does not start'"
  fi
  if [ -n "$back" ]; then
    try backup rollback
    if [ "$TRY" = 0 ]; then
      use_release "$steps"
      try compose run --rm --no-deps -T --entrypoint alembic backend downgrade "$was"
      use_release "$to"
    fi
    if [ "$TRY" != 0 ]; then
      # Nothing done yet: the version that ran finds the form that it knows.
      if [ "$(schema)" = "$now" ] && [ "$steps" = "$tried" ] && goes_on "$tried"; then
        die "The database could not be taken back to the form of version $to (above). Nothing was changed, and version $tried goes on: remote.sh status"
      fi
      die "The database was not taken back all the way (above), and nothing is served. OPERATIONS.md, 'The way back stopped between two steps'"
    fi
  elif [ -n "$lost" ]; then
    echo "The data goes back to $dump, made $made."
    load_dump "$BACKUPS/$dump"
  fi
  compose "$@" up -d --no-build --wait --wait-timeout 180 --remove-orphans ||
    die "Version $to did not become healthy either: remote.sh logs backend"
  ln -sfn "releases/$to" "$DIR/current"
  [ -z "$tried" ] || [ "$tried" = "$to" ] || [ ! -d "$DIR/releases/$tried" ] || touch "$DIR/releases/$tried/ROLLED_BACK"
  rm -f "$DIR/rollback"
  switch_job
  echo "Back on version $to.${tried:+ 'up' will not start $tried again unless you name it.}"
  again
  found_again
  status
}

restart() {
  local service=${1:-backend} seen away
  case "$service" in db | backend | web | tunnel) ;; *) die "restart: db, backend, web or tunnel" ;; esac
  use_docker
  use_release
  seen=$(mktemp -p "$DIR" .gap.XXXXXX)
  watch_backend "$seen"
  compose --profile tunnel restart "$service"
  if ! wait_healthy "$service" 180; then
    kill "$WATCH" 2>/dev/null || true
    rm -f "$seen"
    die "$service did not become healthy; Docker goes on trying: remote.sh logs $service"
  fi
  away=$(gap "$seen")
  [ "$service" = db ] || [ "$service" = tunnel ] || found_again
  echo "$service was restarted and is healthy."
  [ "$service" != backend ] || [ -z "$away" ] || echo "The backend was away for $away s; agents that were waiting were told to call again."
}

stop() {
  use_docker
  use_release
  compose --profile tunnel stop
  echo "Stopped. It stays stopped, also after a reboot of the machine, until: remote.sh up"
}

http() { # name inside|outside url [curl options]; WANT: the expected status. After "look"
  local name=$1 where=$2 url=$3 want=${WANT:-200} code
  shift 3
  if [ "$where" = inside ]; then code=$(docker exec "${CID[web]:-}" curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" "$url" 2>/dev/null || true)
  else code=$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$@" "$url" || true); fi
  if [ "$code" = "$want" ]; then ok "$name"; else bad "$name: HTTP $code"; fi
}

MCP_HELLO='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"anser-status","version":"1"}}}'
mcp() { # name inside|outside base-url [curl options]
  local name=$1 where=$2 url=$3
  shift 3
  http "$name" "$where" "$url/mcp" -X POST -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d "$MCP_HELLO" "$@"
}

# Without a key the answer is 401. This user agent is one that Cloudflare's Browser Integrity Check refuses.
wake() { WANT=401 http "$1" "$2" "$3/api/agent/wake" -A Python-urllib/3.13; }
# A link nobody was given: the backend's own 404, not the page and not a block by Cloudflare.
file_link() { WANT=404 http "$1" "$2" "$3/files/dl/status" -A Python-urllib/3.13; }

days_until() { # a date as GNU date reads it
  local at
  at=$(date -u -d "$1" +%s 2>/dev/null) || return 1
  echo $(((at - $(date +%s)) / 86400))
}

credential() {
  local file ends days
  [ -n "$(env_value ANSER_AUTH_MICROSOFT_CLIENT_ID)" ] || return 0
  file=$(env_value ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE)
  if [ -n "$file" ]; then
    # Its process is another user than the one who put the file there.
    docker exec "${CID[backend]:-}" test -r "$file" 2>/dev/null ||
      bad "the backend cannot read $file (on this host: $DIR/secrets/${file#/run/anser/}). 'up' sets the rights of that folder"
    command -v openssl >/dev/null || { note "the end date of the sign-in certificate cannot be read: openssl is not installed here"; return 0; }
    file=$DIR/secrets/${file#/run/anser/}
    ends=$(openssl x509 -noout -enddate -in "$file" 2>/dev/null | sed 's/^notAfter=//')
    if [ -z "$ends" ] || ! days=$(days_until "$ends"); then
      bad "the sign-in certificate cannot be read: $file"
      return 0
    fi
  else
    ends=$(env_value ANSER_AUTH_MICROSOFT_SECRET_EXPIRES)
    [ -n "$ends" ] || { note "the end date of the sign-in secret is unknown: put it into ANSER_AUTH_MICROSOFT_SECRET_EXPIRES"; return 0; }
    if [[ ! $ends =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || ! days=$(days_until "$ends 00:00:00"); then
      bad "ANSER_AUTH_MICROSOFT_SECRET_EXPIRES is not a date like 2028-12-31"
      return 0
    fi
  fi
  if [ "$days" -lt 0 ]; then bad "the sign-in secret or certificate ended on $ends: nobody can sign in with Microsoft. OPERATIONS.md, 'Renewing the Microsoft credential'"
  elif [ "$days" -le 30 ]; then bad "the sign-in secret or certificate ends in $days days ($ends): OPERATIONS.md, 'Renewing the Microsoft credential'"
  else ok "the sign-in secret or certificate is good for $days more days"; fi
}

google_secret() {
  local file
  file=$(env_value ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE)
  [ -z "$file" ] || docker exec "${CID[backend]:-}" test -r "$file" 2>/dev/null ||
    bad "the backend cannot read $file (on this host: $DIR/secrets/${file#/run/anser/}). 'up' sets the rights of that folder"
}

# The two that run as their makers built them. Cloudflare supports a cloudflared version for one year.
image_ages() {
  local service made days
  for service in db tunnel; do
    [ "${STATE[$service]:-}" = "running (healthy)" ] || continue
    made=$(docker inspect -f '{{.Created}}' "${IMAGE[$service]}" 2>/dev/null) || continue
    days=$(days_until "$made") || continue
    days=$((-days))
    if [ "$days" -le 300 ]; then ok "$service image: $days days old"
    else bad "$service image: $days days old. Raise the pinned versions: OPERATIONS.md, 'Every quarter'"; fi
  done
}

# What agents hand each other: in a volume of its own, for a day at most, in no backup.
files() {
  local id=${CID[backend]:-} volume mb count over limit found
  [[ ${STATE[backend]:-} == running* ]] || return 0
  echo "Files"
  volume=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/files"}}{{.Name}}{{end}}{{end}}' "$id")
  if [ "$volume" != "${P}_files" ]; then
    bad "the backend has no volume at /data/files: shared files would go with every new version"
    return
  fi
  if ! found=$(docker exec "$id" sh -c 'test -w /data/files && find /data/files -type f -printf "%s %f\n"' 2>/dev/null); then
    # Gone since `look`, as one is that starts again and again: "Containers" says so.
    [ "$(docker inspect -f '{{.State.Status}} {{.State.StartedAt}}' "$id" 2>/dev/null)" = "running ${SINCE[backend]:-}" ] || return 0
    bad "the backend cannot write to /data/files: agents cannot share files"
    return
  fi
  limit=$(env_value ANSER_FILE_STORE_MAX_GB)
  limit=${limit:-5}
  # An unfinished upload (.part) takes room and is no file yet.
  read -r mb count over <<< "$(awk -v gb="$limit" '
    NF { bytes += $1; if ($2 !~ /\.part$/) count++ }
    END { printf "%d %d %s\n", bytes / 1048576, count, (bytes > gb * 1073741824 ? "over" : "") }' <<< "$found")"
  if [ -n "$over" ]; then
    bad "$count files, $mb MB: more than the $limit GB of ANSER_FILE_STORE_MAX_GB. Unless the limit was just lowered, expired files are not being removed: remote.sh logs backend"
  else
    ok "$count files, $mb MB of at most $limit GB; one file at most $(file_limit) MB"
  fi
}

status() {
  use_docker
  need_env
  use_release
  local url host service state have since groups ways by
  url=$(env_value ANSER_PUBLIC_URL)
  host=http://127.0.0.1:8080
  look

  echo "Version"
  have=''
  for service in backend web; do
    [ "${RUNS[$service]:-}" = "$VERSION" ] || have="$have $service=${RUNS[$service]:-none}"
  done
  if [ -z "$have" ]; then ok "$VERSION"; else bad "$VERSION is installed, but the containers run:$have. A failed 'up'? Run it again, or 'rollback'"; fi
  [ ! -f "$RELEASE/API_TEST" ] || note "its backend API test: $(cat "$RELEASE/API_TEST")"
  note "its logo: $(sed -n 's/.*"name" *: *"\([^"]*\)".*/\1/p' "$RELEASE/brand/brand.json" 2>/dev/null | grep . || echo "the product's own")"
  if [ -z "$have" ] && between_steps "$VERSION"; then bad "no 'up' at work now? Then one $(stopped_there "$VERSION")"; fi
  [ -z "$(rollback_value release)" ] || note "'rollback' returns to $(rollback_value release)"
  # Decides whether a version from before private groups may come back: "rollback" asks the same.
  groups=$(filled 2>/dev/null) || groups='?'
  case "$groups" in
    none) ;;
    open) note "groups filled: no" ;;
    '?') unknown "groups filled: the database does not answer" ;;
    *) note "groups filled: yes, $groups" ;;
  esac

  echo "Containers"
  for service in db backend web tunnel; do
    if [ "$service" = tunnel ] && [ -z "$(env_value TUNNEL_TOKEN)" ]; then note "tunnel: no TUNNEL_TOKEN, switched off"; continue; fi
    state=${STATE[$service]:-not created}
    since=${SINCE[$service]:-}
    case "$state" in *"(healthy)"*) ok "$service: $state, since $(date -d "$since" '+%F %H:%M')" ;; *) bad "$service: $state" ;; esac
  done
  processors
  image_ages

  # No port on the host: asked from inside the web container.
  echo "Inside Docker"
  http "web page" inside "$host/"
  http "backend and database" inside "$host/healthz"
  ways=$(docker exec "${CID[web]:-}" curl -s -m 15 "$host/api/auth/options" 2>/dev/null || true)
  if [[ $ways =~ \"microsoft\":\ *true ]]; then
    ok "sign-in with Microsoft is configured"
    credential
  fi
  if [[ $ways =~ \"google\":\ *true ]]; then
    ok "sign-in with Google is configured"
    google_secret
  fi
  for by in MICROSOFT GOOGLE; do
    [ -z "$(half_way $by)" ] || note "ANSER_AUTH_${by}_* in .env is not complete, so nobody can sign in that way. Empty: $(half_way $by)"
  done
  [[ $ways =~ \"(microsoft|google)\":\ *true ]] || note "nobody can sign in: neither ANSER_AUTH_MICROSOFT_* nor ANSER_AUTH_GOOGLE_* is set in .env"
  # The backend refuses host names it does not know.
  mcp "MCP endpoint" inside "$host" -H "Host: ${url#*://}"
  wake "wake check of always-on agents" inside "$host"
  file_link "file links" inside "$host"
  if [ -n "$(env_value TUNNEL_TOKEN)" ]; then
    echo "Through Cloudflare: $url"
    http "web page" outside "$url/"
    http "backend and database" outside "$url/healthz"
    mcp "MCP endpoint" outside "$url"
    wake "wake check of always-on agents" outside "$url"
    file_link "file links" outside "$url"
  fi

  files
  echo "Disk"
  room

  backup_section

  echo "Restart without anyone at the machine"
  boot
  note "the machine runs since $(up_since); 'check' has the rest"
  return "$BAD"
}

logs() {
  use_docker
  use_release
  compose --profile tunnel logs --tail 200 "$@"
}

main() {
  local command=${1:-}
  [ $# = 0 ] || shift
  case "$command" in
    check) check ;;
    prepare) prepare ;;
    setup) setup "$@" ;;
    release) release "$@" ;;
    people) alone people 0; people ;;
    up) alone up 0; up "$@" ;;
    # Without --yes it only says what it would do, and puts in place what an "up" that was cut off had left.
    rollback) if [[ " $* " = *" --yes "* ]] || [ -e "$DIR/rollback.next" ]; then alone rollback 0; fi; rollback "$@" ;;
    restart) alone restart 0; restart "$@" ;;
    stop) alone stop 0; stop ;;
    status) status ;;
    logs) logs "$@" ;;
    backup) regular_backup "$@" ;;
    # Without a name it only lists them; --look brings one here and says what it is.
    restore) case " $* " in "  " | *" --look "*) ;; *) end_run; alone restore 0 ;; esac; restore "$@" ;;
    *) die "usage: host.sh check | prepare | setup | release | people | up | rollback | restart | stop | status | logs | backup | restore" ;;
  esac
}
# remote.sh sends this file on standard input: no command in it may read from there. backup.sh reads it for its helpers.
(return 0 2>/dev/null) || main "$@" < /dev/null
