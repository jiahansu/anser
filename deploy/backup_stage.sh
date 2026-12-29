#!/bin/bash
# The stage: the newest generation as it will lie at the destination. A part of backup.sh; bash 4, GNU tools.
# The rule: SHA256SUMS of a generation is written from notes, and a note is made only of a piece that was proven to be a
# part of the dump. So the sums say "this is the dump", not merely "this is what lay in the stage".
#   stage/       SHA256SUMS, SEAL, MANIFEST, RESTORE.txt, db/, host/
#   stage.made   the notes: first line the form (plain, or age <recipient>), then "<sha256>  db/<file>" for each piece
# MANIFEST holds "stamp=<YYYYmmdd-HHMMSS>", this host's time when the dump began: the generation gets its name from it, also when
# it is copied hours later. A stage that could not be copied waits (stage_waits), and is a whole backup on this host meanwhile.
# Needs from backup.sh: in_db <command>... (docker exec -i into the db container), seal <recipient> (the age container),
# PIECES (backup_pieces.pl as text), KEY, BACKUPS, DBDIR (a folder in the db container that only runs use), HUB (the
# folder with .env and secrets/), SECRET (ANSER_KEY_SECRET).
# shellcheck disable=SC2001,SC2153
STAGE=$BACKUPS/stage NEW=$BACKUPS/stage.new MADE=$BACKUPS/stage.made

