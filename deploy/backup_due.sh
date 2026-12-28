#!/bin/bash
# When a backup is due. planned <last|next> <now> <every> <n> <HH:MM>: the last planned moment that is not after now, or
# the first one after it, as seconds since 1970. every: hours (n: 1 2 3 4 6 8 12), day, week (n: 1 Monday .. 7), month
# (n: 1..31; a shorter month's last day). Times are those of this machine's time zone.
on_day() { # YYYY-MM-DD HH:MM; an hour that a clock change leaves out becomes the one after it
  date -d "$1 $2" +%s 2>/dev/null || echo $(($(date -d "$1 00:00" +%s) + 10#${2%:*} * 3600 + 10#${2#*:} * 60))
}
# Counted from noon in seconds: no clock change moves noon to another day, and GNU date reads "12:00 -1 day" as a time zone.
day_from() { date -d "@$(($(date -d "$1 12:00" +%s) + $2 * 86400))" +%F; } # YYYY-MM-DD, days
planned() {
  local which=$1 now=$2 every=$3 n=$4 at=$5 day step months month last t found=()
  day=$(date -d "@$now" +%F)
  case "$every" in
    hours)
      t=$(on_day "$day" "$at")
      while [ "$t" -gt "$now" ]; do t=$((t - n * 3600)); done
      while [ $((t + n * 3600)) -le "$now" ]; do t=$((t + n * 3600)); done
      [ "$which" = last ] || t=$((t + n * 3600))
      echo "$t"
      return ;;
    day) for step in -1 0 1; do found+=("$(on_day "$(day_from "$day" "$step")" "$at")"); done ;;
    week) for step in -7 0 7; do found+=("$(on_day "$(day_from "$day" $((step + n - $(date -d "@$now" +%u))))" "$at")"); done ;;
    month)
      for step in -1 0 1; do
        months=$((10#$(date -d "@$now" +%Y) * 12 + 10#$(date -d "@$now" +%m) - 1 + step))
        month=$(printf '%d-%02d' $((months / 12)) $((months % 12 + 1)))
        last=$(date -d "$(printf '%d-%02d' $(((months + 1) / 12)) $(((months + 1) % 12 + 1)))-01 12:00" +%s)
        last=$(date -d "@$((last - 86400))" +%d)
        found+=("$(on_day "$month-$(printf %02d $((n < 10#$last ? n : 10#$last)))" "$at")")
      done ;;
  esac
  last=
  for t in "${found[@]}"; do
    if [ "$t" -gt "$now" ]; then
      [ "$which" = last ] || last=$t
      break
    fi
    last=$t
  done
  echo "$last"
}
# A time that lies ahead was noted by a clock that was wrong: it counts for nothing, or no run would be due until then.
counts() { [[ ${1:-} =~ ^[0-9]+$ ]] && [ "$1" -le $(($2 + 300)) ]; } # seconds since 1970, now
# due <now> <every> <n> <HH:MM>, on standard input "<start> <good|bad|away>" of scheduled runs, in any order: is one to start?
# Yes when no good one started since the last planned moment; after a failure again 30 and 60 minutes after the first try.
# away: the destination did not answer before anything was done. That uses up no try: a machine that is switched on in the
# afternoon, or a mount that comes late, gets its backup then. It is looked at again every 10 minutes.
due() {
  local now=$1 since at how first='' tries=0 away=0
  since=$(planned last "$@")
  while read -r at how; do
    counts "$at" "$now" && [ "$at" -ge "$since" ] || continue
    [ "$how" != good ] || return 1
    if [ "$how" = away ]; then [ "$at" -le "$away" ] || away=$at; continue; fi
    tries=$((tries + 1))
    [ -n "$first" ] && [ "$first" -le "$at" ] || first=$at
  done
  [ "$away" = 0 ] || [ "$now" -ge $((away + 600)) ] || return 1
  [ "$tries" = 0 ] || { [ "$tries" -lt 3 ] && [ "$now" -ge $((first + tries * 1800)) ]; }
}
