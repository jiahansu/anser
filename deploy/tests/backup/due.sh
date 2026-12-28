. /deploy/backup_due.sh; export TZ=Asia/Taipei; bad=0; e() { date -d "$1" +%s; }
t() { # what, want, now, every, n, at, runs as "time|good" ...
  local what=$1 want=$2 now; now=$(e "$3"); local a=("$now" "$4" "$5" "$6") r have; shift 6
  have=$(for r in "$@"; do echo "$(e "${r%|*}") ${r#*|}"; done | { if due "${a[@]}"; then echo due; else echo no; fi; })
  [ "$have" = "$want" ] && echo "ok   $what" || { echo "BAD  $what: $have"; bad=1; }; }
D='day 0 03:30'
t "never ran" due '2026-12-27 12:00' $D
t "ran today" no '2026-12-27 12:00' $D '2026-12-27 03:30:05|good'
t "the machine was off for days" due '2026-12-27 12:00' $D '2026-12-20 03:30:05|good'
t "failed 29 minutes ago" no '2026-12-27 03:59' $D '2026-12-26 03:30|good' '2026-12-27 03:30:05|bad'
t "failed 31 minutes ago" due '2026-12-27 04:01' $D '2026-12-26 03:30|good' '2026-12-27 03:30:05|bad'
t "failed twice, 59 minutes" no '2026-12-27 04:29' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|bad'
t "failed twice, 61 minutes" due '2026-12-27 04:31' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|bad'
t "failed three times" no '2026-12-27 20:00' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|bad' '2026-12-27 04:31|bad'
t "the next day again" due '2026-12-28 03:31' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|bad' '2026-12-27 04:31|bad'
t "a good run noted a year ahead, two days later" due '2026-12-29 12:00' $D '2027-12-27 03:30:05|good'
t "and after a good one again" no '2026-12-29 12:01' $D '2027-12-27 03:30:05|good' '2026-12-29 12:00|good'
t "failures noted a year ahead do not use up the tries" due '2026-12-29 12:00' $D '2027-12-27 03:30|bad' '2027-12-27 04:00|bad' '2027-12-27 04:30|bad'
t "the clock went back by ten minutes after a run" due '2026-12-27 03:31' $D '2026-12-27 03:41|good'
t "by three minutes" no '2026-12-27 03:38' $D '2026-12-27 03:41|good'
t "every hour, failed once, the next hour" due '2026-12-27 05:00' hours 1 03:00 '2026-12-27 04:00|bad' '2026-12-27 04:30|bad'
t "away 9 minutes ago" no '2026-12-27 03:39' $D '2026-12-26 03:30|good' '2026-12-27 03:30:05|away'
t "away 11 minutes ago" due '2026-12-27 03:41' $D '2026-12-26 03:30|good' '2026-12-27 03:30:05|away'
t "away since the night, back in the afternoon" due '2026-12-27 15:00' $D '2026-12-26 03:30|good' '2026-12-27 03:30:05|away' '2026-12-27 03:41|away' '2026-12-27 03:52|away' '2026-12-27 14:49|away'
t "cut off in the copy, then away, then back" due '2026-12-27 06:00' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|away' '2026-12-27 05:49|away'
t "three real failures stay three, away or not" no '2026-12-27 20:00' $D '2026-12-27 03:30:05|bad' '2026-12-27 04:01|bad' '2026-12-27 04:31|bad' '2026-12-27 05:00|away'
t "away, then good" no '2026-12-27 15:10' $D '2026-12-27 14:49|away' '2026-12-27 15:00|good'
# Is the stage on this host the backup of the last planned time? Then it is copied, and no new dump made.
STAGE=$(mktemp -d); eval "$(sed -n '/^stage_stamp()/,$p' /deploy/backup_stage.sh)"
w() { # what, want, stamp or nothing, now, every, n, at
  local have=no p; rm -f $STAGE/*; [ -z "$3" ] || { echo seal > $STAGE/SEAL; echo "stamp=$3" > $STAGE/MANIFEST; }; p=$(planned last "$(e "$4")" "$5" "$6" "$7"); ! stage_waits "$p" "$(e "$4")" || have=waits
  [ "$have" = "$2" ] && echo "ok   $1" || { echo "BAD  $1: $have"; bad=1; }; }
w "made at the planned time, the mount back in the afternoon" waits 20261227-033005 '2026-12-27 15:00' $D
w "the next night it is an old one" no 20261227-033005 '2026-12-28 03:30:10' $D
w "every 6 hours: the one before does not count" no 20261227-033005 '2026-12-27 09:31' hours 6 03:30
w "from a clock that ran a day ahead" no 20261228-033005 '2026-12-27 15:00' $D
w "none" no '' '2026-12-27 15:00' $D
echo "stamp=20261227-033005" > $STAGE/MANIFEST; rm -f $STAGE/SEAL; stage_waits 0 "$(e '2026-12-27 15:00')" && { echo "BAD  one that was cut off"; bad=1; } || echo "ok   one that was cut off, without a seal"
exit $bad
