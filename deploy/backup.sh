#!/bin/bash
# Regular backups, on the host. The scheduler starts "tick" every minute from the running release; everything else comes
# through host.sh ("remote.sh backup ..."), which starts this file as it lies in the release. Reads host.sh for its helpers.
# Why it is as it is: doc/architecture.md, section 11, "Backups". When a run is due: backup_due.sh. The copy on this host that a
# generation is made from: backup_stage.sh. A folder on a network mount: backup_mount.sh. The side of the destination:
# backup_target.sh. All that is said to the hub's database: backup_hub.sql.
#
#   tick                        is a backup due, or asked for on the page? Silent unless one runs
#   now                         one by hand
#   list [<name>]               generations at the destination in use, or at that one
#   target [<name> ...]         destinations (below, "destinations")
#   drop <generation> [--yes]   makes room; without --yes it only shows it
#   test [<generation>]         trial restore of what really lies at the destination
#   status                      its part of "remote.sh status"
#   fetch, join, restored, forget    for "restore" and "pull"
#
# Everything lies in ~/anser/backups:
#   hub-id, piece-key           made once: whose backups these are; what the names of the pieces follow from
#   targets                     destinations, a line each, tabs between: name, kind (here folder ssh), place, port, limited|open,
#                               encrypted|plain, recipient that was confirmed, use|read, hub id when another's, day added, and for a
#                               network mount its mount point, type, source. None: -
#   keys/, known_hosts          for ssh. Not in secrets/: the backend can read that folder
#   settings                    the last good line of "backup_hub.sql settings"; again: it has to go into a loaded database yet
#   runs.tsv                    the journal, a line per run: the fields of "backup_hub.sql runs", then sum of SHA256SUMS, seal, how
#                               (good; bad: a try is used up; away: its copy waits; clock: does not count), release, told (does the
#                               hub know?). A run whose copy waits goes on until that is stored: one line for each copy
#   facts/<name>, .list, .sums, .gone    what the last run found there; its generations; the newest one's sums; what was dropped
#   stage/, stage.made          the newest generation; stage.waits: it is not stored yet ("holds"); stage.held: it, while the
#                               next one is made
#   here/                       the destination that is there from the start
#   in-use                      destination and since when; backup.log; .backup.lock (a run), .mount.lock.<number>
#   .looked, .leap              the scheduler's last look; when its clock had leapt ("mind_clock")
#   .stuck                      its time: when the journal could not be written; 1970: it can
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
# shellcheck source=host.sh
. "$HERE/host.sh"
set +e # every step says itself what follows when it fails
umask 077
# Into memory at once: an update may remove this release while a run is on its way.
# shellcheck source=backup_due.sh
. "$HERE/backup_due.sh"
SILENT=$(hook_value silent) # deploy/tests does not wait for two minutes each time
# shellcheck source=backup_mount.sh
. "$HERE/backup_mount.sh"
# shellcheck source=backup_stage.sh
. "$HERE/backup_stage.sh"
PIECES=$(cat "$HERE/backup_pieces.pl") TARGET=$(cat "$HERE/backup_target.sh") TRIAL=$(cat "$HERE/backup_trial.sh")
HUB_SQL=$(cat "$HERE/backup_hub.sql") BY_HAND=$(cat "$HERE/backup_restore.txt") BY_HAND_AGE=$(cat "$HERE/backup_restore_encrypted.txt") AFTER=$(unrepeat_sql)
BY_HAND=${BY_HAND/-- AFTER/"$AFTER"} BY_HAND_AGE=${BY_HAND_AGE/-- AFTER/"$AFTER"}
# shellcheck disable=SC2034 # both for backup_stage.sh
HUB=$DIR SECRET=$(env_value ANSER_KEY_SECRET)
JOURNAL=$BACKUPS/runs.tsv FACTS=$BACKUPS/facts O=$BACKUPS/.said
HELD=(8 9) # .backup.lock and .lock: what hangs on a mount lets go of them
BY_HAND_KEPT=3 MONTH=$((30 * 86400)) WEEK=$((7 * 86400))
GENERATION='^[0-9]{6}_[0-9]{8}-[0-9]{6}(_manual)?$'
TARGET_VERSION=$(sed -n 's/^VERSION=//p' <<< "$TARGET")
RECIPIENT=$(env_value BACKUP_AGE_RECIPIENT)
DB='' KEY='' HUB_ID='' DBDIR=/tmp/anser-backup.none TICK='' NOTES='' PROBLEM=''

# --- small things ---

OFFSET=$(hook_value now); [ -z "$OFFSET" ] || OFFSET=$((OFFSET - $(date +%s)))
now() { echo $(($(date +%s) + ${OFFSET:-0})); } # deploy/tests sets the clock
at() { date -d "@$1" '+%F %H:%M'; }
stamp_time() { date -d "${1:0:4}-${1:4:2}-${1:6:2} ${1:9:2}:${1:11:2}:${1:13:2}" +%s 2>/dev/null; } # YYYYmmdd-HHMMSS
size() { awk -v b="${1/-/0}" 'BEGIN { split("B KB MB GB TB PB", u); for (i = 1; b >= 999.5 && i < 6; i++) b /= 1000; printf (b < 9.95 && i > 1 ? "%.1f %s" : "%d %s"), b + (b < 9.95 && i > 1 ? 0 : 0.5), u[i] }'; }
count_of() { local n; n=$(wc -l <<< "$1"); echo "$n $2$([ "$n" = 1 ] || echo s)"; } # lines, word for one
span() { # seconds in words
  local n=$1 word
  if [ "$n" -lt 120 ]; then echo "$n s"; return; elif [ "$n" -lt 7200 ]; then n=$((n / 60)) word=minutes
  elif [ "$n" -lt 172800 ]; then n=$((n / 3600)) word=hours; else n=$((n / 86400)) word=days; fi
  echo "$n $word"
}
line() { local IFS=$'\t'; echo "$*"; }
clean() { LC_ALL=C tr '\t\r\n' '   ' | LC_ALL=C tr -cd '\40-\176' | sed 's/  */ /g; s/^ //; s/ $//' | head -c 400; } # a tool's message
get() { sed -n "s/^$1=//p" "$O" 2>/dev/null; } # of what a destination just said
flag() { case "$1" in yes) echo t ;; no) echo f ;; *) echo - ;; esac; }
remark() { NOTES="$NOTES; $1"; } # said with the run, which is good all the same
step() { [ -n "$TICK" ] || echo "  $*"; }
log() { # a line of backup.log; the scheduler sends standard output there itself
  local text; text="$(date -d "@$(now)" '+%F %T') $*"
  echo "$text"
  [ -n "$TICK" ] || echo "$text" >> "$BACKUPS/backup.log"
}
# Every minute the same trouble: once in the log is enough.
complain() { [ "$(cat "$BACKUPS/.trouble" 2>/dev/null)" = "$1" ] || { printf '%s\n' "$1" > "$BACKUPS/.trouble"; [ -z "$1" ] || log "$1"; }; }
in_db() { docker exec -i "$DB" "$@"; } # one program, no shell with a child: an orphan there makes PostgreSQL restart
query() { in_db psql -qtAX -U anser -d anser -c "$1" < /dev/null; }

# The database of the hub: running or not. Everything has to go on without it.
find_db() { DB=$(container db 2> "$O" | head -n 1); }
hub() { # what [name=value ...]; HUB_DB: another database than the live one
  local what=$1 given=() value; shift
  [ -n "$DB" ] || return 1
  for value in "$@"; do given+=(-v "$value"); done
  timeout 60 docker exec -i "$DB" psql -qX -U anser -d "${HUB_DB:-anser}" -v "do=$what" ${given[@]+"${given[@]}"} <<< "$HUB_SQL"
}

# --- locks ---

only_run() { # what: one run at a time, for all of it
  exec 8>> "$BACKUPS/.backup.lock"
  flock -n 8 || return 1
  echo "'$1' of $(me), started $(date '+%F %T'), process $$" > "$BACKUPS/.backup.lock"
}
busy() { die "A backup is at work on this host: $(head -n 1 "$BACKUPS/.backup.lock" 2>/dev/null). Run this one again when that has ended."; }
take_lock() { # seconds: .lock of host.sh, for as long as the database is read
  exec 9>> "$DIR/.lock"
  flock -w "$1" 9 || { exec 9>&-; return 1; }
  echo "'backup' of $(me), started $(date '+%F %T'), process $$" > "$DIR/.lock"
}
give_lock() { exec 9>&-; }

# --- the journal ---

FIELDS=(id kind state target generation started ended bytes added mended problem asked_by detail sum seal how release told)
declare -A MAIN=() TEST=()
# shellcheck disable=SC2154,SC2178,SC2004 # run is another name for MAIN or TEST
new_run() { # name of the array, kind, target, who asked
  local -n run=$1; local f
  for f in "${FIELDS[@]}"; do run[$f]=-; done
  run[id]=$(cat /proc/sys/kernel/random/uuid) run[kind]=$2 run[state]=running run[target]=$3 run[asked_by]=$4 run[started]=$(now)
  run[release]=$VERSION run[told]=f
}
# shellcheck disable=SC2154,SC2178,SC2004
note_run() { # name of the array: into the journal, over its earlier line
  local -n run=$1; local f row=()
  run[told]=f
  for f in "${FIELDS[@]}"; do row+=("${run[$f]:--}"); done
  if { { awk -F '\t' -v id="${run[id]}" '$1 != id' "$JOURNAL" 2>/dev/null; line "${row[@]}"; } | shorten > "$JOURNAL.part"; } 2>/dev/null && mv "$JOURNAL.part" "$JOURNAL"; then
    [ "$(stuck)" = 0 ] || touch -d @0 "$BACKUPS/.stuck"
    return
  fi
  # A full disk: the hub hears of it all the same, and the scheduler waits before it tries again.
  touch -d "@$(now)" "$BACKUPS/.stuck"
  [ "$TABLES" != yes ] || hub runs fresh=f asked=- "lines=$(line "${row[@]}" | for_hub)" > /dev/null 2>&1
  return 1
}
stuck() { stat -c %Y "$BACKUPS/.stuck" 2>/dev/null || echo 0; } # a time takes no room on a disk
# The newest 200, and always the newest good one and the newest trial.
shorten() {
  awk -F '\t' -v ahead="$(($(now) + 300))" '{ row[NR] = $0; if ($6 <= ahead && $16 != "clock") { if ($2 != "test" && $3 == "done") good = NR; if ($2 == "test" && $3 != "running") trial = NR } }
    END { for (i = 1; i <= NR; i++) if (i > NR - 200 || i == good || i == trial) print row[i] }'
}
journal() { cat "$JOURNAL" 2>/dev/null || true; } # pipefail: a journal that is not there yet is an empty one
newest_run() { # awk condition: the newest line for which it holds, those of a wrong clock left out
  journal | awk -F '\t' -v ahead="$(($(now) + 300))" "\$6 <= ahead && \$16 != \"clock\" && ($1) { said = \$0 } END { if (said) print said }"
}
# As the hub takes them: a run that does not count is none there.
for_hub() { awk -F '\t' -v OFS='\t' '$16 == "clock" { $3 = "void" } 1' | cut -f 1-13; }
# shellcheck disable=SC2016
newest_good() { newest_run '$2 != "test" && $3 == "done"'; }
# shellcheck disable=SC2016
newest_trial() { newest_run '$2 == "test" && $3 != "running"'; }
field() { cut -f "$1"; }
# What the hub does not know yet. asked: the request that the last of them answers.
tell() { # [asked]
  local ids='' lines n=0
  [ "$TABLES" = yes ] || return 1
  while lines=$(journal | awk -F '\t' '$18 == "f"' | head -n 50) && [ -n "$lines" ] && [ $((n += 1)) -le 5 ]; do
    hub runs fresh=f "asked=${1:--}" "lines=$(for_hub <<< "$lines")" > /dev/null 2>&1 || return 1
    ids=$(field 1 <<< "$lines")
    awk -F '\t' -v OFS='\t' 'NR == FNR { told[$1] = 1; next } $1 in told { $18 = "t" } 1' <(echo "$ids") "$JOURNAL" 2> /dev/null > "$JOURNAL.part" && mv "$JOURNAL.part" "$JOURNAL"
  done 2> /dev/null # a journal that cannot be written: "note_run" said it
}
# We hold the lock of a run: one that is still "running" has no process.
close_open() {
  local open; open=$(journal | awk -F '\t' '$3 == "running" { print $6 }' | tail -n 1)
  [ -n "$open" ] || return 0
  log "the run of $(at "$open") was cut off"
  awk -F '\t' -v OFS='\t' -v at="$(now)" '$3 == "running" { $3 = "interrupted"; $7 = at; $11 = "interrupted"; $16 = "bad"; $18 = "f" } 1' "$JOURNAL" > "$JOURNAL.part" && mv "$JOURNAL.part" "$JOURNAL"
}
# The clock of this machine was wrong. What was noted ahead of now does not count, also not when that date comes: a backup would
# be taken for one of that day. Not with a clock that is behind the files of this release: then that one is wrong. And after a leap
# of days nothing is dropped for its age for a month: yesterday's dump would be half a year old.
mind_clock() {
  local last ahead; last=$(cat "$BACKUPS/.looked" 2>/dev/null) ahead=$(($(now) + 300))
  if [ -n "$last" ] && [ $(($(now) - last)) -gt $((3 * 86400)) ]; then now > "$BACKUPS/.leap"
  elif [ "$(leap)" -gt "$ahead" ]; then rm -f "$BACKUPS/.leap"; fi
  [ "$(now)" -ge "$(stat -c %Y "$HERE/../VERSION")" ] && [ -n "$(journal | awk -F '\t' -v ahead="$ahead" '$6 > ahead && $16 != "clock"')" ] || return 0
  awk -F '\t' -v OFS='\t' -v ahead="$ahead" '$6 > ahead && $16 != "clock" { $16 = "clock"; $18 = "f" } 1' "$JOURNAL" > "$JOURNAL.part" && mv "$JOURNAL.part" "$JOURNAL"
}
leap() { cat "$BACKUPS/.leap" 2>/dev/null || echo 0; }

