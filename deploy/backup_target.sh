#!/bin/sh
# Where backups go: the side of the destination. One file, called in three ways:
#   sh backup_target.sh <folder> <verb> ...                      a folder on this machine, also one mounted from another
#   ssh <there> sh -s -- <folder> <verb> ... < this file         another machine, with an ordinary key
#   restrict,command="sh <this file, there> <folder>" ssh-ed25519 ...    in authorized_keys there: the key can do nothing else
# Plain sh, for any Linux or NAS. Needs rsync and sha256sum. Touches nothing outside <folder>, and in it only
# what it made: .anser-backup (whose folder this is), .incoming, .deleting-*, .fix, .bad-<generation> (it is damaged
# and could not be repaired: it counts for nothing), and generations.
# A generation is <number>_<YYYYmmdd-HHMMSS>[_manual]. The number tells the order, not the clock. The time is "stamp" in its
# MANIFEST, which the sums and the seal cover: one that was put under another name gives itself away.
# Works from inside <folder>, with paths that begin there: a mount that goes away meanwhile takes the writes with it,
# and none lands on the disk below its mount point.
# shellcheck disable=SC2012,SC2015,SC2094
set -eu
umask 077
# Sorted alike everywhere, and "OK" and "FAILED" of sha256sum in English.
LC_ALL=C; export LC_ALL
VERSION=4
MARK=.anser-backup
# Of the time under the old name. Such a folder is another hub's here, "old-<its hub>", also this hub's own of then: to restore from.
MARK_BEFORE=.yanshu-backup
NAME='^[0-9]{6}_[0-9]{8}-[0-9]{6}(_manual)?$'
# Neither the page nor whoever holds the key can go below these: see "safe".
DAYS=5 LEAST=5 LEAST_BY_HAND=3
# last=<n>, the last number the hub gave out here: a name further ahead than this is not one of ours.
AHEAD=1000

say() { printf '%s=%s\n' "$1" "$2"; }
no() { printf 'problem=%s\n' "$1"; [ -z "${2:-}" ] || printf 'detail=%s\n' "$2"; exit 9; }
named() { printf '%s\n' "$1" | grep -qE "$NAME"; }