all_good() { # folder: every line of its SUMS answers OK, and there is no file more than lines
  local want have
  want=$(($(wc -l < "$1/SUMS"))) have=$(($(find "$1" -type f ! -name SUMS | wc -l)))
  [ "$want" -gt 0 ] && [ "$want" = "$have" ] && [ "$(cd "$1" && sha256sum -c SUMS 2>/dev/null | grep -c ': OK$')" = "$want" ]
}
take_in() { # <recipient or nothing>: a tar with SUMS on standard input; what is good goes to stage.new
  rm -rf "$NEW"; mkdir -p "$NEW"
  if [ -n "$1" ]; then seal "$1" | tar -xf - -C "$NEW"; else tar -xf - -C "$NEW"; fi
  all_good "$NEW" || { echo "what came out of the container is not whole" >&2; return 1; }
}
# Keeps of the stage what has a note and still has its sum; everything else goes, whatever put it there. Prints the names.
stage_keep() { # form
  mkdir -p "$STAGE/db"
  [ "$(head -n 1 "$MADE" 2>/dev/null)" = "$1" ] || { rm -rf "$STAGE"; mkdir -p "$STAGE/db"; printf '%s\n' "$1" > "$MADE"; }
  find "$STAGE" -mindepth 1 -maxdepth 1 ! -name db -exec rm -rf {} +
  (cd "$STAGE" && find db -type f -print0 | xargs -0 -r sha256sum) | LC_ALL=C sort > "$MADE.now"
  tail -n +2 "$MADE" | LC_ALL=C sort -u | LC_ALL=C comm -12 - "$MADE.now" > "$MADE.good"
  LC_ALL=C comm -13 "$MADE.good" "$MADE.now" | cut -c67- | (cd "$STAGE" && xargs -r rm -f)
  { printf '%s\n' "$1"; cat "$MADE.good"; } > "$MADE.part"; mv "$MADE.part" "$MADE"
  sed -E 's|^.{66}db/([0-9a-f]{40})\..*|\1|' "$MADE.good"
}
# .env and secrets/ go into an encrypted stage, by way of the age container only: no readable copy is made, not for a
# moment. Prints their sums. Few and small, so they are sealed anew each time.
seal_host() { # recipient
  local sums
  sums=$(cd "$HUB" && find .env secrets -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) || return 1
  rm -rf "$STAGE/host" "$BACKUPS/stage.host"; mkdir "$BACKUPS/stage.host"
  sed 's|  \.env$|  env|' <<< "$sums" > "$BACKUPS/stage.host/SUMS"
  tar -cf - --transform 's|^\.env$|env|' -C "$BACKUPS/stage.host" SUMS -C "$HUB" .env secrets | take_in "$1" || return 1
  sed 's|  |  host/|' "$NEW/SUMS"
  rm -r "$NEW/SUMS" "$BACKUPS/stage.host"; mv "$NEW" "$STAGE/host"
}
# Sums prove nothing where others can write: whoever changes a file changes them as well. SEAL can be made only with
# ANSER_KEY_SECRET, which the owner keeps: so a new host can still tell whether a generation is as this hub made it.
proof() { # file with sums [, the name the hub had then]
  # shellcheck disable=SC2016
  { printf '%s\n' "$SECRET"; cat "$1"; } | in_db perl -MDigest::SHA=hmac_sha256_hex -e 'chomp(my $key = <STDIN>); local $/; print hmac_sha256_hex("$ARGV[0] backup 1\n" . <STDIN>, $key), "\n"' "${2:-anser}"
}
# The dump of the db container becomes the stage. Any failure: 1, and nothing that looks whole is left.
make_stage() { # recipient or nothing, function that writes MANIFEST and the like into a folder, "all" for a trial restore
  local r=$1 more=$2 all=${3:-} form=plain end=gz have list pieces n
  [ -z "$r" ] || { form="age $r" end=gz.age; }
  have=$(stage_keep "$form") || return 1
  printf '%s\n' "$KEY" "$have" | in_db perl -e "$PIECES" "$DBDIR/dump" "$DBDIR/out" "$all" || return 1
  # The list as it is, to be held against the stage; with encryption it is nowhere else to be read.
  list=$(in_db cat "$DBDIR/out/LIST") || return 1
  [ "$(tail -n 1 <<< "$list")" = "end $(($(wc -l <<< "$list") - 1))" ] || { echo "LIST is cut off" >&2; return 1; }
  in_db tar -cf - -C "$DBDIR/out" --exclude=./old . | take_in "$r" || return 1
  # The note first: a note without its file is a missing piece, a file without a note is thrown away.
  grep -E '  [0-9a-f]{40}\.' "$NEW/SUMS" | sed 's|  |  db/|' >> "$MADE" || true
  find "$NEW" -type f -name '[0-9a-f]*.gz*' -exec mv -t "$STAGE/db" {} +
  pieces=$(awk '$1 != "rows" && $1 != "end" { print $2 }' <<< "$list" | sort -u)
  (cd "$STAGE/db" && ls) | sed "s/\.$end\$//" | LC_ALL=C sort | LC_ALL=C comm -23 - <(LC_ALL=C sort <<< "$pieces") |
    while read -r n; do rm -f "$STAGE/db/$n.$end"; done
  # Every piece of the list is there, once, with a note.
  tail -n +2 "$MADE" | LC_ALL=C sort -u -k2 | awk -v end="$end" 'NR == FNR { want["db/" $1 "." end]; next } $2 in want' <(echo "$pieces") - > "$MADE.sums"
  [ "$(wc -l <<< "$pieces")" = "$(wc -l < "$MADE.sums")" ] && [ "$(wc -l <<< "$pieces")" = "$(find "$STAGE/db" -type f | wc -l)" ] || { echo "a piece of the list is missing" >&2; return 1; }
  # LIST came through take_in as well; MANIFEST and RESTORE.txt stay readable.
  mv "$NEW"/LIST* "$STAGE/db/"
  grep -E '  LIST' "$NEW/SUMS" | sed 's|  |  db/|' >> "$MADE.sums"
  [ -z "$r" ] || seal_host "$r" >> "$MADE.sums" || return 1
  "$more" "$STAGE" "$r" >> "$MADE.sums" || return 1
  LC_ALL=C sort -k2 "$MADE.sums" > "$STAGE/SHA256SUMS.part" && mv "$STAGE/SHA256SUMS.part" "$STAGE/SHA256SUMS"
  [ "$(find "$STAGE" -type f ! -name SHA256SUMS | wc -l)" = "$(wc -l < "$STAGE/SHA256SUMS")" ] || { echo "the stage holds more or less than its list" >&2; return 1; }
  proof "$STAGE/SHA256SUMS" > "$STAGE/SEAL" && [ -s "$STAGE/SEAL" ] || return 1
  rm -rf "$NEW" "$MADE".now "$MADE".good "$MADE".sums
}
# The time of a stage that is complete, as in the name of its generation; nothing otherwise. SEAL is written last, and goes first.
stage_stamp() { [ ! -s "$STAGE/SEAL" ] || sed -n 's/^stamp=\([0-9]\{8\}-[0-9]\{6\}\)$/\1/p' "$STAGE/MANIFEST" 2>/dev/null | head -n 1; }
stage_waits() { # seconds since 1970 of the last planned time, now: was the stage made for it? Then it is copied, and no new dump made
  local s; s=$(stage_stamp); [ -n "$s" ] || return 1
  s=$(date -d "${s:0:4}-${s:4:2}-${s:6:2} ${s:9:2}:${s:11:2}:${s:13:2}" +%s 2>/dev/null) || return 1
  [ "$s" -ge "$1" ] && [ "$s" -le $(($2 + 300)) ]
}