# --- settings ---

TABLES=no CHANGED=- ASKED=- ASKED_BY=- LINE=''
fits() { # a line of "settings": only what the page can set
  local enabled every hours weekday monthday time keep target asked by changed set more
  IFS=$'\t' read -r enabled every hours weekday monthday time keep target asked by changed set more <<< "$1"
  [[ $enabled =~ ^[tf]$ && $every =~ ^(hours|day|week|month)$ && $hours =~ ^(1|2|3|4|6|8|12)$ && $weekday =~ ^[1-7]$ && $monthday =~ ^([1-9]|[12][0-9]|3[01])$ &&
    $time =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ && $keep =~ ^([5-9]|[1-5][0-9]|60)$ && $target =~ ^[a-z0-9][a-z0-9-]{0,30}$ &&
    $asked =~ ^([0-9]{1,12}|-)$ && $by =~ ^([0-9a-f-]{36}|-)$ && $changed =~ ^([0-9TZ:.-]{10,32}|-)$ && $set =~ ^[tf]$ && -z $more ]]
}
DEFAULTS=$(line t day 6 1 1 03:30 5 here - - - f)
read_settings() {
  local row asked=- by=-
  LINE=$(head -n 1 "$BACKUPS/settings" 2>/dev/null); fits "$LINE" || LINE=$DEFAULTS
  if row=$(hub settings 2>/dev/null) && [ -n "$row" ]; then
    TABLES=yes
    if [ -e "$BACKUPS/again" ]; then # a dump from before these tables was loaded, and the backend has made them since
      put_back anser > /dev/null && row=$(hub settings 2>/dev/null)
    fi
    if fits "$row" && usable "$(field 8 <<< "$row")"; then
      asked=$(field 9 <<< "$row") by=$(field 10 <<< "$row") LINE=$row
      [ "$row" = "$(cat "$BACKUPS/settings" 2>/dev/null)" ] || { echo "$row" > "$BACKUPS/settings.part" && mv "$BACKUPS/settings.part" "$BACKUPS/settings"; }
    else complain "the settings in the database are not possible and were not taken: $(clean <<< "$row")"; fi
  fi
  IFS=$'\t' read -r ENABLED EVERY HOURS WEEKDAY MONTHDAY TIME KEEP CHOSEN _ _ CHANGED _ <<< "$LINE"
  ASKED=$asked ASKED_BY=$by
  case "$EVERY" in hours) EACH=$HOURS PERIOD=$((HOURS * 3600)) ;; week) EACH=$WEEKDAY PERIOD=$WEEK ;; month) EACH=$MONTHDAY PERIOD=$((31 * 86400)) ;; *) EACH=0 PERIOD=86400 ;; esac
}
in_words() { # the period
  case "$EVERY" in
    hours) echo "every $HOURS hours, counted from $TIME" ;;
    week) echo "every $(date -d "2024-01-0$WEEKDAY" +%A) at $TIME" ;;
    month) echo "day $MONTHDAY of every month at $TIME" ;;
    *) echo "every day" ;;
  esac
}

# --- destinations ---

prepare_folder() { # what is made once
  mkdir -p "$BACKUPS" "$FACTS"
  [ -s "$BACKUPS/hub-id" ] || random 8 > "$BACKUPS/hub-id"
  [ -s "$BACKUPS/piece-key" ] || random 32 > "$BACKUPS/piece-key"
  HUB_ID=$(cat "$BACKUPS/hub-id")
  # shellcheck disable=SC2034 # for backup_stage.sh
  KEY=$(cat "$BACKUPS/piece-key")
  [ -s "$BACKUPS/targets" ] || line here here "$BACKUPS/here" - - plain - use - "$(date +%F)" - - - > "$BACKUPS/targets"
  [ -s "$BACKUPS/here/.anser-backup" ] || sh -c "$TARGET" - "$BACKUPS/here" init "$HUB_ID" > /dev/null # refused: "look_there" says why
  [ -e "$BACKUPS/.stuck" ] || touch -d @0 "$BACKUPS/.stuck"
}
target_line() { awk -F '\t' -v name="$1" '$1 == name' "$BACKUPS/targets" 2>/dev/null | head -n 1; }
usable() { [ "$(target_line "$1" | field 8)" = use ]; }
load_target() { # name, or "" for the line in CANDIDATE
  local said at type from
  said=${1:+$(target_line "$1")}
  [ -n "$said" ] || { [ -z "$1" ] && said=${CANDIDATE:-}; }
  [ -n "$said" ] || return 1
  IFS=$'\t' read -r T_NAME T_KIND T_PLACE T_PORT T_LIMIT T_CRYPT T_TO T_USE T_HUB T_DAY at type from <<< "$said"
  T_MOUNT=''; [ "$at" = - ] || T_MOUNT=$(line "$at" "$type" "$from")
  T_ID=$HUB_ID; [ "$T_HUB" = - ] || T_ID=$T_HUB
  T_LOGIN='' T_FOLDER=$T_PLACE
  if [ "$T_KIND" = ssh ]; then
    T_LOGIN=${T_PLACE%%:*} T_FOLDER=${T_PLACE#*:}
    SSH_THERE=(ssh -F none -i "$BACKUPS/keys/$T_NAME" -p "$T_PORT" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes
      -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o StrictHostKeyChecking=yes
      -o "UserKnownHostsFile=\"$BACKUPS/known_hosts\"" -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no -o ConnectTimeout=15
      -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ForwardAgent=no -o ClearAllForwardings=yes -o ControlPath=none)
  fi
}
save_target() { # a line: over the one with its name
  { awk -F '\t' -v name="$(field 1 <<< "$1")" '$1 != name' "$BACKUPS/targets"; echo "$1"; } > "$BACKUPS/targets.part" && mv "$BACKUPS/targets.part" "$BACKUPS/targets"
}
target_text() { line "$T_NAME" "$T_KIND" "$T_PLACE" "$T_PORT" "$T_LIMIT" "$T_CRYPT" "$T_TO" "$T_USE" "$T_HUB" "$T_DAY" "$(if [ -n "$T_MOUNT" ]; then echo "$T_MOUNT"; else line - - -; fi)"; }

fact() { sed -n "s/^$2=//p" "$FACTS/$1" 2>/dev/null | tail -n 1; } # name, key
facts() { # name key=value ...
  local name=$1 each; shift
  { for each in "$@"; do echo "$each"; done; cat "$FACTS/$name" 2>/dev/null || true; } | awk -F = '!seen[$1]++' > "$FACTS/$name.part" && mv "$FACTS/$name.part" "$FACTS/$name"
}

# The words of backup_target.sh at the loaded destination; what it says is in $O. On a network mount only by on_mount.
there() { # most seconds, word ...
  local most=$1; shift
  case "$T_KIND" in
    ssh)
      if [ "$T_LIMIT" = limited ]; then timeout -k 10 "$most" "${SSH_THERE[@]}" "$T_LOGIN" "anser-backup $*" > "$O" 2>&1 < /dev/null
      else timeout -k 10 "$most" "${SSH_THERE[@]}" "$T_LOGIN" "sh -s --$(printf ' %q' "$T_FOLDER" "$@")" > "$O" 2>&1 <<< "$TARGET"; fi ;;
    *) if [ -n "$T_MOUNT" ]; then on_mount "$most" "$T_PLACE" "$O" sh -c "$TARGET" - "$T_PLACE" "$@"
      else sh -c "$TARGET" - "$T_PLACE" "$@" > "$O" 2>&1 < /dev/null; fi ;;
  esac
}
for_rsync() { local each q="'"; for each in "${SSH_THERE[@]}"; do printf "'%s' " "${each//$q/$q$q}"; done; } # its -e knows no \, only quotes, doubled inside
copy_there() { # most seconds, rsync's options ...: the stage into .incoming
  local most=$1 same=(-r --checksum --delete --timeout=300 --no-h --stats); shift
  case "$T_KIND" in
    ssh)
      if [ "$T_LIMIT" = limited ]; then timeout -k 10 "$most" rsync "${same[@]}" -e "$(for_rsync)" "$@" "$STAGE/" "$T_LOGIN:.incoming/"
      else timeout -k 10 "$most" rsync "${same[@]}" --rsync-path='umask 077; rsync' -e "$(for_rsync)" "$@" "$STAGE/" "$T_LOGIN:$T_FOLDER/.incoming/"; fi > "$O" 2>&1 < /dev/null ;;
    *) if [ -n "$T_MOUNT" ]; then on_mount "$most" "$T_PLACE" "$O" bash -c "$INTO" - "$T_PLACE" "$@" "$STAGE/"
      else rsync "${same[@]}" "$@" "$STAGE/" "$T_PLACE/.incoming/" > "$O" 2>&1 < /dev/null; fi ;;
  esac
}
fetch_from() { # generation, folder here
  case "$T_KIND" in
    # The limited key always sends with checksums: ask for them, or the two do not understand each other.
    ssh) timeout -k 10 7200 rsync -rc --timeout=300 -e "$(for_rsync)" "$T_LOGIN:$([ "$T_LIMIT" = limited ] || echo "$T_FOLDER/")$1/" "$2/" > "$O" 2>&1 < /dev/null ;;
    *) if [ -n "$T_MOUNT" ]; then
        # shellcheck disable=SC2016
        on_mount 7200 "$T_PLACE" "$O" bash -c 'cd -P -- "$1" && exec rsync -r --timeout=300 ./ "$2/"' - "$T_PLACE/$1" "$2"
      else rsync -r "$T_PLACE/$1/" "$2/" > "$O" 2>&1 < /dev/null; fi ;;
  esac
}
# What went wrong, as a code of the page. early: nothing was copied yet, so whatever it is, the destination cannot be used.
code() { # status, [early]
  local said
  said=$(get problem | head -n 1)
  if [ "$T_KIND" = ssh ] && [ "$1" = 255 ]; then
    if grep -q 'Host key verification failed' "$O"; then echo host_changed
    elif grep -q 'Permission denied' "$O"; then echo key_refused
    else echo target_away; fi
    return
  fi
  case "$1/$said" in
    124/* | 137/* | 75/*) echo target_away ;;
    */other_hub | */not_whole) echo "$said" ;;
    */no_sha256sum) echo tool_missing ;;
    */no_number) echo no_number ;;
    */no_marker | */no_folder | */cannot_*) echo target_away ;;
    *) if [ -n "${2:-}" ]; then echo target_away; else echo copy_failed; fi ;;
  esac
}
not_there() { # the mount is not the one of the set-up: said without touching it
  local have
  [ -n "$T_MOUNT" ] || return 1
  have=$(mount_of "$T_PLACE")
  [ "$have" != "$T_MOUNT" ] || return 1
  if [ "$(field 1 <<< "$have")" != "$(field 1 <<< "$T_MOUNT")" ]; then echo "$(field 1 <<< "$T_MOUNT") is not mounted"
  else echo "$(field 1 <<< "$T_MOUNT") is mounted from $(field 3 <<< "$have"), not from $(field 3 <<< "$T_MOUNT")"; fi
}

# Is the loaded destination there, ours and to be written? Sets AWAY (nothing: yes, or a code), LINKS, COUNTS, FREE_KB.
AWAY='' LINKS='' COUNTS='' FREE_KB=''
look_there() {
  local c marker
  AWAY='' LINKS='' COUNTS='' FREE_KB=''
  if not_there > "$O.now"; then mv "$O.now" "$O"; AWAY=target_away; return 1; fi
  rm -f "$O.now"
  there 60 hello "$T_ID"; c=$?
  if [ "$c" != 0 ]; then AWAY=$(code "$c" early); return 1; fi
  LINKS=$(get links) COUNTS=$(get counts) FREE_KB=$(get_free)
  facts "$T_NAME" "version=$(get version)"
  marker=$(get marker)
  if [ "$(get folder)" != yes ]; then AWAY=target_away; get why > "$O.now"; mv "$O.now" "$O"
  elif [ -z "$marker" ] && [ -n "$(get newest)" ]; then
    AWAY=no_mark; echo "newest=$(get newest)" > "$O.now"; echo "$T_PLACE has backups, but its mark .anser-backup is gone or empty: remote.sh backup target $T_NAME" >> "$O.now"; mv "$O.now" "$O"
  elif [ -z "$marker" ]; then AWAY=target_away; echo "$T_PLACE has no mark of ours: another disk, or nothing is mounted there" > "$O"
  elif [ "$marker" != "$T_ID" ]; then AWAY=other_hub; echo "$T_PLACE has the backups of another hub ($marker)" > "$O"
  elif [ "$T_USE" = use ] && [ "$(get writes)" != yes ]; then AWAY=target_away; echo "$T_PLACE cannot be written" > "$O"
  elif [ -z "$(get rsync)" ]; then AWAY=tool_missing; echo "there is no rsync" > "$O"
  elif [ "$T_LIMIT" = limited ] && { [ "$(get how)" != receiver ] || [ "$(get version)" != "$TARGET_VERSION" ]; }; then
    AWAY=tool_missing; echo "the script there is another version: remote.sh backup target $T_NAME puts this one there" > "$O"
  fi
  [ -z "$AWAY" ] || return 1
  [ -z "$FREE_KB" ] || facts "$T_NAME" "free=$((FREE_KB * 1024))"
  facts "$T_NAME" "checked=$(now)" "counts=$COUNTS" "reread=$(get reread)" "same_disk=$(same_disk)" \
    "probed=$(flag "$LINKS")" "rights=$(get rights)"
}
list_there() { # its generations, for the page and "status"
  there 1800 list "$T_ID" ${1:+"last=$1"} && sed -n 's/^generation=//p' "$O" > "$FACTS/$T_NAME.list.part" && mv "$FACTS/$T_NAME.list.part" "$FACTS/$T_NAME.list"
}