root=${1:-}
[ $# = 0 ] || shift
case "$root" in /*) ;; *) no bad_folder "$root" ;; esac
how=shell
if [ -n "${SSH_ORIGINAL_COMMAND:-}" ] && [ $# = 0 ]; then
  how=receiver
  # Words, never a shell: nothing of what was sent is evaluated.
  case "$SSH_ORIGINAL_COMMAND" in *[!A-Za-z0-9\ ._=,/-]*) no refused ;; esac
  # shellcheck disable=SC2086
  set -- $SSH_ORIGINAL_COMMAND
  if [ "${1:-}" = rsync ] && [ "${2:-}" = --server ]; then
    # What was sent is read, and a command of our own is made of it: into .incoming, or out of one generation. Any word
    # that is not known here, any second path: no. Never on: owner, rights, times, links, --inplace, --append.
    shift 2
    sender='' try='' able='' wait=300 links='' path=''
    link() { case "$1" in ../*) named "${1#../}" || no refused "$1" ;; *) no refused "$1" ;; esac; links="$links $1"; }
    while [ $# -gt 0 ]; do
      case "$1" in
        --sender) sender=1 ;;
        --stats | --delete | --delete-before | --delete-during | --delete-delay | --delete-after) ;;
        --timeout=*) wait=${1#*=}; case "$wait" in '' | *[!0-9]* | ?????*) no refused "$1" ;; esac ;;
        --link-dest) shift; link "${1:-}" ;;
        --link-dest=*) link "${1#*=}" ;;
        --*) no refused "$1" ;;
        # n only try, r recursive, c checksum, v talk; after "e." what the other rsync can do.
        -*e.*)
          [ -z "$able" ] || no refused "$1"
          able=${1#*e.} letters=${1%%e.*}
          case "$letters" in *[!nrcv-]* | -*-*) no refused "$1" ;; esac
          case "$letters" in *r*) ;; *) no refused "$1" ;; esac
          case "$letters" in *n*) try=n ;; esac
          case "$able" in '' | *[!A-Za-z]*) no refused "$1" ;; esac ;;
        .) [ $# = 2 ] || no refused "$*"; path=$2; shift ;;
        *) no refused "$1" ;;
      esac
      shift
    done
    [ -n "$able" ] && [ -n "$path" ] || no refused
    { cd "$root" && { [ -f "$MARK" ] || { [ -n "$sender" ] && [ -f "$MARK_BEFORE" ]; }; }; } || no no_marker
    if [ -n "$sender" ]; then
      named "${path%/}" && [ -d "$path" ] || no refused "$path"
      exec rsync --server --sender "-${try}rce.$able" "--timeout=$wait" . "$path"
    fi
    [ "$path" = .incoming/ ] || no refused "$path"
    set --
    for link in $links; do set -- "$@" --link-dest "$link"; done
    exec rsync --server "-${try}rce.$able" --delete "--timeout=$wait" "$@" . .incoming/
  fi
  [ "${1:-}" = anser-backup ] || no refused
  shift
fi
verb=${1:-hello} id=${2:-} last=''
# last=<n> may stand behind any word but the first two.
for each in "$@"; do
  shift
  case "$each" in last=*) last=${each#last=}; case "$last" in '' | *[!0-9]* | ???????*) no refused "$each" ;; esac ;; *) set -- "$@" "$each" ;; esac
done
[ -z "$last" ] || { last=$(printf '%s' "$last" | sed 's/^0*//'); last=${last:-0}; }
place=$root
if [ "$verb" = init ]; then
  # Taking over another hub's folder is a person's decision there, not one of a key.
  [ "$how" = shell ] || [ "${3:-}" != adopt ] || no refused
  mkdir -p "$root" 2>/dev/null || no cannot_make "$root"
fi
if cd "$root" 2>/dev/null; then root=.; elif [ "$verb" != hello ]; then no no_folder "$place"; fi

names() { for each in "$root"/[0-9]*; do printf '%s\n' "${each##*/}"; done | grep -E "$NAME" | sort; }
number() { echo $((1${1%%_*} - 1000000)); }
# One of ours: a folder and no link, with a MANIFEST, and with a number the hub can have given out. One that has lost its
# MANIFEST is ours when it has its sums and a number that was given out: it is damaged. Whatever else has such a name was put
# there by somebody: it is named (strange), counts for nothing, and nobody touches it.
one_of_ours() {
  [ -d "$root/$1" ] && [ ! -L "$root/$1" ] || return 1
  if [ -f "$root/$1/MANIFEST" ]; then [ -z "$last" ] || [ "$(number "$1")" -le $((last + AHEAD)) ]
  else [ -n "$last" ] && [ "$(number "$1")" -le "$last" ] && [ -f "$root/$1/SHA256SUMS" ]; fi
}
all() { names | while read -r each; do ! one_of_ours "$each" || printf '%s\n' "$each"; done; }
strange() { names | while read -r each; do one_of_ours "$each" || say strange "$each"; done; }
whole() { all | while read -r each; do [ -e "$root/.bad-$each" ] || printf '%s\n' "$each"; done; }
newest() { all | tail -n 1; }
mark() { if [ ! -e "$root/$MARK" ] && [ -s "$root/$MARK_BEFORE" ]; then echo "$root/$MARK_BEFORE"; else echo "$root/$MARK"; fi; }
marker() {
  mine=$(cat "$(mark)" 2>/dev/null || true)
  [ -z "$mine" ] || case "$(mark)" in *"$MARK_BEFORE") printf 'old-%s\n' "$mine" ;; *) printf '%s\n' "$mine" ;; esac
}
ours() { # an unmounted disk is an empty folder: what we left on it is the proof
  [ -n "$(marker)" ] || no no_marker
  [ "$(marker)" = "$id" ] || no other_hub "$(marker)"
}
# What no run drops, whatever is asked: the newest, and the last one of each of the newest days that have one; a damaged one
# protects no day. A day is one of this machine's clock, noted when SEAL arrived: whoever sends cannot move it. Not the folder's
# own time: a repair, or a file manager that looks in, sets that to today, and the days before lose their backups.
safe() {
  seen=' ' n=0
  whole | sort -r | while read -r each; do
    day=$(date -r "$root/$each/SEAL" +%Y%m%d 2>/dev/null || date -r "$root/$each" +%Y%m%d)
    case "$seen" in *" $day "*) continue ;; esac
    n=$((n + 1)) seen="$seen$day "
    [ "$n" -le "$DAYS" ] || break
    printf '%s\n' "$each"
  done
}
# What is beyond the newest <keep> whole ones of its kind. A damaged one takes no place, and goes when its turn comes.
beyond() { # keep, -e (by hand) or -v
  n=0
  all | grep "$2" _manual | sort -r | while read -r each; do
    if [ "$n" -ge "$1" ]; then printf '%s\n' "$each"; elif [ ! -e "$root/.bad-$each" ]; then n=$((n + 1)); fi
  done
}
gone() { # away under its name at once: what is left of a delete that was cut off is never taken for a generation
  if mv "$root/$1" "$root/.deleting-$1" && rm -rf "$root/.deleting-$1" "$root/.bad-$1"; then say dropped "$1"; else say not_dropped "$1"; fi
}
# What was just written or read is read again from this machine's memory, not from its disk, and not from the machine a
# mount comes from: a check right after the copy would check nothing. So: on the disk (each file by itself, since a flush of
# the whole file system says nothing to an sshfs mount), then out of the memory. dd of BusyBox cannot: reread=no. Where it can,
# a file that was not forgotten ends the check: one short cut of the line, and all files after it would be checked in memory.
# One that is gone has nothing to forget: whoever reads it next will say so.
can_forget() { dd if=/bin/sh iflag=nocache count=0 2>/dev/null; }
flushed() { find "$1" -type f -exec sync {} +; }
forget() { ! can_forget || ! find "$1" -type f -exec sh -c 'for f; do dd if="$f" iflag=nocache count=0 status=none; done' sh {} + 2>&1 | grep -v 'No such file' | grep -q .; }
# What lies in a generation and stands in no line of its sums. A name of ours: the list was cut. Any other was put there by
# somebody, as file managers do (.DS_Store, Thumbs.db, @eaDir): that harms nothing, and is only named.
OURS='^(MANIFEST|RESTORE\.txt|db/(LIST|[0-9a-f]{40}\.gz)(\.age)?|host/.*\.age)$'
unlisted() { # from inside
  find . -type f ! -name SHA256SUMS ! -name SEAL | cut -c3- | awk 'FILENAME == "SHA256SUMS" { listed[substr($0, 67)] = 1; next } !($0 in listed)' SHA256SUMS -
}
sums() { # nothing when the generation is complete and as it was made; a check that did not finish is no answer
  forget "$root/$1" || { echo 'FAILED open or read: a file could not be forgotten, so nothing was checked'; return; }
  (cd "$root/$1" && [ -s SHA256SUMS ] || { echo 'no SHA256SUMS'; exit; }
    more=$(unlisted | grep -E "$OURS" | head -n 3 || true) listed=$(($(wc -l < SHA256SUMS)))
    said=$(sha256sum -c SHA256SUMS 2>&1 || true)
    good=$(printf '%s\n' "$said" | grep -c ': OK$' || true)
    [ -z "$more" ] && [ "$good" -eq "$listed" ] || {
      echo "$listed files expected, $good good${more:+, not in the list: $more}"; printf '%s\n' "$said" | grep -v ': OK$' | head -n 3; })
}
wrong() { # what sums said. A file that could not be read is no spoiled one: the disk or the mount gave an error
  [ -n "$1" ] || return 0
  case "$1" in *'No such file'*) set -- "$1" not_whole ;; *'FAILED open or read'*) set -- "$1" not_read ;; *) set -- "$1" not_whole ;; esac
  no "$2" "$(printf '%s' "$1" | tr '\n' ' ')"
}
stamp() { sed -n 's/^stamp=\([0-9-]*\)$/\1/p' "$root/$1/MANIFEST" | head -n 1; }
told() { echo "$1" | sed -E 's/^[0-9]*_([0-9]*-[0-9]*).*/\1/'; } # the time in a name
right_name() { [ "$(stamp "$1")" = "$(told "$2")" ] || no other_time "$2 was made at $(stamp "$1") by its MANIFEST"; } # folder, name
forget_these() { ! can_forget || while IFS= read -r each; do dd if="$each" iflag=nocache count=0 2>/dev/null || printf '%s\n' "$each"; done; } # paths; prints those it could not
# Reads files again in one generation. Prints the paths that are not right or could not be read or forgotten; SHA256SUMS when
# a line of it says nothing.
spoiled() { # generation, file with lines "<sha256>  <path>"
  [ -s "$2" ] || return 0
  cut -c67- "$2" | (cd "$root/$1" && forget_these) > "$t/kept" || true
  (cd "$root/$1" && sha256sum -c 2>/dev/null) < "$2" > "$t/said" || true
  sed -n 's/: FAILED.*$//p' "$t/said" | sort -u - "$t/kept"
  [ "$(grep -c -e ': OK$' -e ': FAILED' "$t/said")" -eq "$(($(wc -l < "$2")))" ] || echo SHA256SUMS
}
# After reading: is the place itself still there? If not, what could not be read is no damaged file.
still_there() { { ! can_forget || dd if="$(mark)" iflag=nocache count=0 2>/dev/null; } && [ "$(marker)" = "$id" ] || no not_read "the destination went away meanwhile"; }
room() { say free_kb "$(df -kP "$root" | awk 'END { print $(NF - 2) }')"; }

