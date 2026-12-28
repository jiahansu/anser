# on_mount by itself, without a mount: status, time limit, an ended run, the locks. In any Linux with bash.
T=$(mktemp -d); BACKUPS=$T; cd "$T"; exec {RUN}>> .backup.lock; flock -n $RUN; HELD=("$RUN"); . "/deploy/backup_mount.sh"; bad=0
ok() { [ "$2" = "$3" ] && echo "ok   $1" || { echo "BAD  $1: want $2, have $3"; bad=1; }; }
on_mount 60 "$T" o echo hello; ok "status and output" "0 hello" "$? $(cat o)"
on_mount 60 "$T" o bash -c 'exit 9'; ok "its own status" 9 $?
s=$SECONDS; on_mount 3 "$T" o sleep 50; c=$?; ok "too long: 124, and gone" "124 0" "$c $(pgrep -c -x sleep)"; [ $((SECONDS - s)) -le 7 ] || bad=1
SILENT=5; s=$SECONDS; on_mount 60 /proc/1/nothing/x o sleep 12; ok "no answer that counts, by the pulse" "124" "$?"; SILENT=120
on_mount 60 "$T" o sleep 13; ok "a slow one with a mount that answers" 0 $?
(on_mount 60 "$T" o2 sleep 5) & sleep 1; on_mount 60 "$T" o true; ok "while one is there" 75 $?; mount_hangs; ok "mount_hangs" 0 $?; wait; mount_hangs; ok "and after" 1 $?
exec {RUN}>&-; cat > r.sh <<X
BACKUPS=$T; exec {RUN}>> .backup.lock; flock -n \$RUN; HELD=("\$RUN"); . /deploy/backup_mount.sh; trap 'leave_mount; exit 143' TERM; on_mount 60 $T o3 sleep 55
X
bash r.sh & p=$!; sleep 1; (flock -n 9; echo $?) 9>> .backup.lock > held; kill $p; wait $p; ok "a run ended with TERM: 143, nothing left" "143 0" "$? $(pgrep -c -x sleep)"; ok "its lock was held by itself alone" "1 0" "$(cat held) $( (flock -n 9; echo $?) 9>> .backup.lock)"
bash r.sh & p=$!; sleep 1; kill -9 $p; wait $p 2>/dev/null; sleep 0.5; ok "after -9 the run's lock is free, the mount's is not" "0 0" "$( (flock -n 9; echo $?) 9>> .backup.lock) $(mount_hangs; echo $?)"; pkill -x sleep
printf '# a line\nUUID=1 / ext4 defaults 0 1\nu@m:/x /srv/nas fuse.sshfs noauto 0 0\nx /dev/shm tmpfs d 0 0\n' > fstab; mkdir u; printf '[Mount]\nWhere=/srv/my data\n' > u/a.mount
m() { mount_missing "$1" fstab u; }; ok "planned in fstab, not there" "/srv/nas" "$(m /srv/nas/backup)"; ok "planned as a unit, not there" "/srv/my data" "$(m "/srv/my data/b")"; ok "planned and there; not planned; only like it" "||" "$(m /dev/shm/b)|$(m /home/x)|$(m /srv/nasbase)"
mount_of /proc/sys | tr '\t' ' '; exit $bad