# The disks below a path, so another partition of the same disk counts as the same. Never asked about a network mount.
disks() {
  local from found
  from=$(findmnt -nro SOURCE -T "$1" 2>/dev/null | tail -n 1)
  found=$(lsblk -nsro NAME,TYPE "${from%%\[*}" 2>/dev/null | awk '$2 == "disk" { print $1 }' | sort -u)
  if [ -n "$found" ]; then echo "$found"; else stat -c 'fs:%d' "$1" 2>/dev/null; fi
}
shared_disk() { [ -n "$(sort -u <<< "$1" | comm -12 - <(sort -u <<< "$2") | tr -d '\n')" ]; }
same_disk() { # the loaded destination and the database: t, f, or - when it cannot be seen
  local from root its key
  if [ -n "$T_MOUNT" ]; then
    from=$(field 3 <<< "$T_MOUNT"); from=${from#*@}; from=${from#//}; from=${from%%[:/]*}
    case " localhost $(hostname) $(hostname -f 2>/dev/null) $(hostname -I 2>/dev/null) " in *" $from "*) echo - ;; *) echo f ;; esac
    return
  fi
  if [ "$T_KIND" = ssh ]; then # a host key of this machine: it is this machine
    while read -r _ _ key _; do
      if grep -qsF -- "$key" /etc/ssh/ssh_host_*_key.pub; then echo t; return; fi
    done < <(ssh-keygen -F "$(known_name "$T_LOGIN" "$T_PORT")" -f "$BACKUPS/known_hosts" 2>/dev/null | grep -v '^#')
    echo f
    return
  fi
  its=$(disks "$T_PLACE") root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)
  if shared_disk "$its" "$(disks "$DIR")"; then echo t
  elif [ -z "$root" ] || [ ! -d "$root" ]; then echo -
  elif shared_disk "$its" "$(disks "$root")"; then echo t
  else echo f; fi
}
known_name() { if [ "$2" = 22 ]; then echo "${1#*@}"; else echo "[${1#*@}]:$2"; fi; } # login, port: as known_hosts has it
shares_links() { # t, f or -: as counted after the last run, before that as probed
  local said; said=$(fact "$1" hard_links); [ -n "$said" ] || said=$(fact "$1" probed); echo "${said:--}"
}
short_key() { if [ "$1" = - ] || [ -z "$1" ]; then echo -; else echo "${1:0:12}...${1: -6}"; fi; }

# --- the copy on this host ---

seal() { # recipient: a tar with SUMS on standard input, the same encrypted on standard output, with the sums of what was written
  # shellcheck disable=SC2016
  compose run --rm -T --entrypoint sh age -c 'set -eu; umask 077; d=$(mktemp -d); mkdir "$d/in" "$d/out"; tar -xf - -C "$d/in"; cd "$d/in"
    [ "$(sha256sum -c SUMS 2>/dev/null | grep -c ": OK$")" = "$(($(wc -l < SUMS)))" ]
    while read -r _ f; do mkdir -p "$(dirname "$d/out/$f")"; age -r "$1" -o "$d/out/$f.age" "$f"; done < SUMS
    cd "$d/out"; find . -type f | sed "s|^\./||" | while IFS= read -r f; do sha256sum "$f"; done > "$d/s"; mv "$d/s" SUMS; tar -cf - .' sh "$1"
}
describe() { # stage, recipient: what is no part of the dump; prints its sums
  printf '%s\n' format=1 "hub=$HUB_ID" "made=$(date -u -d "@$BEGAN" +%FT%TZ)" "stamp=$(date -d "@$BEGAN" +%Y%m%d-%H%M%S)" "kind=$KIND" "release=$VERSION" \
    "schema=$SCHEMA" "postgres=$POSTGRES" "encrypted=$([ -z "$2" ] && echo no || echo yes)" "bytes=$(find "$1" -type f -printf '%s\n' | awk '{ b += $1 } END { printf "%d", b }')" > "$1/MANIFEST"
  if [ -z "$2" ]; then echo "$BY_HAND"; else echo "$BY_HAND_AGE"; fi > "$1/RESTORE.txt"
  (cd "$1" && sha256sum MANIFEST RESTORE.txt)
}
form() { if [ -z "$RECIPIENT" ]; then echo plain; else echo "age $RECIPIENT"; fi; }
# Does a whole backup lie here that no destination has yet? It is stored as soon as one takes it, whatever the schedule says, and
# goes only when a newer one is whole. stage.waits: "<stamp> <kind> <run that made it> <last try> <seconds until the next>".
holds() { # sets H_*
  read -r H_STAMP H_KIND H_RUN H_TRIED H_PAUSE 2>/dev/null < "$BACKUPS/stage.waits" || return 1
  [ -n "$H_STAMP" ] && [ "$H_STAMP" = "$(stage_stamp)" ] && [ "$(head -n 1 "$MADE")" = "$(form)" ] && counts "$(stamp_time "$H_STAMP")" "$(now)"
}
hold() { echo "$(stage_stamp) $KIND ${MAIN[id]} $(now) $1" > "$BACKUPS/stage.waits"; } # seconds until the next try
waits() { holds && [ "$H_KIND" = scheduled ] && stage_waits "$1" "$(now)"; } # last planned time: is it that one's? Then no new dump
to_try() { holds && { ! counts "${H_TRIED:-0}" "$(now)" || [ "$(now)" -ge $((${H_TRIED:-0} + ${H_PAUSE:-0})) ]; }; }
held_time() { at "$(stamp_time "$H_STAMP")"; }
# The next one is made in the same folder. When that fails, the one that waits is there again.
keep_held() { rm -rf "$STAGE.held"; ! holds || cp -al "$STAGE" "$STAGE.held"; }
back_held() {
  [ -d "$STAGE.held" ] || return 0
  if [ -n "$(stage_stamp)" ]; then rm -rf "$STAGE.held"; else rm -rf "$STAGE"; mv "$STAGE.held" "$STAGE"; fi
}

room_for() { # factor in tenths: is there room on both disks for so many times the database, and 5 GB?
  local need=$(($1 * BYTES / 10240 + 5 * 1048576)) have
  have=$(in_db df -kP /var/lib/postgresql < /dev/null 2>/dev/null | awk 'END { print $(NF - 2) }')
  [ "${have:-0}" -ge "$need" ] || { echo "Docker's disk: $(size $((${have:-0} * 1024))) free, $(size $((need * 1024))) needed"; return 1; }
  have=$(df -kP "$BACKUPS" | awk 'END { print $(NF - 2) }')
  [ "${have:-0}" -ge "$need" ] || { echo "the disk of $BACKUPS: $(size $((${have:-0} * 1024))) free, $(size $((need * 1024))) needed"; return 1; }
}
make_copy() { # steps 3 to 5 of a run. Sets PROBLEM when there is none
  local all='' said
  PROBLEM=dump_failed
  [ -n "$DB" ] || { echo "the database is not running" > "$O"; return 1; }
  BYTES=$(query 'select pg_database_size(current_database())' 2> "$O") || return 1
  [[ $BYTES =~ ^[0-9]+$ ]] || { echo "the database does not say how large it is" > "$O"; return 1; }
  # A full disk is an outage, not a failed backup.
  room_for 15 > "$O" || { PROBLEM=no_room_here; return 1; }
  if [ -n "$TRIAL_DUE" ] && ! said=$(room_for 25); then TRIAL_DUE='' TRIAL_AWAY="no room for a second database. $said"; fi
  if [ -n "$RECIPIENT" ]; then
    echo | compose run --rm -T age -r "$RECIPIENT" 2> "$O" > /dev/null || { PROBLEM=not_encrypted; return 1; }
    # The pieces that are at the destination already are there encrypted only: for the trial they are made again.
    [ -z "$TRIAL_DUE" ] || all=all
  fi
  take_lock 600 || { echo "another command was changing things for 10 minutes" > "$O"; return 1; }
  in_db find /tmp -mindepth 1 -path '/tmp/anser-backup.*' -delete < /dev/null > /dev/null 2>&1
  DBDIR=/tmp/anser-backup.${MAIN[id]}
  BEGAN=$(now)
  SCHEMA=$(query 'select version_num from alembic_version' 2>/dev/null) POSTGRES=$(query 'show server_version' 2>/dev/null)
  if in_db mkdir -p "$DBDIR/out" < /dev/null 2> "$O" && in_db pg_dump -U anser -Fd -Z none --no-sync -f "$DBDIR/dump" anser < /dev/null 2> "$O" &&
    in_db pg_restore -f /dev/null "$DBDIR/dump" < /dev/null 2> "$O" && keep_held 2> "$O" && make_stage "$RECIPIENT" describe "$all" 2> "$O"; then said=yes; else said=''; fi
  in_db rm -rf "$DBDIR/dump" < /dev/null > /dev/null 2>&1
  [ -n "$all" ] || in_db rm -rf "$DBDIR" < /dev/null > /dev/null 2>&1
  give_lock
  [ -z "$said" ] || hold "$PAUSE"
  back_held
  [ -n "$said" ] || return 1
  PROBLEM=''
  step "a copy of $(at "$BEGAN") lies on this host"
}

# --- a run ---

