# The rules of the destination, on this machine itself: sh target.sh <backup_target.sh>. Any sh; GNU or BusyBox.
T=$1; touch -d "@1700000001" "$1.old"; X=$(mktemp -d); R=$X/there; bad=0
ok() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "BAD  $1: want [$2], have [$3]"; bad=$((bad+1)); fi; }
v() { sh "$T" "$R" "$@"; }
gens() { ls "$R" | grep -c '^[0-9]'; }
S=$(printf '%064d' 5)
proof() { echo "$(sha256sum < "$R/.incoming/SHA256SUMS" | cut -c1-64) $S"; }
came() { touch -d "@$(($(date +%s) - $2 * 86400))" "$R/$1/SEAL" "$R/$1"; } # generation, days ago: it was stored then
gen() { # number, YYYYmmdd as this machine's clock shows it, HHMMSS, suffix, days ago
  mkdir -p "$R/.incoming/db"; echo "stamp=$2-$3" > "$R/.incoming/MANIFEST"; echo same > "$R/.incoming/db/a"; (cd "$R/.incoming" && sha256sum MANIFEST db/a > SHA256SUMS); echo $S > "$R/.incoming/SEAL"
  v commit hub-1 "$(printf %06d $1)_$2-$3${4:-}" $(proof) >/dev/null || echo "commit $1 failed"
  [ -z "${5:-}" ] || came "$(printf %06d $1)_$2-$3${4:-}" "$5"
}
day() { date -d "@$(($(date +%s) - $1 * 86400))" +%Y%m%d; }
fresh() { rm -rf "$R"; v init hub-1; }
fresh; for d in 14 13 12 11 10 9 8 7 6 5 4 3 2 1; do gen $((15-d)) $(day $d) 033000 '' $d; done
ok "14 nights" 14 "$(gens)"
gen 15 $(day 0) 140100; v prune hub-1 5 3 >/dev/null; gen 16 $(day 0) 140300; v prune hub-1 5 3 >/dev/null; gen 17 $(day 0) 140500; out=$(v prune hub-1 5 3)
ok "the time moved three times, least number: the last of each of 5 days is there" "11 12 13 14 15 16 17" "$(ls "$R" | grep '^0' | sed 's/^0*//;s/_.*//' | xargs)"
echo "$out" | sed 's/^/       /'
fresh; for d in 7 6 5 4 3 2 1 0; do gen $((8-d)) $(day $d) 033000 '' $d; v prune hub-1 5 3 >/dev/null; done; ok "every day, 5 kept: exactly 5" 5 "$(gens)"
fresh; for d in 40 33 26 19 12 5; do gen $((50-d)) $(day $d) 033000 '' $d; v prune hub-1 5 3 >/dev/null; done; ok "every week, 5 kept: exactly 5" 5 "$(gens)"
fresh; n=1; for d in 6 5 4 3 2 1; do for h in 01 05 09 13 17 21; do gen $n $(day $d) ${h}0000 '' $d; v prune hub-1 5 3 >/dev/null; n=$((n+1)); done; done; ok "every 4 hours, 5 kept: 5 and the last of 4 earlier days" "9 9" "$(gens) $(( $(ls "$R" | grep -c '^0') ))"
fresh; for i in 1 2 3 4 5 6; do gen $i $(day 0) 10000$i _manual; done; gen 7 $(day 0) 110000; v prune hub-1 5 3 >/dev/null; ok "six by hand in one day: 3 stay, and the scheduled one" "4" "$(gens)"
fresh; for d in 6 5 4 3 2 1; do gen $((7-d)) $(day $d) 033000 '' $d; done; for g in "$R"/0*; do touch "$g"; done
for i in 07 08 09 10 11; do gen ${i#0} $(day 0) ${i}0000; v prune hub-1 5 3 > /dev/null; done
ok "something touched every folder today, as a repair does: the days keep their backups" "3 4 5 6 7 8 9 10 11" "$(ls "$R" | grep '^0' | sed 's/^0*//;s/_.*//' | xargs)"
ok "fewer than 5: refused" "problem=refused" "$(v prune hub-1 4 3)"
# drop
fresh; for d in 3 2 1 0; do gen $((4-d)) $(day $d) 033000 '' $d; done
ok "drop: never the newest" "problem=newest" "$(v drop hub-1 $(ls "$R" | grep '^0' | tail -1) | head -1)"
G=$(ls "$R" | grep '^0' | head -1); ok "drop with the restricted key: not one of the last 5 days" "problem=too_young" "$(SSH_ORIGINAL_COMMAND="yanshu-backup drop hub-1 $G" sh "$T" "$R" | head -1)"
ok "drop by a person there" "dropped=$G" "$(v drop hub-1 $G)"
echo x >> "$R/$(ls "$R" | grep '^0' | tail -1)/MANIFEST"; ok "drop: not when the newest is not whole" "problem=not_whole" "$(v drop hub-1 $(ls "$R" | grep '^0' | head -1) | head -1)"
# a check that does not finish
fresh; mkdir -p "$X/shim"; printf '#!/bin/sh\necho "MANIFEST: OK"\nkill -9 $$\n' > "$X/shim/sha256sum"; chmod +x "$X/shim/sha256sum"
mkdir -p "$R/.incoming"; echo stamp=20270101-000000 > "$R/.incoming/MANIFEST"; echo $S > "$R/.incoming/SEAL"; echo 2 > "$R/.incoming/b"; (cd "$R/.incoming" && sha256sum MANIFEST b > SHA256SUMS); echo spoiled > "$R/.incoming/b"
ok "sha256sum is killed: no generation" "problem=not_whole" "$(PATH=$X/shim:$PATH v commit hub-1 000001_20270101-000000 $(proof) 2>/dev/null | head -1)"; ok "and none was named" 0 "$(gens)"
echo 2 > "$R/.incoming/b"; PATH=$X/shim:$PATH v commit hub-1 000001_20270101-000000 $(proof) >/dev/null 2>&1; ok "also when the files are good" 0 "$(gens)"
v commit hub-1 000001_20270101-000000 $(proof); ok "with a whole check" 1 "$(gens)"; mkdir "$R/000001_20270101-000000/db"; echo z > "$R/000001_20270101-000000/db/$(printf %040d 7).gz"
ok "a piece that is in no list" "problem=not_whole" "$(v check hub-1 000001_20270101-000000 | head -1)"; rm -r "$R/000001_20270101-000000/db"; echo z > "$R/000001_20270101-000000/.DS_Store"; mkdir "$R/000001_20270101-000000/@eaDir"; echo z > "$R/000001_20270101-000000/@eaDir/db"
ok "what a file manager left there does not matter" "good=000001_20270101-000000" "$(v check hub-1 000001_20270101-000000)"
ok "another hub" "problem=other_hub" "$(v list hub-2 | head -1)"
touch -d "@1700000000" "$R"; v hello hub-2 >/dev/null; v list hub-1 >/dev/null; v check hub-1 000001_20270101-000000 >/dev/null
ok "attached for reading: hello, list and check write nothing" "" "$(find "$R" -newer "$T.old" -maxdepth 0)"
# version 3
fresh; for d in 5 4 3 2 1 0; do gen $((6-d)) $(day $d) 033000 '' $d; done; first=$(ls "$R" | grep '^0' | head -1)
c() { v begin hub-1 "$@" | sed -n "s/^number=//p"; }
mkdir "$R/999999_20270101-000000"; ln -s /etc "$R/000900_20270101-000000"; ok "an empty folder and a link give no number" "000007 000900_20270101-000000 999999_20270101-000000" "$(c) $(v begin hub-1 | sed -n 's/^strange=//p' | xargs)"
echo x > "$R/999999_20270101-000000/MANIFEST"; ok "a number no hub can have given out; without knowing: an error of its own" "000007 problem=no_number" "$(c last=6) $(v begin hub-1 | head -1)"
v prune hub-1 5 3 last=6 > /dev/null; ok "it takes no place, and stays" "7 yes" "$(gens) $([ -d "$R/999999_20270101-000000" ] && echo yes)"; rm -r "$R/999999_20270101-000000" "$R/000900_20270101-000000"
ok "on from the number the hub knows" "000042 000007" "$(c last=000041) $(c last=2)"; ok "last= that is none" "problem=refused" "$(v begin hub-1 last=x | head -1)"
ok "no sums, a wrong seal, another time: no name" "problem=refused
problem=not_whole
problem=other_time
5" "$(gen() { mkdir -p "$R/.incoming/db"; echo stamp=$1 > "$R/.incoming/MANIFEST"; echo same > "$R/.incoming/db/a"; (cd "$R/.incoming" && sha256sum MANIFEST db/a > SHA256SUMS); echo $S > "$R/.incoming/SEAL"; }; gen 20270101-000000
  v commit hub-1 000007_20270101-000000 | head -1; echo x > "$R/.incoming/SEAL"; v commit hub-1 000007_20270101-000000 $(proof) | head -1; echo $S > "$R/.incoming/SEAL"; v commit hub-1 000007_20270101-000001 $(proof) | head -1; gens)"
rm -rf "$R/.incoming"; G=$(ls "$R" | grep '^0' | sed -n 2p); mv "$R/$G" "$R/000009_20270101-000000"; ok "an older one under a newer name" "problem=other_time" "$(v check hub-1 000009_20270101-000000 | head -1)"; mv "$R/000009_20270101-000000" "$R/$G"
# mend: pieces a (in all), b (only in the older ones), linked as rsync would
A=db/$(printf %040d 1).gz B=db/$(printf %040d 2).gz; C=db/$(printf %040d 3).gz
make() { # number, days ago, pieces: linked to the one before
  mkdir -p "$R/.incoming/db"; n=$1 at=$(day $2)-033000 before=$(ls "$R" | grep '^0' | tail -1) ago=$2; shift 2; echo "stamp=$at" > "$R/.incoming/MANIFEST"; echo $S > "$R/.incoming/SEAL"
  for p in "$@"; do ln "$R/$before/$p" "$R/.incoming/$p" 2>/dev/null || echo "piece $p" > "$R/.incoming/$p"; done
  (cd "$R/.incoming" && sha256sum MANIFEST db/* > SHA256SUMS); N1=$(printf %06d $n)_$at; v commit hub-1 $N1 $(proof) > /dev/null || echo "commit $n failed"; came "$N1" $ago; }
fresh; for d in 7 6 5 4; do make $((8-d)) $d $A $B; done; ok "all whole: mend says nothing" "" "$(v mend hub-1 $N1)"
O1=$(ls "$R" | grep '^0' | sed -n 1p) O2=$(ls "$R" | grep '^0' | sed -n 2p); echo spoiled > "$R/$O1/$A"; before=; rm -rf "$R/.incoming"; mkdir -p "$R/.incoming/db"; echo "piece $A" > "$R/.incoming/$A"; echo "piece $B" > "$R/x"; ln "$R/x" "$R/.incoming/$B"; rm "$R/x"; ln "$R/$O1/$B" "$R/.incoming/b" 2>/dev/null; mv -f "$R/.incoming/b" "$R/.incoming/$B"
echo "stamp=$(day 3)-033000" > "$R/.incoming/MANIFEST"; echo $S > "$R/.incoming/SEAL"; (cd "$R/.incoming" && sha256sum MANIFEST db/* > SHA256SUMS); N1=000005_$(day 3)-033000; v commit hub-1 $N1 $(proof) > /dev/null; came "$N1" 3
ok "a shared piece is bad in all four, copied anew: put right in each" "4 0" "$(v mend hub-1 $N1 | grep -c '^mended=1 ') $(for g in $(ls "$R" | grep '^0'); do v check hub-1 $g; done | grep -c problem)"
make 6 2 $A $C; echo spoiled > "$R/$O2/$B"; ok "a piece only older ones have is bad: all that share it are marked" "5" "$(v mend hub-1 $N1 | grep -c '^damaged=')"; ok "and list says so" 5 "$(v list hub-1 | grep -c damaged=yes)"
make 7 1 $A $C; v prune hub-1 5 3 last=7 > /dev/null; ok "damaged ones take no place: none of the 2 whole ones goes, nor do they" 7 "$(gens)"
for n in 8 9 10; do make $n 0 $A $C; v mend hub-1 $N1 > /dev/null; v prune hub-1 5 3 last=$n > /dev/null; done; ok "5 whole ones: the damaged go, with their marks" "5 0" "$(gens) $(ls -A "$R" | grep -c bad-)"
rm "$R/$(ls "$R" | grep '^0' | head -1)/$C"; ok "a file that is gone is put back" "mended=1" "$(v mend hub-1 $N1 | cut -d' ' -f1 | xargs)"
g=$(ls "$R" | grep '^0' | head -1); echo "$(echo evil | sha256sum | cut -c1-64)  ../../../stolen" >> "$R/$g/SHA256SUMS"; echo evil > "$X/stolen"; ok "a path in an older list leads nowhere: marked, nothing written" "damaged evil" "$(v mend hub-1 $N1 | cut -d= -f1 | xargs) $(cat "$X/stolen")"
# version 4
fresh; for d in 3 2 1; do make $((4-d)) $d $A; done; O1=$(ls "$R" | grep '^0' | sed -n 1p); for g in "$R"/0*; do echo z > "$g/.DS_Store"; done; echo z > "$R/$O1/Thumbs.db"
ok "a file manager's files: named, and nothing is damaged" "$O1 .DS_Store $O1 Thumbs.db 0" "$(v mend hub-1 $N1 | sed -n "s/^foreign=\($O1\)/\1/p" | sort | xargs) $(v mend hub-1 $N1 | grep -c damaged)"
sed -i 1d "$R/$O1/SHA256SUMS"; ok "a list that was cut is still seen" "damaged=$O1 SHA256SUMS" "$(v mend hub-1 $N1 | grep damaged)"
O2=$(ls "$R" | grep '^0' | sed -n 2p); rm "$R/$O2/MANIFEST"
ok "without its MANIFEST it is one of ours all the same, and damaged" "damaged=$O2 MANIFEST, generation=$O2 damaged=yes, none strange" "$(v mend hub-1 $N1 last=3 | grep "$O2 MANIFEST"), $(v list hub-1 last=3 | grep "$O2"), $(v list hub-1 last=3 | grep strange || echo none strange)"
mkdir "$R/000002_20270101-000000"; ok "an empty folder with such a number is not" "strange=000002_20270101-000000" "$(v list hub-1 last=3 | grep strange)"; rmdir "$R/000002_20270101-000000"
rm "$R/.yanshu-backup"; ok "the mark is gone: refused, and hello still names the newest" "problem=no_marker $N1" "$(v list hub-1 | head -1) $(v hello hub-1 | sed -n 's/^newest=//p')"
N1SUM=$(sha256sum < "$R/$N1/SHA256SUMS" | cut -c1-64)
ok "written again only for whoever knows the newest one's sum and seal" "problem=not_whole problem=not_whole problem=not_whole problem=not_empty no" "$(v init hub-1 again $N1 $S $S | head -1) $(v init hub-1 again $N1 $N1SUM $N1SUM | head -1) $(v init hub-1 again $N1 | head -1) $(v init hub-1 | head -1) $([ -e "$R/.yanshu-backup" ] && echo yes || echo no)"
ok "also with the restricted key" "hub-1" "$(SSH_ORIGINAL_COMMAND="yanshu-backup init hub-1 again $N1 $N1SUM $S" sh "$T" "$R"; cat "$R/.yanshu-backup")"
ok "but never over another hub's" "problem=other_hub" "$(v init hub-2 again $N1 $N1SUM $S | head -1)"
rm -rf "$X"; echo "$bad bad"; exit $bad
