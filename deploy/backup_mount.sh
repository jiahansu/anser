#!/bin/bash
# A destination that is a folder on a network mount (sshfs, NFS, SMB). A part of backup.sh; bash 4, GNU tools.
# The rule: a process that touches a mount whose other end is silent may wait for ever, and no signal ends it. So backup.sh
# itself never names a path on it, not in a test, not in df: it reads the kernel's list of mounts, and everything else is
# done by a process that can be left behind. At most one run's are: they hold .mount.lock.<number of the mount> for as long as
# they hang. A folder that is mounted anew has another number, so what hangs on the old mount keeps nobody from the new one.
# Needs from backup.sh: BACKUPS, and HELD, an array with the numbers of the locks it holds itself (.backup.lock, .lock).
SILENT=${SILENT:-120} # seconds without an answer: more than ssh needs to notice that a line is dead (15 x 3)

# The mount a folder lies on, as "number <tab> mount point <tab> type <tab> source". Asks no file system. The number is the
# kernel's own; it is not given to another mount while anything still hangs on this one.
mount_line() { # folder, without .. and links
  awk -v want="$1" '{
    at = $5; gsub(/\\040/, " ", at); for (i = 7; $i != "-"; i++);
    if ((at == "/" || at == want || index(want, at "/") == 1) && length(at) >= most) { most = length(at); said = $1 "\t" at "\t" $(i + 1) "\t" $(i + 2) }
  } END { print said }' /proc/self/mountinfo
}
mount_of() { mount_line "$1" | cut -f 2-; } # what stands in "targets": the number is another one after each boot
mount_number() { mount_line "$1" | cut -f 1; }
over_network() { case "$1" in fuse.* | nfs | nfs4 | cifs | smb3 | ceph | 9p | afs) ;; *) return 1 ;; esac; } # type
# At set-up: is a mount planned here (/etc/fstab, or a unit of systemd) that is not there now? Then the folder would be made
# on the disk below. Prints the mount point.
mount_missing() { # folder [other places of the two lists]
  local at best=''
  while read -r at; do
    at=${at//\\040/ }; at=${at%/}
    case "$1" in "$at" | "$at"/*) [ "${#at}" -le "${#best}" ] || best=$at ;; esac
  done < <(awk '$1 !~ /^#/ && $2 ~ /^\/./ { print $2 }' "${2:-/etc/fstab}" 2>/dev/null; sed -n 's/^Where= *//p' "${3:-/etc/systemd/system}"/*.mount 2>/dev/null)
  [ -n "$best" ] && [ "$(mount_of "$1" | cut -f1)" != "$best" ] && echo "$best"
}
# Is what was there at set-up there now? Without it a run would write to the disk below the mount point.
mount_there() { [ "$(mount_of "$1")" = "$2" ]; } # folder, what mount_of said at set-up

# Does it still hang from before? Then nobody goes there again until it is through, or until the folder is mounted anew.
mount_hangs() { local l; l=$BACKUPS/.mount.lock.$(mount_number "$1"); [ -e "$l" ] && ! flock -n "$l" true; } # folder
# on_mount <most seconds> <folder on the mount> <file for its output> <command> ...
# backup.sh calls leave_mount in its trap for TERM and at its end: what was started here is in sessions of its own.
# The command's own status; 75: an earlier one still hangs, nothing was started; 124: no answer, or it took too long.
# While the command works, a name that nobody ever asked for is asked for every 10 seconds: only that tells a slow copy from
# a dead mount. Every 5 seconds, and before an answer counts: is it still the same mount? When it was taken away (umount -l),
# the disk below answers "No such file", and that is no sign of life. The output goes into a file, never through a pipe or
# $(...): those wait for a process that hangs.
on_mount() {
  local most=$1 folder=$2 out=$3 lock pid pulse='' now heard asked begun looked number each code=0 why=''; shift 3
  number=$(mount_number "$folder")
  for each in "$BACKUPS"/.mount.lock.*; do # of mounts that are gone, when nothing hangs on them any more
    [ "$each" = "$BACKUPS/.mount.lock.$number" ] || [ ! -e "$each" ] || flock -n "$each" rm -f "$each"
  done
  exec {lock}>> "$BACKUPS/.mount.lock.$number"
  flock -n "$lock" || { exec {lock}>&-; echo "an earlier look at $folder still hangs" > "$out"; return 75; }
  now=$(uptime_now) heard=$now asked=$now begun=$now looked=$now
  let_go "$@" > "$out" 2>&1 < /dev/null & pid=$!
  ON_MOUNT=("$pid")
  while kill -0 "$pid" 2>/dev/null; do
    now=$(uptime_now)
    if [ $((now - looked)) -ge 5 ] || { [ -n "$pulse" ] && ! kill -0 "$pulse" 2>/dev/null; }; then
      looked=$now
      [ "$(mount_number "$folder")" = "$number" ] || { code=124 why="the mount of $folder was taken away or made anew"; break; }
    fi
    if [ -n "$pulse" ] && ! kill -0 "$pulse" 2>/dev/null; then
      if wait "$pulse"; then heard=$now; fi
      pulse=''
    fi
    if [ -z "$pulse" ] && [ $((now - asked)) -ge 10 ]; then
      # shellcheck disable=SC2016
      let_go bash -c 'case "$(LC_ALL=C stat "$1" 2>&1)" in *"No such file"*) ;; *) exit 1 ;; esac' - "$folder/.nobody-$$-$now" > /dev/null 2>&1 < /dev/null & pulse=$!
      ON_MOUNT=("$pid" "$pulse")
      asked=$now
    fi
    if [ $((now - heard)) -ge "$SILENT" ] || [ $((now - begun)) -ge "$most" ]; then
      code=124 why="no answer from $folder for $((now - heard)) s"; break
    fi
    sleep 0.2
  done
  [ "$code" = 124 ] || wait "$pid" || code=$?
  leave_mount
  # The last line, after what the ended commands said: it goes into the journal.
  [ -z "$why" ] || echo "$why, after $((now - begun)) s in all" >> "$out"
  # Only our own hold: a process that hangs keeps its copy, and with it the lock.
  exec {lock}>&-
  return "$code"
}
uptime_now() { local up; read -r up _ < /proc/uptime; echo "${up%.*}"; } # a clock that is set does not touch it
let_go() { local fd; for fd in "${HELD[@]}"; do exec {fd}>&-; done; exec setsid "$@"; } # in the background only
ON_MOUNT=()
leave_mount() { local each; for each in "${ON_MOUNT[@]}"; do end_group "$each"; done; ON_MOUNT=(); }
end_group() {
  local n
  kill -TERM -- "-$1" 2>/dev/null || return 0
  for n in 1 2 3 4 5 6 7 8 9 10; do kill -0 -- "-$1" 2>/dev/null || return 0; [ "$n" != 5 ] || kill -KILL -- "-$1" 2>/dev/null; sleep 0.4; done
  disown "$1" 2>/dev/null || true
}
# The copy onto the mount, given to on_mount as: bash -c "$INTO" - <folder> <rsync's options> <stage>/
# It goes into .incoming first and copies to "./": whatever is mounted, renamed or put there as a link afterwards, the files
# land in the folder that "begin afresh" made. No --delete: that folder is empty. -ii: a line "hf" for each link that was
# made; the mount itself shows no counts.
# shellcheck disable=SC2016
# shellcheck disable=SC2034 # for backup.sh
INTO='cd -P -- "$1/.incoming" && [ "$(pwd -P)" = "$1/.incoming" ] || { echo ".incoming is not where it belongs"; exit 9; }
shift; exec rsync -r --checksum --timeout=300 --no-h --stats -ii "$@" ./'