H_STAMP='' H_KIND='' H_RUN='' H_TRIED='' H_PAUSE='' WAITING=''
PAUSE=1800 # until a copy that waits is tried again; 600 where a look alone tells that it is too early
run_backup() { # scheduled | manual | waiting, the request it answers or -, who asked or -
  local before='' c
  KIND=$1 NOTES='' PROBLEM='' HOW=bad WAITING=''
  if [ "$1" = waiting ]; then
    # The run that made the copy goes on: its line, and its time, which is that of what is in it.
    holds || return 1
    KIND=$H_KIND WAITING=yes before=$(journal | awk -F '\t' -v id="$H_RUN" '$1 == id')
    new_run MAIN "$KIND" "$CHOSEN" -
    MAIN[started]=$(stamp_time "$H_STAMP")
    if [ -n "$before" ]; then
      MAIN[id]=$H_RUN MAIN[started]=$(field 6 <<< "$before") MAIN[asked_by]=$(field 12 <<< "$before")
      [ "$(field 3 <<< "$before")" != interrupted ] || remark "it was cut off at $(at "$(field 7 <<< "$before")") and went on"
    fi
    hold "$PAUSE"
  else new_run MAIN "$1" "$CHOSEN" "$3"; fi
  if ! note_run MAIN; then
    # Nothing can be written here: no dump either, and the hub is told by "note_run".
    MAIN[state]=failed MAIN[ended]=$(now) MAIN[problem]=no_room_here MAIN[detail]="$JOURNAL cannot be written"
    note_run MAIN; log "failed: no_room_here: ${MAIN[detail]}"; return 1
  fi
  tell "$2"; seen
  trap 'ended_early' TERM INT HUP
  if run_steps; then
    note_run MAIN
    log "good: ${MAIN[generation]} at $T_NAME, $(size "${MAIN[bytes]}"), $(size "${MAIN[added]}") of it new$NOTES"
    c=0
  else
    MAIN[state]=failed MAIN[ended]=$(now) MAIN[problem]=$PROBLEM MAIN[how]=$HOW
    MAIN[detail]=$({ printf '%s' "$(tail -n 1 "$O" 2>/dev/null)" "$NOTES"; } | clean)
    note_run MAIN
    # The same as at the look before: said once. How much is free says every look anew.
    if [ -n "$TICK" ] && [ "$PROBLEM" = "$(field 11 <<< "$before")" ] && { [ "$PROBLEM" = no_room ] || [ "${MAIN[detail]}" = "$(field 13 <<< "$before")" ]; }; then :
    else log "failed: $PROBLEM: ${MAIN[detail]}"; [ "$HOW" = away ] || tail -n 20 "$O" 2>/dev/null | LC_ALL=C tr -cd '\11\12\40-\176' | sed 's/^/    /'; fi
    c=1
  fi
  trap - TERM INT HUP
  tell
  seen
  return "$c"
}
# Ended from outside, by "restore" for one. Its journal says so at once; what it left lies beside the generations.
ended_early() {
  leave_mount
  [ "${MAIN[state]:-}" != running ] || { MAIN[state]=interrupted MAIN[problem]=interrupted MAIN[ended]=$(now) MAIN[how]=bad; note_run MAIN; }
  [ "${TEST[state]:-}" != running ] || { TEST[state]=interrupted TEST[problem]=interrupted TEST[ended]=$(now); note_run TEST; }
  exit 143
}
run_steps() {
  local sum seal number free last links=() each need have good linked same bytes name c n g keep
  TRIAL_DUE='' TRIAL_AWAY=''
  # 2: the destination. One that is away does not end the run before there is a copy on this host.
  if ! load_target "$CHOSEN" || [ "$T_USE" != use ]; then echo "no destination $CHOSEN on this host" > "$O"; PROBLEM=no_target; return 1; fi
  if [ "$T_CRYPT" = encrypted ] && [ -z "$RECIPIENT" ]; then
    echo "$T_NAME was set up for encrypted backups, and BACKUP_AGE_RECIPIENT is empty" > "$O"; PROBLEM=not_encrypted; return 1
  fi
  look_there
  if [ -z "$AWAY" ]; then step "$T_NAME: $T_PLACE is there"; else step "$T_NAME: $(tail -n 1 "$O" | clean)"; cp "$O" "$O.away"; fi
  trial_due && TRIAL_DUE=yes
  # 3 to 5
  if [ -n "$WAITING" ]; then
    step "the copy of $(held_time) on this host is not stored yet: no new dump"
    [ -z "$RECIPIENT" ] || TRIAL_DUE='' # what a trial reads is gone with the run that made it: the next one's turn
  else make_copy || return 1; fi
  if [ -n "$AWAY" ]; then
    cp "$O.away" "$O"; PROBLEM=$AWAY HOW=away
    remark "a copy of $(at "$(stamp_time "$(stage_stamp)")") lies on this host"
    hold 600
    in_db rm -rf "$DBDIR" < /dev/null > /dev/null 2>&1
    return 1
  fi
  read -r each need < <(fact "$T_NAME" need)
  if [ -n "$WAITING" ] && [ "$each" = "$H_STAMP" ] && ! room_there "$need" "$FREE_KB"; then return 1; fi
  # 6: number, links, room
  sum=$(sha256sum < "$STAGE/SHA256SUMS" | cut -c1-64) seal=$(cat "$STAGE/SEAL") last=$(fact "$T_NAME" last)
  there 1800 begin "$T_ID" ${T_MOUNT:+afresh} ${last:+"last=$last"} || { PROBLEM=$(code $? early); return 1; }
  number=$(get number) free=$(get_free) have=$(get newest)
  [[ $number =~ ^[0-9]{6}$ ]] || { echo "no number came back" >> "$O"; PROBLEM=target_away; return 1; }
  for each in $(get link); do [[ $each =~ $GENERATION ]] && links+=("--link-dest=../$each"); done
  for each in $(get strange); do remark "$each is not one of ours and was left alone"; done
  good=$(newest_run "\$2 != \"test\" && \$3 == \"done\" && \$4 == \"$T_NAME\"" | field 5)
  if [ -n "$good" ] && [ "$((10#${good%%_*}))" -gt "$((10#0${have%%_*}))" ] && ! grep -qxF "$good" "$FACTS/$T_NAME.gone" 2>/dev/null; then remark "$good is not there any more"; fi
  copy_there 7200 -n ${links[@]+"${links[@]}"} || { PROBLEM=$(code $?); return 1; }
  need=$(sed -n 's/^Total transferred file size: \([0-9]*\).*/\1/p' "$O")
  [ "$(shares_links "$T_NAME")" = t ] || need=$(find "$STAGE" -type f -printf '%s\n' | awk '{ b += $1 } END { printf "%d", b }')
  facts "$T_NAME" "need=$(stage_stamp) ${need:-0}" # while it waits for room the next looks compare that alone
  room_there "${need:-0}" "$free" || return 1
  step "$(size "${need:-0}") to copy${free:+, $(size $((free * 1024))) free there}"
  # 7
  copy_there 7200 ${links[@]+"${links[@]}"}; c=$?
  if [ "$c" != 0 ]; then
    PROBLEM=$(code "$c"); cp "$O" "$O.copy"
    # sshfs says "Input/output error" for a full disk.
    if [ "$PROBLEM" = copy_failed ] && ! not_there > /dev/null && there 60 hello "$T_ID" && free=$(get_free) && [ "${free:-20480}" -lt 20480 ]; then PROBLEM=no_room; fi
    mv "$O.copy" "$O"; return 1
  fi
  linked=$(grep -c '^hf.* db/' "$O") name=${number}_$(stage_stamp)$([ "$KIND" != manual ] || echo _manual)
  sed -n 's/^[<>c]f[^ ]* //p' "$O" > "$BACKUPS/.copied"
  # 8: what was sent is noted before it gets its name
  facts "$T_NAME" "last=$((10#$number))"
  MAIN[generation]=$name MAIN[sum]=$sum MAIN[seal]=$seal
  note_run MAIN
  there 3600 commit "$T_ID" "$name" "$sum" "$seal" || {
    PROBLEM=$(code $?)
    # The stage itself may have gone bad: the next try makes a new one.
    [ "$PROBLEM" != not_whole ] || rm -f "$BACKUPS/stage.waits"
    return 1
  }
  bytes=$(get bytes) same=$(get same)
  [ "$COUNTS" != yes ] || linked=$(get linked)
  # 9: the backup is good. What fails from here on is a note
  rm -f "$BACKUPS/stage.waits"
  MAIN[state]='done' MAIN[ended]=$(now) MAIN[bytes]=${bytes:--} MAIN[added]=$(added) MAIN[how]=good
  note_run MAIN; tell
  if [ "${same:-0}" -gt 0 ]; then facts "$T_NAME" "hard_links=$([ $((linked * 2)) -ge "$same" ] && echo t || echo f)"; fi
  cp "$STAGE/SHA256SUMS" "$FACTS/$T_NAME.sums"
  echo "$name $(sed -n -E '/^(bytes|made|stamp|release|encrypted)=/p' "$STAGE/MANIFEST" | tr '\n' ' ')" >> "$FACTS/$T_NAME.list" # until it is listed below
  [ -z "$RECIPIENT" ] || [ "$T_CRYPT" = encrypted ] || [ "$T_KIND" = here ] || { T_CRYPT=encrypted T_TO=$RECIPIENT; save_target "$(target_text)"; }
  step "stored and checked: $name"
  if [ "$COUNTS" = yes ]; then there 3600 mend "$T_ID" "$name"; else there 3600 mend "$T_ID" "$name" "$BACKUPS/.copied"; fi
  c=$?
  [ "$c" = 0 ] || remark "the older ones could not be looked through ($(code "$c"))"
  have=0
  while read -r n g; do [ -n "$g" ] || continue; have=$((have + n)); remark "$n damaged in $g, repaired"; done < <(get mended)
  while read -r g _; do [ -z "$g" ] || remark "$g is damaged and does not count"; done < <(get damaged)
  while read -r g n; do [ -z "$g" ] || remark "$n in $g is not ours and was left alone"; done < <(get foreign)
  [ "$have" = 0 ] || MAIN[mended]=$have
  # 10
  if [ -n "$TRIAL_DUE" ]; then
    if [ -n "$RECIPIENT" ]; then trial "$name" in_db tar -cf - -C "$DBDIR/out" --exclude=./SUMS --transform='s|^\./old/|./|' .
    else trial "$name" tar -cf - -C "$STAGE/db" .; fi
  elif [ -n "$TRIAL_AWAY" ]; then trial_away "$name"; fi
  in_db rm -rf "$DBDIR" < /dev/null > /dev/null 2>&1
  # 11. The number to keep may have been changed while this ran: the larger one of then and now.
  keep=$KEEP; read_settings; [ "$KEEP" -le "$keep" ] || keep=$KEEP
  if [ "$(newest_trial | field 3)" = 'done' ]; then
    if there 1800 prune "$T_ID" "$keep" "$BY_HAND_KEPT" "last=$((10#$number))"; then
      get dropped >> "$FACTS/$T_NAME.gone"
      n=$(get dropped | wc -l); [ "$n" = 0 ] || step "$n older ones dropped"
      for each in $(get not_dropped); do remark "$each could not be dropped"; done
    else remark "older ones could not be dropped ($(code $?))"; fi
    clear_old
  else remark "nothing old is dropped until a trial restore passes"; fi
  if list_there "$((10#$number))"; then get strange > "$FACTS/$T_NAME.strange"; fi
  note_free
  MAIN[detail]=$(clean <<< "${NOTES#; }"); MAIN[detail]=${MAIN[detail]:--}
  return 0
}
get_free() { sed -n 's/^free_kb=\([0-9]\{1,18\}\)$/\1/p' "$O" 2>/dev/null | head -n 1; } # a number or nothing: not every place says it
note_free() { # nothing new when it went away meanwhile
  local kb; ! there 60 hello "$T_ID" || kb=$(get_free)
  [ -z "${kb:-}" ] || facts "$T_NAME" "checked=$(now)" "free=$((kb * 1024))"
}
room_there() { # bytes to copy, KB that are free or nothing when it is not known
  [ -n "$2" ] && [ $(($1 * 11 / 10240 + 102400)) -gt "$2" ] || return 0
  echo "$(size "$1") are needed and 100 MB to spare, $(size $(($2 * 1024))) are free. To make room: remote.sh backup drop <generation>" > "$O"
  PROBLEM=no_room HOW=away
  hold 600
  return 1
}
added() { # bytes of the pieces that the one before does not have, counted here: rsync says 0 for what it copied anew over there
  LC_ALL=C sort "$STAGE/SHA256SUMS" | LC_ALL=C comm -23 - <(LC_ALL=C sort "$FACTS/$T_NAME.sums" 2>/dev/null) | cut -c67- | (cd "$STAGE" && xargs -r -d '\n' stat -c %s) | awk '{ b += $1 } END { printf "%d", b }'
}

# --- the trial restore: does it really come back? In a container of its own, thrown away afterwards ---

trial_due() {
  local last; last=$(newest_trial)
  [ -n "$last" ] && [ "$(field 3 <<< "$last")" = 'done' ] && [ "$(field 17 <<< "$last")" = "$VERSION" ] && [ "$(field 6 <<< "$last")" -gt $(($(now) - WEEK)) ] || return 0
  return 1
}
db_image() { (compose config --images 2>/dev/null | grep '^postgres') || docker inspect -f '{{.Config.Image}}' "$DB"; }
trial() { # generation, command that writes a tar with LIST and the pieces
  local name=$1 c; shift
  new_run TEST test "$T_NAME" -
  TEST[generation]=$name; note_run TEST; tell
  step "trial restore of $name ..."
  "$@" 2> "$O.tar" < /dev/null | docker run --rm --init -i --network none --memory 1g --cpus 2 --user postgres --label "com.docker.compose.project=$P" \
    --label "com.docker.compose.project.working_dir=$RELEASE" --entrypoint timeout "$(db_image)" -k 10 1800 bash -c "$TRIAL" > "$O" 2>&1
  c=${PIPESTATUS[1]}
  TEST[ended]=$(now) TEST[state]=failed TEST[detail]=$(tail -n 1 "$O" | clean)
  case "$c" in
    0) TEST[state]='done' ;;
    3) TEST[problem]=test_failed ;;
    124 | 137) TEST[problem]=test_not_run TEST[detail]="ended after 30 minutes, or for lack of memory" ;;
    *) TEST[problem]=test_not_run ;;
  esac
  trial_said
}
trial_away() { # generation: there was no room for it
  new_run TEST test "$T_NAME" -
  TEST[generation]=$1 TEST[ended]=$(now) TEST[state]=failed TEST[problem]=test_not_run TEST[detail]=$(clean <<< "$TRIAL_AWAY")
  trial_said
}
trial_said() {
  TEST[detail]=${TEST[detail]:--}
  note_run TEST; tell
  if [ "${TEST[state]}" = 'done' ]; then step "it passed: ${TEST[detail]}"; [ -n "$TICK" ] || return 0; log "trial restore of ${TEST[generation]}: passed, ${TEST[detail]}"
  else log "trial restore of ${TEST[generation]}: ${TEST[problem]}: ${TEST[detail]}"; fi
}

# Only after a trial restore passed: what is older than 30 days and superseded. The dumps of the time before these backups,
# and the generations on this host's own disk when another destination has been in use for so long.
clear_old() {
  local cut before since name list n
  cut=$(($(now) - MONTH))
  [ "$(leap)" -le "$cut" ] || return 0
  before=$(find "$BACKUPS" -maxdepth 1 \( -name 'anser_nightly_*' -o -name 'anser_manual_*' \) ! -newermt "@$cut" -printf '%f\n')
  if [ -n "$before" ]; then
    while IFS= read -r name; do rm -f "$BACKUPS/$name"; done <<< "$before"
    log "removed: $(wc -l <<< "$before") dumps of the earlier nightly job, older than 30 days"
  fi
  [ -n "$(find "$BACKUPS" -maxdepth 1 \( -name 'anser_nightly_*' -o -name 'anser_manual_*' \) -print -quit)" ] || rm -f "$BACKUPS/nightly.log" "$BACKUPS/nightly.since"
  IFS=$'\t' read -r name since 2>/dev/null < "$BACKUPS/in-use" || return 0
  [ "$name" != here ] && [ "$name" = "$T_NAME" ] && [ "$since" -le "$cut" ] || return 0
  [ "$(newest_run "\$2 == \"test\" && \$3 == \"done\" && \$4 == \"$name\"" | field 6)" -ge "$since" ] 2>/dev/null || return 0
  list=$(cd "$BACKUPS/here" && find . -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E "$GENERATION" | sort)
  [ -n "$list" ] || return 0
  n=0
  for name in $list; do rm -rf "$BACKUPS/here/$name" && { echo "$name" >> "$FACTS/here.gone"; n=$((n + 1)); }; done
  : > "$FACTS/here.list"
  log "removed: $n backups on this host's own disk; $T_NAME is in use since $(at "$since")"
}