case "$verb" in
  hello) # [<hub>]: writes nothing into a folder that is another hub's
    say version $VERSION; say how $how
    say rsync "$(rsync --version 2>/dev/null | sed -n '1s/^rsync  *version v\{0,1\}\([0-9.]*\).*/\1/p')"
    command -v sha256sum >/dev/null || no no_sha256sum
    [ "$root" = . ] || { say folder missing; say why "$(ls -d "$root/." 2>&1 | head -n 1)"; exit 0; }
    say folder yes; say marker "$(marker)"; say newest "$(newest)"
    [ -z "$(marker)" ] || [ "$(marker)" = "$id" ] || { room; exit 0; }
    probe=$root/.anser-probe; rm -f "$probe" "$probe.link"
    if ! (echo x > "$probe") 2>/dev/null; then say writes no; exit 0; fi
    say writes yes
    # What a file gets here, whatever we ask for: a share may set its own rights.
    # shellcheck disable=SC2012
    say rights "$(ls -l "$probe" | cut -c1-10)"
    # A link is proven by what is written into one name and read under the other, in the same length: sshfs shows one name for
    # every file (counts=no) and remembers sizes. Without counts whoever copies has to count the links (rsync -ii: "hf").
    links=no counts=no
    if ln "$probe" "$probe.link" 2>/dev/null; then
      [ -z "$(find "$probe" -links 2)" ] || counts=yes
      echo y 1<> "$probe"
      [ "$(cat "$probe.link")" != y ] || links=yes
    fi
    say links $links; say counts $counts
    if dd if="$probe" iflag=nocache count=0 2>/dev/null; then say reread yes; elif can_forget; then no not_read "$place"; else say reread no; fi
    rm -f "$probe" "$probe.link"
    room
    ;;
  init) # <hub> [adopt], or <hub> again <generation> <sum of its SHA256SUMS> <its SEAL>: the mark was lost. Who can name these
    # stored that generation here, and what is there is as it was stored
    have=$(marker)
    if [ "${3:-}" = again ]; then
      [ -z "$have" ] || [ "$have" = "$id" ] || no other_hub "$have"
      [ -n "${6:-}" ] && named "$4" && [ "$(sha256sum 2>/dev/null < "$root/$4/SHA256SUMS" | cut -c1-64)" = "$5" ] &&
        [ "$(cat "$root/$4/SEAL" 2>/dev/null)" = "$6" ] || no not_whole "${4:-} is not as that hub stored it"
      set -- init "$id" adopt
    fi
    if [ -n "$have" ] && [ "$have" != "$id" ] && [ "${3:-}" != adopt ]; then no other_hub "$have"; fi
    if [ -z "$have" ] && [ -n "$(ls -A "$root")" ] && [ "${3:-}" != adopt ]; then no not_empty; fi
    { printf '%s\n' "$id" > "$root/$MARK.new" && mv "$root/$MARK.new" "$root/$MARK"; } || no cannot_write
    ;;
  begin) # <hub> [afresh] [last=<n>]
    ours
    for old in "$root"/.deleting-* "$root/.fix"; do [ ! -e "$old" ] || rm -rf "$old"; done
    for old in "$root"/.bad-*; do [ -d "$root/${old##*/.bad-}" ] || rm -f "$old"; done
    # afresh: where others can write as well, as on a shared mount. A link in the place of .incoming would lead the copy,
    # done by this account, anywhere on this machine. rm removes a link and does not follow it; mkdir takes nothing that is there.
    if [ "${3:-}" = afresh ] || [ -L "$root/.incoming" ]; then rm -rf "$root/.incoming"; mkdir "$root/.incoming" || no cannot_write
    else mkdir -p "$root/.incoming"; fi
    # On from the higher one: a list that comes back short must not make tonight's backup the oldest.
    have=$(newest) next=${last:-0}
    [ -z "$have" ] || [ "$(number "$have")" -le "$next" ] || next=$(number "$have")
    [ "$next" -lt 999999 ] || no no_number "$have"
    say number "$(printf '%06d' $((next + 1)))"; say newest "$have"
    strange
    say link "$(whole | tail -n 5 | sort -r | xargs)"
    # rsync compares with these by content. Out of the memory it would find a file good that is bad by now, and link it again.
    for each in .incoming $(whole | tail -n 5); do forget "$root/$each" || no not_read "a file of $each could not be forgotten"; done
    room
    ;;
  commit) # <hub> <name> <sum of SHA256SUMS> <SEAL>: as they were sent. Nothing else says that these two arrived whole
    ours
    named "$3" || no refused "$3"
    case "${4:-x} ${5:-x}" in *[!0-9a-f\ ]*) no refused "$3 without its sum and seal" ;; esac
    [ "${#4}" = 64 ] && [ "${#5}" = 64 ] || no refused "$3 without its sum and seal"
    [ ! -e "$root/$3" ] || no exists "$3"
    last=$(number "$3")
    [ -d "$root/.incoming" ] && [ ! -L "$root/.incoming" ] || no refused .incoming
    flushed "$root/.incoming" || no not_flushed
    bad=$(sums .incoming)
    wrong "$bad"
    [ "$(sha256sum < "$root/.incoming/SHA256SUMS" | cut -c1-64)" = "$4" ] && [ "$(cat "$root/.incoming/SEAL")" = "$5" ] || no not_whole "SHA256SUMS or SEAL is not what was sent"
    right_name .incoming "$3"
    before=$(whole | tail -n 1)
    # The day ("safe") by the clock of the machine the disk is in: behind a mount, touch would send the time of this one.
    : > "$root/.incoming/.now"; rm "$root/.incoming/.now"
    sync -f "$root/.incoming" 2>/dev/null || sync
    mv "$root/.incoming" "$root/$3"
    sync -f "$root" 2>/dev/null || sync
    say bytes "$(find "$root/$3" -type f -exec ls -ln {} + | awk '{ sum += $5 } END { printf "%d", sum }')"
    # How many files are as they were in the one before, and how many of all have a second name: the proof of links.
    say same "$([ -z "$before" ] || sort "$root/$before/SHA256SUMS" "$root/$3/SHA256SUMS" | uniq -d | wc -l | tr -d ' ')"
    say linked "$(find "$root/$3" -type f -links +1 | wc -l | tr -d ' ')"
    ;;
  mend) # <hub> <name of the newest, just checked> [<file: the paths rsync copied into it, where links cannot be counted>]
    # Generations share one file for each unchanged piece, so one bad byte spoils all of them. rsync copies such a piece anew,
    # into the newest only. Here every older one is brought to a proven state: what was linked tonight is proven by that; read
    # is what was copied although an older one has it, and what the newest does not have. A bad one is replaced by a link to
    # a good one with the same name and sum, never written into. What cannot be repaired is marked (.bad-<generation>).
    ours
    named "$3" && [ -d "$root/$3" ] || no no_generation "$3"
    last=$(number "$3")
    t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
    if [ -n "${4:-}" ]; then [ "$how" = shell ] || no refused "$4"; cat "$4" > "$t/copied"
    else (cd "$root/$3" && find . -type f -links 1 | cut -c3-) > "$t/copied"; fi
    sort "$root/$3/SHA256SUMS" > "$t/new"
    awk 'FILENAME == ARGV[1] { copied[$0] = 1; next } !(substr($0, 67) in copied)' "$t/copied" "$t/new" > "$t/proven"
    # Nothing at all was linked: no links here, or none that anybody sees. Then every generation has files of its own.
    shared=no; ! grep -q '  db/' "$t/proven" || shared=yes
    all | grep -vxF "$3" | sort -r > "$t/older"
    while read -r old; do
      [ -z "$(echo SHA256SUMS | (cd "$root/$old" && forget_these))" ] || still_there
      sort "$root/$old/SHA256SUMS" > "$t/old" 2>/dev/null || true
      (cd "$root/$old" && find . -type f ! -name SHA256SUMS ! -name SEAL | cut -c3-) | sort > "$t/there"
      # To read: what is not proven, and what is not there at all.
      cut -c67- "$t/old" | sort | comm -23 - "$t/there" > "$t/missing"
      awk 'FILENAME == ARGV[1] { gone[$0] = 1; next } substr($0, 67) in gone' "$t/missing" "$t/old" > "$t/more"
      comm -23 "$t/old" "$t/proven" | sort -u - "$t/more" > "$t/todo"
      spoiled "$old" "$t/todo" > "$t/bad"
      still_there
      if [ "$shared" = yes ]; then # read once, good for all that share it. Not what the newest has as well: there each may differ
        awk 'FILENAME == ARGV[1] { bad[$0] = 1; next } !(substr($0, 67) in bad)' "$t/bad" "$t/todo" | comm -23 - "$t/new" | sort -u - "$t/proven" > "$t/more"
        mv "$t/more" "$t/proven"
      fi
      mended=0 left=''
      while IFS= read -r path; do
        awk -v p="$path" 'substr($0, 67) == p' "$t/old" | head -n 1 > "$t/line"
        [ -s "$t/line" ] && [ -n "$(spoiled "$old" "$t/line")" ] || { [ "$path" != SHA256SUMS ] || left="$left $path"; continue; }
        # The names in an older list are only what somebody wrote there: outside the newest one's list, pieces and nothing else.
        if grep -qxF "$(cat "$t/line")" "$t/new"; then echo "$3" > "$t/from"
        elif printf '%s\n' "$path" | grep -qE '^db/[0-9a-f]{40}\.gz(\.age)?$'; then grep -vxF "$old" "$t/older" > "$t/from" || true
        else : > "$t/from"; fi
        good=''
        while read -r from; do
          [ -f "$root/$from/$path" ] && [ -z "$(spoiled "$from" "$t/line")" ] || continue
          rm -f "$root/.fix"
          { ln "$root/$from/$path" "$root/.fix" 2>/dev/null || cp "$root/$from/$path" "$root/.fix"; } && mv -f "$root/.fix" "$root/$old/$path" || break
          [ -n "$(spoiled "$old" "$t/line")" ] || good=yes
          break
        done < "$t/from"
        if [ -n "$good" ]; then mended=$((mended + 1)); else left="$left $path"; fi
      done < "$t/bad"
      cut -c67- "$t/old" | sort | comm -13 - "$t/there" > "$t/more"
      ! grep -qE "$OURS" "$t/more" || left="$left SHA256SUMS" # a file of ours without a line: the list was cut
      grep -vE "$OURS" "$t/more" | head -n 3 | while IFS= read -r each; do say foreign "$old $(printf '%s' "$each" | cut -c1-80)"; done
      still_there
      [ "$mended" = 0 ] || say mended "$mended $old"
      if [ -z "$left" ]; then rm -f "$root/.bad-$old"; else : > "$root/.bad-$old"; say damaged "$old$(printf '%s' "$left" | cut -c1-120)"; fi
    done < "$t/older"
    ;;
  prune) # <hub> <keep> <keep by hand> [last=<n>]: each kind by itself; a damaged one takes no place
    ours
    case "${3:-x}${4:-x}" in *[!0-9]*) no refused ;; esac
    [ "$3" -ge $LEAST ] && [ "$4" -ge $LEAST_BY_HAND ] || no refused
    stay=$(safe)
    { beyond "$3" -v; beyond "$4" -e; } | sort | while read -r old; do
      if printf '%s\n' "$stay" | grep -qxF "$old"; then say waits "$old"; else gone "$old"; fi
    done
    ;;
  drop) # <hub> <name>: a person's decision, to make room
    ours
    named "$3" && [ -d "$root/$3" ] || no no_generation "$3"
    [ "$3" != "$(newest)" ] || no newest "$3"
    [ "$how" = shell ] || ! safe | grep -qxF "$3" || no too_young "$3"
    bad=$(sums "$(newest)")
    [ -z "$bad" ] || no not_whole "the newest one: $(printf '%s' "$bad" | tr '\n' ' ')"
    gone "$3"
    ;;
  list) # <hub> [last=<n>]
    ours
    all | while read -r each; do
      printf 'generation=%s %s%s\n' "$each" "$(sed -n -E '/^(bytes|made|stamp|release|encrypted)=[A-Za-z0-9:._-]*$/p' "$root/$each/MANIFEST" 2>/dev/null | tr '\n' ' ')" "$([ ! -e "$root/.bad-$each" ] || echo damaged=yes)"
    done
    strange
    ;;
  check) # <hub> <name>
    ours
    named "$3" && [ -d "$root/$3" ] || no no_generation "$3"
    wrong "$(sums "$3")"
    right_name "$3" "$3"
    say good "$3"
    ;;
  *) no refused "$verb" ;;
esac