# --- what the hub learns ---

lines_of() { # name of a destination: its generations, as backup_hub.sql takes them, oldest first. Sizes and trials from the journal
  local name g made more
  journal | TZ=UTC0 awk -F '\t' -v OFS='\t' -v name="$1" '
    FILENAME == "-" { if ($4 != name) next; if ($2 == "test") { if ($3 == "done") trial[$5] = "passed"; else if ($3 == "failed") trial[$5] = "failed" } else if ($3 == "done") { bytes[$5] = $8; added[$5] = $9 } next }
    { split($0, w, " "); g = w[1]; made = release = damaged = b = ""
      for (i = 2; i in w; i++) { k = w[i]; sub(/=.*/, "", k); v = substr(w[i], length(k) + 2); if (k == "made") made = v; if (k == "release") release = v; if (k == "damaged") damaged = v; if (k == "bytes") b = v }
      gsub(/[-:TZ]/, " ", made)
      print name, g, made == "" ? "-" : mktime(made), g ~ /_manual$/ ? "manual" : "scheduled", (g in bytes) ? bytes[g] : (b == "" ? 0 : b), (g in added) ? added[g] : "-", release == "" ? "-" : release, (g in trial) ? trial[g] : "-", damaged == "" ? "f" : "t"
    }' - "$FACTS/$1.list" 2>/dev/null | while IFS=$'\t' read -r name g made more; do
      [ "$made" != - ] || made=$(stamp_time "${g#*_}") # its MANIFEST is gone: the time in its name
      line "$name" "$g" "${made:--}" "$more"
    done
}
# What this hub stored there, would keep by now, and nobody dropped, and what is not there all the same.
missing() { # name of a destination
  [ -e "$FACTS/$1.list" ] || return 0
  journal | awk -F '\t' -v name="$1" '$4 == name && $2 != "test" && $3 == "done" { print $5 }' | LC_ALL=C sort -ru |
    awk -v keep="$KEEP" -v by_hand="$BY_HAND_KEPT" '/_manual$/ { if (++m <= by_hand) print; next } ++n <= keep' | LC_ALL=C sort |
    LC_ALL=C comm -23 - <({ cut -d ' ' -f 1 "$FACTS/$1.list"; cat "$FACTS/$1.gone" 2>/dev/null; } | LC_ALL=C sort -u)
}
seen() { # says that somebody is at work here, what is there and when the next one comes
  local next=- waiting=- t targets='' generations=''
  [ "$TABLES" = yes ] || return 1
  [ "$ENABLED" != t ] || next=$(planned next "$(now)" "$EVERY" "$EACH" "$TIME")
  if holds; then waiting=$(stamp_time "$H_STAMP"); fi
  while IFS= read -r t; do
    load_target "$t" || continue
    targets+=$(line "$T_NAME" "$T_KIND" "$([ "$T_KIND" = here ] && echo - || echo "$T_PLACE")" "$(if [ -n "$T_MOUNT" ]; then field 3 <<< "$T_MOUNT"; else echo -; fi)" "$(flag "$([ "$T_USE" = use ] && echo yes || echo no)")" \
      "$(if [ "$T_KIND" = here ]; then short_key "${RECIPIENT:--}"; elif [ "$T_CRYPT" = encrypted ]; then short_key "$T_TO"; else echo -; fi)" "$(shares_links "$t")" "$(f=$(fact "$t" same_disk); echo "${f:--}")" \
      "$([ "$T_KIND" = ssh ] && clean < "$BACKUPS/keys/$t.pub" || echo -)" "$([ "$T_KIND" = ssh ] && flag "$([ "$T_LIMIT" = limited ] && echo yes || echo no)" || echo -)" \
      "$(f=$(fact "$t" free); echo "${f:--}")" "$(f=$(fact "$t" checked); echo "${f:--}")" "$(missing "$t" | wc -l)")$'\n'
    generations+=$(lines_of "$t" | tail -n 100)$'\n'
  done < <(field 1 < "$BACKUPS/targets")
  hub seen "changed=$CHANGED" "offset=$(date +%:z)" "next=$next" "waiting=$waiting" "targets=${targets%$'\n'}" "generations=$(grep . <<< "$generations")" > /dev/null 2> "$O.hub" || return 1
  echo "$(now) $CHANGED" > "$BACKUPS/.told"
}

# --- the scheduler's look ---

# A run may take hours: after ten minutes without a word the page would say that nobody is here.
at_work() { DB=$(container db 2>/dev/null | head -n 1); hub alive > /dev/null 2>&1; }
tick() {
  local last planned reason='' told
  TICK=1
  [ -d "$BACKUPS" ] && [ -f "$DIR/.env" ] || return 0
  exec 8>> "$BACKUPS/.backup.lock"
  flock -n 8 || { at_work; return 0; }
  # An update or a restore is at work: the next minute asks again.
  (flock -n 9) 9>> "$DIR/.lock" || return 0
  only_run "backup, by the scheduler" || return 0
  prepare_folder
  mind_clock
  now > "$BACKUPS/.looked"
  close_open
  back_held
  find_db
  complain ''
  read_settings
  [ "$(cut -f 1 "$BACKUPS/in-use" 2>/dev/null)" = "$CHOSEN" ] || line "$CHOSEN" "$(now)" > "$BACKUPS/in-use"
  [ ! -d "$BACKUPS/restore" ] || [ -z "$(find "$BACKUPS/restore" -maxdepth 0 -mmin +1440)" ] || rm -rf "$BACKUPS/restore"
  planned=$(planned last "$(now)" "$EVERY" "$EACH" "$TIME")
  if [ "$ENABLED" = t ] && ! waits "$planned" && scheduled_runs | due "$(now)" "$EVERY" "$EACH" "$TIME"; then reason=due; fi
  last=$(cat "$BACKUPS/.asked" 2>/dev/null)
  if [ "$ASKED" = - ] || ! counts "$ASKED" "$(now)" || [ "$ASKED" -lt $(($(now) - 3600)) ] || [ "$ASKED" = "${last:-none}" ]; then ASKED=- ASKED_BY=-; fi
  if [ -z "$reason" ] && [ "$ASKED" = - ] && ! to_try; then reason=none; fi
  # Where nothing can be noted, every look would begin a run anew.
  [ "$(($(stuck) + PAUSE))" -le "$(now)" ] || ! counts "$(stuck)" "$(now)" || reason=none
  if [ "$reason" = none ]; then
    # A run whose end the database did not hear of.
    tell
    read -r told last < <(cat "$BACKUPS/.told" 2>/dev/null)
    [ "$last" = "$CHANGED" ] && [ "$(now)" -lt $((${told:-0} + 300)) ] && [ "$(now)" -ge "${told:-0}" ] || seen
    return 0
  fi
  shorten_log
  if [ "$reason" = due ]; then
    # One run answers both.
    [ "$ASKED" = - ] || echo "$ASKED" > "$BACKUPS/.asked"
    run_backup scheduled "$ASKED" "$ASKED_BY"
    return
  fi
  # A copy that waits goes first. Stored: a request gets its own in the next minute.
  if holds; then
    if run_backup waiting - - || [ "$ASKED" = - ]; then return; fi
  fi
  echo "$ASKED" > "$BACKUPS/.asked"
  # Not stored, and it is the planned one: a later state does not take its place, and what became of it answers the request.
  if waits "$planned"; then hub runs fresh=f "asked=$ASKED" lines= > /dev/null 2>&1; else run_backup manual "$ASKED" "$ASKED_BY"; fi
}
scheduled_runs() { journal | awk -F '\t' '$2 == "scheduled" && $3 != "running" && $16 != "clock" { print $6, ($16 == "-" ? "bad" : $16) }'; }
shorten_log() { [ "$(stat -c %s "$BACKUPS/backup.log" 2>/dev/null || echo 0)" -lt 1000000 ] || { tail -n 2000 "$BACKUPS/backup.log" > "$BACKUPS/.log" && cat "$BACKUPS/.log" > "$BACKUPS/backup.log"; rm -f "$BACKUPS/.log"; }; }

# --- commands ---

apart() { ALONE=$(mktemp -d); O=$ALONE/said; trap 'rm -rf "${ALONE:?}"' EXIT; } # who only looks may do so beside a run: its answers go elsewhere
begin() { # what: for a command that changes something; and what every command needs
  use_docker; need_env
  mkdir -p "$BACKUPS"
  if [ -n "${1:-}" ]; then
    [ -n "${HOLDS:-}" ] || only_run "$1" || busy
    mind_clock
    close_open
    back_held
  elif [ -z "${HOLDS:-}" ]; then apart; fi
  prepare_folder; find_db; read_settings
}
by_hand() {
  begin backup
  # Not beside an update or a restore. The run itself takes this lock only while it reads the database.
  alone backup 0; give_lock
  if holds; then
    echo "The backup of $(held_time) is not stored yet: that one first."
    if run_backup waiting - -; then echo "Now the one you asked for."
    elif waits "$(planned last "$(now)" "$EVERY" "$EACH" "$TIME")"; then echo "It stays on this host and is tried again, so no new one was made."; return 1; fi
  fi
  run_backup manual - -
}
show_generations() { # name
  local g made bytes added release trial damaged
  lines_of "$1" | while IFS=$'\t' read -r _ g made _ bytes added release trial damaged; do
    if [ "$added" = - ]; then added='?'; else added=$(size "$added"); fi
    printf '  %-31s %s  %8s, new %8s  version %s%s%s\n' "$g" "$(at "$made")" "$(size "$bytes")" "$added" "$release" \
      "$([ "$trial" = - ] || echo ", trial restore $trial")" "$([ "$damaged" = f ] || echo ', DAMAGED: does not count')"
  done
}
choose() { # [name]: loads that destination or the one in use, and looks whether it is there
  load_target "${1:-$CHOSEN}" || die "No destination ${1:-$CHOSEN} on this host. remote.sh backup target lists them."
}
list() { # [name]
  local said
  begin
  choose "${1:-}"
  if ! look_there; then
    echo "$T_NAME: $(tail -n 1 "$O" | clean). What the last run found there:"
  elif list_there "$(fact "$T_NAME" last)"; then get strange > "$FACTS/$T_NAME.strange"; fi
  echo "Backups at $T_NAME ($T_PLACE), newest last:"
  said=$(show_generations "$T_NAME"); echo "${said:-  none}"
  while IFS= read -r said; do [ -z "$said" ] || echo "  $said is not one of ours and is left alone"; done < <(cat "$FACTS/$T_NAME.strange" 2>/dev/null)
  ! holds || echo "On this host, not stored there yet: the copy of $(held_time). To restore it: remote.sh restore stage"
}
drop() { # generation [--yes]
  local g=${1:-}
  [[ $g =~ $GENERATION ]] || die "Which one? remote.sh backup list shows them."
  begin "backup drop"
  choose
  [ "$T_USE" = use ] || die "$T_NAME is attached for restoring only."
  look_there || die "$T_NAME: $(tail -n 1 "$O" | clean)"
  if [ "${2:-}" != --yes ]; then
    list_there "$(fact "$T_NAME" last)"
    show_generations "$T_NAME" | grep -F "  $g " || die "There is no $g at $T_NAME."
    echo "It is deleted for good. What it shares with others stays with them."
    return
  fi
  if ! there 3600 drop "$T_ID" "$g"; then
    case "$(get problem)" in
      newest) die "$g is the newest one: it stays." ;;
      too_young) echo "too_young=$T_PLACE $T_PORT $T_ID"; die "The key for $T_NAME may not drop the last backup of one of the 5 most recent days." ;;
      not_whole) die "The newest one there does not pass its check, so nothing older is dropped: $(get detail | clean)" ;;
      *) die "$g was not dropped: $(tail -n 1 "$O" | clean)" ;;
    esac
  fi
  dropped "$g"
}
dropped() { # generation: it is gone, by this command or by a person's own access there
  echo "$1" >> "$FACTS/$T_NAME.gone"
  log "dropped by hand: $1 at $T_NAME"
  list_there "$(fact "$T_NAME" last)"; note_free
  seen
}
# Read again from there and really restored. opened: "fetch" has it here already, opened with the private key.
test_restore() { # [generation] [opened]
  local g=${1:-}
  begin "backup test"
  if [ "${2:-}" = opened ]; then choose; [ -s "$BACKUPS/restore/db/LIST" ] || die "Nothing opened lies here."
  else
    bring "${g:-newest}" || { forget; exit 1; }
    g=$BROUGHT
    [ ! -e "$BACKUPS/restore/db/LIST.age" ] || { forget; die "$g is encrypted: remote.sh backup test $g --identity <key file>"; }
  fi
  trial "$g" tar -cf - -C "$BACKUPS/restore/db" .
  forget
  seen
  [ "${TEST[state]}" = 'done' ] || exit 1
  echo "$g at $T_NAME: every table came back with its rows."
}

# --- for "restore" and "pull" ---

RESTORE=$BACKUPS/restore BROUGHT=''
forget() { rm -rf "$RESTORE" "$RESTORE.name"; }
# shellcheck disable=SC2143 # with pipefail "| grep -q" may fail although it found something
good_names() { # folder: nothing in its lists leads out of it, before a name becomes a path
  [ -z "$(cut -c67- "$1/SHA256SUMS" | grep -vE '^(MANIFEST|RESTORE\.txt|db/(LIST|[0-9a-f]{40}\.gz)(\.age)?|host/[A-Za-z0-9._ /-]+)$')" ] &&
    ! grep -qF '..' "$1/SHA256SUMS" && [ -z "$(find "$1" -type l -print -quit)" ] && { [ ! -e "$1/db/LIST" ] ||
    [ -z "$(grep -vE '^((toc|[0-9]+)\.dat [0-9a-f]{40}|rows (toc|[0-9]+)\.dat [0-9]+|end [0-9]+)$' "$1/db/LIST")" ]; }
}
whole_here() { # folder: complete, every sum right
  local want; want=$(($(wc -l < "$1/SHA256SUMS")))
  [ "$want" -gt 0 ] && [ "$(cd "$1" && sha256sum -c SHA256SUMS 2>/dev/null | grep -c ': OK$')" = "$want" ]
}
bring() { # generation | newest | stage [name of the destination]: into restore/, checked there and here. Sets BROUGHT
  local g=$1
  if [ "$g" = stage ]; then
    [ -n "$(stage_stamp)" ] || die "There is no whole copy on this host."
    forget; mkdir -p "$RESTORE"; rsync -r "$STAGE/" "$RESTORE/" || return 1
    T_NAME='this host'
  else
    choose "${2:-}"
    look_there || { echo "ERROR: $T_NAME: $(tail -n 1 "$O" | clean)" >&2; return 1; }
    if [ "$g" = newest ]; then
      list_there "$(fact "$T_NAME" last)"; g=$(lines_of "$T_NAME" | awk -F '\t' '$9 == "f" { g = $2 } END { print g }')
      [ -n "$g" ] || { echo "ERROR: no backup at $T_NAME." >&2; return 1; }
    fi
    there 3600 check "$T_ID" "$g" || {
      case "$(get problem)" in
        no_generation) echo "ERROR: there is no $g at $T_NAME. remote.sh backup list $T_NAME" >&2 ;;
        other_time) echo "ERROR: $g is not what its name says: $(get detail | clean). Somebody put an older one in its place." >&2 ;;
        *) echo "ERROR: $g is damaged, or could not be read: $(tail -n 1 "$O" | clean). Take another one." >&2 ;;
      esac
      return 1
    }
    forget; mkdir -p "$RESTORE"
    fetch_from "$g" "$RESTORE" || { echo "ERROR: $g could not be copied here: $(tail -n 1 "$O" | clean)" >&2; return 1; }
  fi
  if ! [ -s "$RESTORE/SHA256SUMS" ] || ! good_names "$RESTORE" || ! whole_here "$RESTORE"; then echo "ERROR: $g did not arrive whole, or its lists name what is no part of a backup." >&2; return 1; fi
  BROUGHT=$g
  echo "$g" > "$RESTORE.name"
}
manifest() { sed -n "s/^$1=\\([A-Za-z0-9:._-]*\\)\$/\\1/p" "$RESTORE/MANIFEST" 2>/dev/null | head -n 1; }
sealed_by_us() { # is the seal over the sums the one that ANSER_KEY_SECRET of this host makes?
  local sums=$RESTORE/SHA256SUMS name made
  [ ! -s "$RESTORE/SHA256SUMS.sealed" ] || sums=$RESTORE/SHA256SUMS.sealed # opened with the private key: the seal is over the encrypted files
  [ -s "$RESTORE/SEAL" ] || return 1
  # yanshu: made before the hub had this name.
  for name in anser yanshu; do
    # A database that is down, or starts again and again, may be gone at any moment: without a whole answer a container of its own is asked.
    { [ -n "$DB" ] && made=$(proof "$sums" "$name" 2> /dev/null) && [[ $made =~ ^[0-9a-f]{64}$ ]]; } || made=$(
      # shellcheck disable=SC2329
      in_db() { docker run --rm -i --network none --label "com.docker.compose.project=$P" --label "com.docker.compose.project.working_dir=$RELEASE" --entrypoint "$1" "$(db_image)" "${@:2}"; }
      proof "$sums" "$name"
    )
    [ "$made" != "$(cat "$RESTORE/SEAL")" ] || return 0
  done
  return 1
}
fetch() { # generation | newest | stage | opened (it was sent here) [name of the destination]: into restore/, and says what it is
  local g=$1 made run sum newer newest have need
  begin
  if [ "$g" = opened ]; then
    T_NAME='your machine'
    if ! [ -s "$RESTORE/SHA256SUMS" ] || ! good_names "$RESTORE" || ! whole_here "$RESTORE"; then forget; die "What arrived is no whole backup: a file is damaged or missing, or its lists name what is no part of one."; fi
    g=$(manifest stamp); BROUGHT=$g
  elif [ "$(cat "$RESTORE.name" 2>/dev/null)" = "$g" ] && whole_here "$RESTORE"; then choose "${2:-}"; [ "$g" != stage ] || T_NAME='this host'
  else bring "$g" "${2:-}" || { forget; exit 1; }; g=$BROUGHT; fi
  made=$(date -d "$(manifest made)" +%s 2>/dev/null) || { forget; die "Its MANIFEST has no time."; }
  echo "$g at $T_NAME: made $(at "$made"), $(span $(($(now) - made))) ago, by version $(manifest release), $(size "$(manifest bytes)")"
  sum=$(sha256sum < "$RESTORE/SHA256SUMS" | cut -c1-64) run=$(journal | awk -F '\t' -v g="$g" '$5 == g && $2 != "test" && $14 != "-"' | tail -n 1)
  if [[ $g =~ $GENERATION ]] && [ -n "$run" ] && [ "$(field 4 <<< "$run")" = "$T_NAME" ]; then
    [ "$(field 14 <<< "$run")" = "$sum" ] || { forget; die "$g was changed since this hub stored it. Do not use it; take another one."; }
    echo "It is as this hub stored it."
  elif sealed_by_us; then echo "Its seal is right: a hub with this ANSER_KEY_SECRET made it, and nobody changed it."
  else
    echo "NOTE: it cannot be told whether your hub made it: its seal does not fit the ANSER_KEY_SECRET of this host. That is so when that value"
    echo "      is a new one here. Otherwise somebody else may have made or changed it, and a dump can do anything in the database."
  fi
  if [ "$T_NAME" != 'your machine' ] && [ "$T_NAME" != 'this host' ]; then
    newest=$(lines_of "$T_NAME" | sort -t "$(printf '\t')" -k3,3n | tail -n 1)
    [ -z "$newest" ] || [ "$(field 3 <<< "$newest")" -le "$made" ] || echo "NOTE: a newer one is there: $(field 2 <<< "$newest"), made $(at "$(field 3 <<< "$newest")")"
  fi
  newer=$(newest_good)
  [ -z "$newer" ] || [ "$(field 6 <<< "$newer")" -le $((made + 86400)) ] || [ -n "${newest:-}" ] || echo "NOTE: this hub's newest good backup is ${newer:+$(field 5 <<< "$newer")}, of $(at "$(field 6 <<< "$newer")")"
  have=$(find "$RELEASE/backend/migrations/versions" -maxdepth 1 -name '[0-9]*.py' -printf '%f\n' 2>/dev/null | sort | tail -n 1) need=$(manifest schema)
  if [ -n "$have" ] && [ -n "$need" ] && [[ $need =~ ^[0-9]{4}$ ]] && [ "$((10#$need))" -gt "$((10#${have%%_*}))" ]; then
    forget; die "It was made by a newer version ($(manifest release)) than the one here ($VERSION). First bring that one: 'code' and 'up'."
  fi
  [ "$(manifest release)" = "$VERSION" ] || echo "It is of another version than the one here ($VERSION); the backend brings an older state up to date when it starts."
  echo "generation=$g"
  [ ! -e "$RESTORE/db/LIST.age" ] || echo "encrypted=yes"
}
# The pieces in restore/ become a dump that pg_restore reads, in the db container.
# shellcheck disable=SC2016
JOIN='use strict; use warnings; use Compress::Zlib; my $d = shift; mkdir "$d/dump" or die "$d/dump: $!\n"; open(my $l, "<", "$d/db/LIST") or die "LIST: $!\n"; my $n = 0; my $end = "";
while (<$l>) { chomp; $end = $_; my ($f, $p) = split / /; if ($f eq "end") { die "LIST is cut off\n" unless $p == $n; last } $n++; next if $f eq "rows";
  die "LIST names something that is no piece\n" unless $f =~ /^(toc|[0-9]+)\.dat$/ and $p =~ /^[0-9a-f]{40}$/;
  open(my $i, "<:raw", "$d/db/$p.gz") or die "$p: $!\n"; my $z = do { local $/; <$i> }; my $b = Compress::Zlib::memGunzip($z) // die "$p does not open\n";
  open(my $o, ">>:raw", "$d/dump/$f") or die "$f: $!\n"; print {$o} $b or die "$f: $!\n"; close($o) or die "$f: $!\n" }
die "LIST is cut off\n" unless $end =~ /^end /;'
join_there() {
  local to=/tmp/anser-restore
  find_db; [ -n "$DB" ] || die "The database is not running."
  in_db rm -rf "$to" < /dev/null && in_db mkdir -p "$to" < /dev/null && tar -cf - -C "$RESTORE" db | in_db tar -xf - -C "$to" && in_db perl -e "$JOIN" "$to" < /dev/null
}

# A loaded database has the settings and runs of its day. Whose settings win: this host's, when a person had set them here.
put_back() { # database: prints what became of them; fails when it has no such tables yet
  local row said count i
  row=$(head -n 1 "$BACKUPS/settings" 2>/dev/null); fits "$row" || row=-
  said=$(HUB_DB=$1 hub restored "line=$row" "targets=$(awk -F '\t' '$8 == "use" { print $1 }' "$BACKUPS/targets")" 2> "$O.hub") || return 1
  [ -n "$said" ] || return 1
  count=$(journal | wc -l)
  if [ "$count" -gt 0 ]; then
    for ((i = 1; i <= count; i += 50)); do
      HUB_DB=$1 hub runs "fresh=$([ "$i" = 1 ] && echo t || echo f)" asked=- "lines=$(journal | for_hub | sed -n "$i,$((i + 49))p")" > /dev/null 2> "$O.hub" || return 1
    done
  fi
  rm -f "$BACKUPS/again" "$BACKUPS/.told" # the loaded one knows nothing of what is there now
  echo "$said"
}
restored() { # database, fresh or nothing: before it takes the place of the live one. fresh: that one is gone, the file has to do
  local said moved
  mkdir -p "$BACKUPS"; prepare_folder; find_db
  [ -n "${2:-}" ] || read_settings > /dev/null
  if ! said=$(put_back "$1"); then
    # A dump from before these backups: the tables come with the backend's start, and "tick" does it then.
    [ ! -s "$BACKUPS/settings" ] || : > "$BACKUPS/again"
    return 0
  fi
  IFS=$'\t' read -r said moved <<< "$said"
  case "$said" in
    host) echo "The backup settings of this host stay as they were." ;;
    dump) echo "Backups go on as they were set in this dump." ;;
  esac
  [ "${moved:--}" = - ] || echo "NOTE: this host has no destination $moved: backups go to here, on its own disk, until you set one up (remote.sh backup target)."
}

# --- status ---

backup_status() {
  local last t='' n since run='' g said days names moved
  apart; connect; mkdir -p "$BACKUPS"; prepare_folder; find_db; read_settings
  load_target "$CHOSEN" || { bad "the destination $CHOSEN is not on this host: choose another one on the page"; load_target here; }
  last=$(newest_good)
  if [ "$ENABLED" != t ]; then bad "the backup is switched off since $(at "$(date -d "$CHANGED" +%s)"), on the page"
  elif [ -n "$last" ] && [ "$(field 6 <<< "$last")" -ge $(($(now) - PERIOD - 7200)) ]; then
    ok "last good backup $(at "$(field 6 <<< "$last")") ($(span $(($(now) - $(field 6 <<< "$last")))) ago): $(field 5 <<< "$last") at $(field 4 <<< "$last"), $(size "$(field 8 <<< "$last")"), $(size "$(field 9 <<< "$last")") of it new"
  else
    # shellcheck disable=SC2016
    run=$(newest_run '$2 != "test" && $3 != "done" && $3 != "running"')
    if [ -z "$last$run" ]; then note "no backup yet; the first one comes within two minutes after 'up'"
    else bad "no good backup$([ -z "$last" ] || echo " since $(at "$(field 6 <<< "$last")")")${run:+; last failure $(at "$(field 6 <<< "$run")"): $(field 11 <<< "$run"): $(field 13 <<< "$run")}"; fi
  fi
  [ "$ENABLED" != t ] || ok "next $(at "$(planned next "$(now)" "$EVERY" "$EACH" "$TIME")"): $(in_words), $KEEP kept"
  run=$(newest_trial)
  if [ -z "$run" ]; then note "no trial restore yet: one comes with the first backup"
  elif [ "$(field 3 <<< "$run")" = 'done' ]; then ok "last trial restore $(date -d "@$(field 6 <<< "$run")" +%F), passed"
  else bad "the trial restore of $(at "$(field 6 <<< "$run")") did not pass: $(field 11 <<< "$run"): $(field 13 <<< "$run"). Nothing old is dropped until one passes"; fi
  read -r run t < <(journal | awk -F '\t' -v ahead="$(($(now) + 300))" '$6 > ahead { print $6, $16 }' | tail -n 1)
  if [ "$t" = clock ]; then note "a run is noted for $(at "$run"): the clock of this machine was wrong then. It does not count"
  elif [ -n "$run" ]; then bad "a run is noted for $(at "$run"): the clock of this machine was wrong then, or is now"; fi
  [ "$(stuck)" = 0 ] || bad "the journal of the backups could not be written at $(at "$(stuck)"): is the disk of $BACKUPS full?"
  if BYTES=$(query 'select pg_database_size(current_database())' 2>/dev/null) && [[ $BYTES =~ ^[0-9]+$ ]] && ! said=$(room_for 15); then
    bad "too little room here for the next backup. $said"
  fi
  target_status
  while IFS= read -r t; do
    [ "$t" != "$CHOSEN" ] || continue
    load_target "$t"
    if [ "$T_USE" = read ]; then note "$t is attached for restoring only: remote.sh backup target $t --take-over"
    elif [ "$t" = here ]; then
      names=$(lines_of here); [ -n "$names" ] || continue
      since=$(cut -f 2 "$BACKUPS/in-use" 2>/dev/null)
      note "here: $(count_of "$names" backup) of this host from before, the newest of $(at "$(tail -n 1 <<< "$names" | field 3)"), $(size "$(du -sk "$BACKUPS/here" 2>/dev/null | awk '{ print $1 * 1024 }')"); removed on $(n=$(leap); [ "$n" -gt "${since:=$(now)}" ] || n=$since; date -d "@$((n + MONTH))" +%F)"
    fi
  done < <(field 1 < "$BACKUPS/targets")
  names=$(find "$BACKUPS" -maxdepth 1 \( -name 'anser_nightly_*' -o -name 'anser_manual_*' \))
  [ -z "$names" ] || note "$(count_of "$names" dump) of the earlier nightly job: each goes when it is 30 days old and a trial restore passed"
  return "$BAD"
}
target_status() { # of the one in use; asks it nothing
  local BAD_MOUNT='' said name=$T_NAME place=$T_PLACE links same better t from n g days waits='No backup is stored until it is'
  if holds; then waits="The backup of $(held_time) lies on this host only; it is copied as soon as the folder is back"; fi
  links=$(shares_links "$name") same=$(fact "$name" same_disk)
  said="$(case "$links" in t) echo 'hard links, ' ;; esac)$(n=$(fact "$name" free); [ -z "$n" ] || echo "$(size "$n") free")"
  if [ -n "$T_MOUNT" ]; then
    from=$(field 3 <<< "$T_MOUNT")
    BAD_MOUNT=yes
    if not_there > /dev/null; then bad "$name: $(not_there). $waits"
    elif mount_hangs "$place" && flock -n "$BACKUPS/.backup.lock" true; then
      t=$(systemd-escape -p --suffix=mount "$(field 1 <<< "$T_MOUNT")" 2>/dev/null)
      if [ -n "$t" ] && systemctl cat "$t" > /dev/null 2>&1; then t="sudo systemctl restart $t"; else t="unmount and mount it again"; fi
      bad "$name: $(field 1 <<< "$T_MOUNT") has not answered since $(at "$(stat -c %Y "$BACKUPS/.mount.lock.$(mount_number "$place")")"). If that machine is back and this stays, the mount has to be made again: $t. $waits"
    else BAD_MOUNT=''; ok "$name: $place, mounted now from $from; at the last run: ${said:-nothing known yet}"; fi
  elif [ "$name" != here ]; then note "$name: $place, $([ "$T_CRYPT" = encrypted ] && echo encrypted || echo 'not encrypted'), ${said:-nothing known yet}"
  else note "here: $place, ${said:-nothing known yet}"; fi
  ! holds || [ "$BAD_MOUNT" = yes ] || note "the backup of $(held_time) lies on this host only; it is copied as soon as $name takes it"
  case "$same" in
    t)
      better=''
      while IFS= read -r t; do [ "$(fact "$t" same_disk)" != f ] || ! usable "$t" || better=$t; done < <(field 1 < "$BACKUPS/targets")
      if [ -n "$better" ]; then bad "$name is on the disk of the database: no help when that disk or this machine is lost. Use $better"
      else note "$name is on the disk of the database: no help when that disk or this machine is lost. Add a destination: remote.sh backup target"; fi ;;
    -) unknown "whether $name is on the disk of the database cannot be seen" ;;
  esac
  if [ "$T_CRYPT" = encrypted ] && [ "$name" != here ]; then
    if [ -z "$RECIPIENT" ]; then bad "$name was set up for encrypted backups, and BACKUP_AGE_RECIPIENT is empty: it takes none"
    elif [ "$RECIPIENT" != "$T_TO" ]; then bad "$name is encrypted to another key than the one confirmed: remote.sh backup target $name"; fi
  elif [ -z "$RECIPIENT" ]; then note "not encrypted: .env and secrets/ are not in the backup. Keep them in your password manager"; fi
  [ "$links" != f ] || note "hard links do not work at $name: every backup takes its full size"
  while IFS= read -r g; do [ -z "$g" ] || bad "$g at $name is damaged and cannot be repaired. It does not count"; done < <(lines_of "$name" | awk -F '\t' '$9 == "t" { print $2 }')
  days=$(journal | awk -F '\t' -v name="$name" -v from="$(($(now) - MONTH))" '$4 == name && $6 >= from && $10 + 0 > 0' | wc -l)
  [ "$days" -lt 2 ] || bad "$name: damaged files were repaired on $days nights in the last 30 days: have its disk looked at"
  said=$(missing "$name")
  [ -z "$said" ] || bad "missing at $name, and nobody dropped them: $(count_of "$said" backup), the newest $(tail -n 1 <<< "$said")"
  while IFS= read -r g; do [ -z "$g" ] || note "$g at $name is not one of ours and was left alone"; done < <(cat "$FACTS/$name.strange" 2>/dev/null)
}

# --- destinations, step by step: remote.sh asks between the steps ---

NAME_RULE='^[a-z0-9][a-z0-9-]{0,30}$'
targets() {
  local t used
  begin
  used=$CHOSEN
  while IFS= read -r t; do
    load_target "$t"
    printf '%s %-12s %s%s%s%s\n' "$([ "$t" = "$used" ] && echo '*' || echo ' ')" "$t" "$T_PLACE" "$([ -z "$T_MOUNT" ] || echo ", on $(field 3 <<< "$T_MOUNT")")" \
      "$([ "$t" = here ] || { [ "$T_CRYPT" = encrypted ] && echo ', encrypted' || echo ', not encrypted'; })" "$([ "$T_USE" = use ] || echo ', for restoring only')"
  done < <(field 1 < "$BACKUPS/targets")
  echo "* is in use. Which one is used is set on the page; here you add one: remote.sh backup target <name> <folder>"
}
new_target() { # name, place, port, adopt or nothing, limited or open: the line, not saved yet
  local name=$1 place=$2 port=${3:-22} kind=folder limit=- mount=''
  [[ $name =~ $NAME_RULE ]] || die "A destination's name is small letters, digits and -: $name"
  [ "$name" != here ] || die "'here' is this host's own folder. Take another name."
  [ -z "$(target_line "$name")" ] || die "There is a destination $name already. To take another place: remote.sh backup target $name --remove first."
  [[ ${place#*:} =~ ^/[A-Za-z0-9._/-]+$ && $place != *..* && $place != *//* ]] || die "A folder's name is / and letters, digits, . _ - only: $place"
  place=${place%/}
  if [[ $place == *:* ]]; then
    kind=ssh limit=${5:-open}
    [[ ${place%%:*} =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ && $port =~ ^[0-9]{1,5}$ ]] || die "Another machine is written <user>@<machine>:<folder>: $place"
  else
    port=-
    said=$(mount_missing "$place"); [ -z "$said" ] || die "$said is not mounted now. Nothing was made. Try again when it is there."
    mount=$(mount_of "$place")
    if over_network "$(field 2 <<< "$mount")"; then
      echo "$(field 1 <<< "$mount") is a network mount ($(field 2 <<< "$mount")) of $(field 3 <<< "$mount"): what lies there is on that machine."
    else
      mount=''
      case "$place/" in "$DIR"/*) die "$place is the hub's own folder." ;; esac
    fi
  fi
  CANDIDATE=$(line "$name" "$kind" "$place" "$port" "$limit" plain - "$([ -z "${4:-}" ] && echo use || echo read)" - "$(date +%F)" "$(if [ -n "$mount" ]; then echo "$mount"; else line - - -; fi)")
}
try_target() { # name place port adopt limited: makes it, looks at it, and says what it found. Nothing is chosen yet
  local name=$1 adopt=${4:-} marker need rights options
  begin "backup target"
  if [ -n "${2:-}" ]; then new_target "$@"; load_target ''
  else load_target "$name" || die "No destination $name on this host. To add one: remote.sh backup target $name <folder>"; fi
  if [ -n "${2:-}" ]; then
    if [ -z "$adopt" ]; then
      # On a mount the folder is made from inside it. pwd -P of a local one: no link leads elsewhere later.
      if ! there 60 init "$T_ID"; then
        case "$(get problem)" in
          other_hub) die "$T_FOLDER has the backups of another hub. To restore from them: add --adopt" ;;
          not_empty) die "$T_FOLDER is not empty and is none of ours. Name an empty or a new folder." ;;
          cannot_make | cannot_write) die "$T_FOLDER cannot be made or written: $(tail -n 1 "$O" | clean)" ;;
          *) die "$T_NAME: $(tail -n 1 "$O" | clean)" ;;
        esac
      fi
      if [ "$T_KIND" = folder ] && [ -z "$T_MOUNT" ]; then T_PLACE=$(cd "$T_PLACE" && pwd -P); fi
    else
      there 60 hello none || die "$T_NAME: $(tail -n 1 "$O" | clean)"
      marker=$(get marker | head -n 1)
      [[ $marker =~ ^[A-Za-z0-9-]+$ ]] || die "$T_FOLDER has no backups of a hub."
      T_ID=$marker T_HUB=$marker
      [ "$marker" != "$HUB_ID" ] || { T_HUB=- T_USE=use; echo "These are this hub's own backups."; }
      [ "$marker" != "old-$HUB_ID" ] || echo "These are this hub's own, of the time before its new name."
    fi
    CANDIDATE=$(target_text)
  fi
  if ! look_there; then
    if [ "$AWAY" = no_mark ] && [ -z "${2:-}" ] && [ -n "$(stored_there "$(get newest)")" ]; then
      echo "$T_PLACE has lost its mark .anser-backup, by which a run knows the folder. Its newest backup is $(get newest), and this hub stored that."
      echo "confirm=mark"
      return
    fi
    [ -z "${2:-}" ] || rm -f "$FACTS/$name"
    bad "$T_NAME: $AWAY: $(tail -n 1 "$O" | clean)"; return 1
  fi
  rights=$(fact "$T_NAME" rights)
  if [ "$T_USE" = read ]; then
    ok "$T_FOLDER has the backups of another hub. They are for restoring only: nothing is written or dropped there"
    list_there; show_generations "$T_NAME"
  else
    ok "$T_FOLDER is ours and can be written"
    case "$LINKS" in yes) ok "hard links: what has not changed takes no extra room" ;; *) note "no hard links there: every backup takes its full size" ;; esac
    case "$(fact "$T_NAME" same_disk)" in
      f) if [ -n "$T_MOUNT" ] || [ "$T_KIND" = ssh ]; then ok "another machine than this one"; else ok "another disk than the database's"; fi ;;
      t) note "on the disk of the database: no help when that disk or this machine is lost" ;;
      *) unknown "whether it is on the disk of the database cannot be seen" ;;
    esac
    if [ -n "$T_MOUNT" ]; then
      if [ "$(fact "$T_NAME" reread)" = yes ]; then ok "a check reads again from there, not from the memory of this machine"
      else note "a check may read this machine's memory of the files, not the files there"; fi
    fi
    need=$(query 'select pg_database_size(current_database())' 2>/dev/null)
    if [ -n "$FREE_KB" ]; then ok "$(size $((FREE_KB * 1024))) free$([ -z "$need" ] || echo ", at most $(size "$need") needed for the first backup")"
    else unknown "how much is free there cannot be seen"; fi
    if [ -n "$T_MOUNT" ]; then
      options=$(awk -v at="$(field 1 <<< "$T_MOUNT")" '$5 == at { print $NF }' /proc/self/mountinfo | tail -n 1)
      if [[ ,$options, == *,allow_other,* && ,$options, != *,default_permissions,* ]]; then
        note "this mount asks for no rights: every account of this host can read, change and delete what lies there, private chats"
        note "  included. So can whoever has that account on the other machine, its administrators, and every other computer that mounts it"
      fi
    elif [ "$T_KIND" = folder ] && [[ $rights != -rw------- ]]; then note "files there get the rights ${rights:1}: others can read them"
    elif [ "$T_KIND" = ssh ]; then
      if [ "$T_LIMIT" = limited ]; then ok "the key can do nothing else there"; else note "the key is not limited there: it opens a shell as ${T_LOGIN%@*}"; fi
    fi
    if [ -z "$RECIPIENT" ]; then note "not encrypted: .env and secrets/ are not in the backup. Keep them in your password manager"
    else ok "encrypted to $(short_key "$RECIPIENT"), with .env and secrets/ in it"; fi
    [ "$T_NAME" = "$CHOSEN" ] || [ -z "$(lines_of here)" ] || note "the backups on this host itself (here: $(lines_of here | wc -l)) are removed 30 days after the switch"
  fi
  [ -z "${2:-}" ] || echo "$CANDIDATE" > "$BACKUPS/targets.new"
  if [ -z "${2:-}" ] && [ "$T_USE" = use ] && { [ "$T_CRYPT" = encrypted ] || [ -n "$RECIPIENT" ]; } && [ "$RECIPIENT" != "$T_TO" ]; then echo "confirm=recipient"; fi
}
set_choice() { # name: as the page would. The other values stay
  [ "$TABLES" = yes ] || { echo "The database does not answer: choose $1 on the page when the site runs."; return 1; }
  [ "$(hub restored "line=$(awk -F '\t' -v OFS='\t' -v to="$1" -v at="$(date -u +%FT%TZ)" '{ $8 = to; $9 = $10 = "-"; $11 = at; $12 = "t"; print }' <<< "$LINE")" \
    "targets=$(awk -F '\t' '$8 == "use" { print $1 }' "$BACKUPS/targets")" 2> "$O" | field 1)" = host ] || { echo "The database did not take it: $(tail -n 1 "$O" | clean)"; return 1; }
  echo "Backups go to $1 from now on."
  read_settings; [ "$CHOSEN" != "$1" ] || line "$1" "$(now)" > "$BACKUPS/in-use"
  seen
}
add_target() { # after a yes: what "try" found becomes a destination, and the one in use
  local said
  begin "backup target"
  said=$(cat "$BACKUPS/targets.new" 2>/dev/null); rm -f "$BACKUPS/targets.new"
  [ "$(field 1 <<< "$said")" = "$1" ] || die "Nothing to add under the name $1. Begin again."
  CANDIDATE=$said; load_target ''
  if [ "$T_USE" = use ] && [ -n "$RECIPIENT" ]; then T_CRYPT=encrypted T_TO=$RECIPIENT; fi
  save_target "$(target_text)"
  log "destination $1 added: $T_PLACE$([ "$T_USE" = use ] || echo ', for restoring only')"
  # One of this name was here before: what the journal knows of that is not missing at this one.
  if there 1800 hello "$T_ID" && list_there; then missing "$1" >> "$FACTS/$1.gone"; fi
  if [ "$T_USE" = use ]; then set_choice "$1"; else seen; echo "$1 is attached. remote.sh backup list $1; to restore: remote.sh restore <generation> --from $1"; fi
}
undo_target() { # name [place port]. After a no: a folder that "try" made goes again when nothing else is in it
  local said
  [[ $1 =~ $NAME_RULE ]] || return 0
  begin "backup target"
  said=$(cat "$BACKUPS/targets.new" 2>/dev/null)
  rm -f "$BACKUPS/targets.new" "$BACKUPS/known_hosts.new"
  [ -z "$(target_line "$1")" ] || return 0
  rm -f "$BACKUPS/keys/${1:?}" "$BACKUPS/keys/${1:?}.pub" "$FACTS/${1:?}" "$FACTS/${1:?}".*
  case "${2:-}" in *:*) forget_machine "${2%%:*}" "${3:-22}" ;; esac
  [ -n "$said" ] || return 0
  CANDIDATE=$said; load_target ''
  [ "$T_KIND" != folder ] || [ "$T_USE" != use ] || {
    # shellcheck disable=SC2016
    local undo='cd -P -- "$1" && [ -z "$(ls -A | grep -vx .anser-backup)" ] && rm -f .anser-backup && cd / && rmdir -- "$1"'
    if [ -n "$T_MOUNT" ]; then on_mount 60 "$T_PLACE" "$O" sh -c "$undo" - "$T_PLACE"; else sh -c "$undo" - "$T_PLACE" > /dev/null 2>&1; fi; }
}
stored_there() { # generation: the sum and the seal that this hub noted when it stored it at the loaded destination
  journal | awk -F '\t' -v name="$T_NAME" -v g="$1" '$4 == name && $5 == g && $2 != "test" && $14 != "-" { print $14, $15 }' | tail -n 1
}
mark_again() { # name. The destination itself holds the newest backup there against what this hub noted
  local g sum seal
  begin "backup target"
  load_target "$1" || die "No destination $1."
  ! look_there || { echo "$1 has its mark."; return; }
  [ "$AWAY" = no_mark ] || die "$1: $(tail -n 1 "$O" | clean)"
  g=$(get newest); read -r sum seal < <(stored_there "$g")
  [ -n "${seal:-}" ] || die "$g at $1 is not known here: OPERATIONS.md, 'When a backup fails'."
  there 600 init "$T_ID" again "$g" "$sum" "$seal" || die "The mark was not written: $(tail -n 1 "$O" | clean)"
  log "destination $1: its mark was written again"
}
confirm_target() { # name: this recipient, or none, is what you want for it
  begin "backup target"
  load_target "$1" || die "No destination $1."
  if [ -n "$RECIPIENT" ]; then T_CRYPT=encrypted T_TO=$RECIPIENT; else T_CRYPT=plain T_TO=-; fi
  save_target "$(target_text)"; log "destination $1: $([ -n "$RECIPIENT" ] && echo "encrypted to $(short_key "$RECIPIENT")" || echo 'not encrypted') from now on"; seen
}
forget_machine() { # login, port: its host key, unless another destination is there
  [ -n "$(awk -F '\t' -v at="@${1#*@}:" -v port="$2" '$2 == "ssh" && index($3, at) && $4 == port' "$BACKUPS/targets")" ] ||
    ssh-keygen -q -R "$(known_name "$1" "$2")" -f "$BACKUPS/known_hosts" > /dev/null 2>&1
  rm -f "$BACKUPS/known_hosts.old"
}
remove_target() {
  begin "backup target"
  load_target "$1" || die "No destination $1 on this host."
  [ "$1" != here ] || die "'here' stays."
  [ "$1" != "$CHOSEN" ] || die "$1 is in use. Choose another one on the page first."
  awk -F '\t' -v name="$1" '$1 != name' "$BACKUPS/targets" > "$BACKUPS/targets.part" && mv "$BACKUPS/targets.part" "$BACKUPS/targets"
  rm -f "$BACKUPS/keys/${1:?}" "$BACKUPS/keys/${1:?}.pub" "$FACTS/${1:?}" "$FACTS/${1:?}".*
  [ "$T_KIND" != ssh ] || forget_machine "$T_LOGIN" "$T_PORT"
  log "destination $1 removed; its backups stay at $T_PLACE"
  seen
}
take_over() { # name [--yes]: another hub's backups become ours; from then on the old hub is refused there
  local over kept
  begin "backup target"
  load_target "$1" || die "No destination $1 on this host."
  [ "$T_USE" = read ] || die "$1 is ours already."
  look_there || die "$1: $(tail -n 1 "$O" | clean)"
  list_there
  kept=$(lines_of "$1" | awk -F '\t' '$4 == "scheduled" && $9 == "f"' | wc -l) over=$((kept - KEEP))
  if [ "${2:-}" != --yes ]; then
    echo "At $T_PLACE:"; show_generations "$1"
    echo "This hub keeps $KEEP scheduled ones, and $BY_HAND_KEPT made by hand. $(if [ "$over" -gt 0 ]; then echo "After the next good backup the oldest go, up to $over of them; the last one of each of the 5 most recent days stays."; else echo "None of these would go now."; fi)"
    echo "The hub that made them can no longer write there."
    return
  fi
  if ! there 60 init "$HUB_ID" adopt; then
    [ "$(get problem)" != refused ] || { echo "too_young=$T_PLACE $T_PORT $HUB_ID"; die "The key for $1 may not do that."; }
    die "$1: $(tail -n 1 "$O" | clean)"
  fi
  taken_over
}
taken_over() { # the marker there is ours now
  T_USE=use T_HUB=- T_ID=$HUB_ID
  facts "$T_NAME" "last=$(lines_of "$T_NAME" | field 2 | cut -c1-6 | sort | tail -n 1 | sed 's/^0*//')"
  if [ -n "$RECIPIENT" ]; then T_CRYPT=encrypted T_TO=$RECIPIENT; fi
  save_target "$(target_text)"
  log "destination $T_NAME taken over from another hub"
  set_choice "$T_NAME"
}
# Another machine: its host key, and a key for us.
scan() { # name place port: prints the fingerprint a person has to compare
  local login=${2%%:*} port=${3:-22} type said
  begin "backup target"
  new_target "$1" "$2" "$port"
  for type in ed25519 ecdsa rsa; do
    said=$(ssh-keyscan -T 10 -p "$port" -t "$type" "${login#*@}" 2>/dev/null | grep -v '^#' | head -n 1)
    [ -z "$said" ] || break
  done
  [ -n "$said" ] || die "${login#*@} does not answer on port $port."
  mkdir -p "$BACKUPS/keys"
  echo "$said" > "$BACKUPS/known_hosts.new"
  echo "fingerprint=$(ssh-keygen -lf "$BACKUPS/known_hosts.new" | awk '{ print $2, $NF }')"
}
trust() { # after a yes: that host key
  begin "backup target"
  [ -s "$BACKUPS/known_hosts.new" ] || die "Begin again."
  cat "$BACKUPS/known_hosts" "$BACKUPS/known_hosts.new" 2>/dev/null | sort -u > "$BACKUPS/known_hosts.part" # the first time there is only the new one
  mv "$BACKUPS/known_hosts.part" "$BACKUPS/known_hosts"; rm -f "$BACKUPS/known_hosts.new"
}
make_key() { # name [given]: a pair made here, or the file that was sent to keys/<name>.new
  local key=$BACKUPS/keys/$1
  [[ $1 =~ $NAME_RULE ]] && [ -z "$(target_line "$1")" ] || die "$1 is no name for a new destination."
  begin "backup target"
  mkdir -p "$BACKUPS/keys"
  if [ "${2:-}" = given ]; then
    chmod 600 "$key" 2>/dev/null
    grep -q 'PRIVATE KEY' "$key" 2>/dev/null || { rm -f "$key"; die "That file is no private key."; }
    ssh-keygen -y -P '' -f "$key" > "$key.pub" 2>/dev/null || { rm -f "$key" "$key.pub"; die "That key has a passphrase, or is damaged. Nobody is there at night to type one: give a key without, or let this host make one."; }
  else
    rm -f "$key" "$key.pub"
    ssh-keygen -q -t ed25519 -N '' -C 'anser backup' -f "$key" || die "No key could be made."
  fi
  echo "public=$(head -n 1 "$key.pub")"
}
script_there() { # name: what remote.sh needs to put the script or the key's line there again; the limited key cannot
  begin; load_target "$1" && [ "$T_LIMIT" = limited ] && look_there
  { [ "$AWAY" = key_refused ] || { [ "$AWAY" = tool_missing ] && [ "$(fact "$1" version)" != "$TARGET_VERSION" ]; }; } && echo "login=$T_LOGIN|$T_PORT|$T_FOLDER|$(head -n 1 "$BACKUPS/keys/$1.pub")"
}

main_backup() {
  local command=${1:-now}
  [ $# = 0 ] || shift
  case "$command" in
    tick | nightly) tick ;;
    now) by_hand ;;
    list) list "$@" ;;
    drop) drop "$@" ;;
    dropped) begin "backup drop"; choose; dropped "$@" ;;
    test) test_restore "$@" ;;
    status) backup_status ;;
    fetch) fetch "$@" ;;
    forget) forget ;;
    join) join_there ;;
    restored) restored "$@" ;;
    targets) targets ;;
    try) try_target "$@" ;;
    add) add_target "$@" ;;
    undo) undo_target "$@" ;;
    confirm) confirm_target "$@" ;;
    mark) mark_again "$@" ;;
    remove) remove_target "$@" ;;
    take-over) take_over "$@" ;;
    taken-over) begin "backup target"; load_target "$1" && look_there; list_there; taken_over ;;
    scan) scan "$@" ;;
    trust) trust ;;
    key) make_key "$@" ;;
    script) script_there "$@" ;;
    *) die "usage: backup.sh tick | now | list | target | drop | test | status" ;;
  esac
}
use_release "$(cat "$HERE/../VERSION")"
if ! (return 0 2>/dev/null); then main_backup "$@" < /dev/null; exit; fi
