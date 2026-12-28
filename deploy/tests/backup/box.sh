# What backup.sh has around the stage, for the box: the db container and the age container are this machine.
set -euo pipefail; umask 077
HUB=/w/hub BACKUPS=/w/backups DBDIR=/w/db KEY=$(printf '%064d' 7) SECRET=made-up-secret-of-the-replica-0123456789; mkdir -p $BACKUPS $HUB/secrets/more
[ -e $HUB/.env ] || { echo 'YANSHU_KEY_SECRET=geheim' > $HUB/.env; echo cert > $HUB/secrets/microsoft.pem; echo two > "$HUB/secrets/more/a b.txt"; }
PIECES=$(cat /deploy/backup_pieces.pl)
in_db() { "$@"; }
seal() { local d; d=$(mktemp -d); ( mkdir $d/in $d/out; tar -xf - -C $d/in; cd $d/in
  [ "$(sha256sum -c SUMS 2>/dev/null | grep -c ': OK$')" = "$(wc -l < SUMS)" ]
  while read -r _ f; do mkdir -p "$(dirname "$d/out/$f")"; age -r "$1" -o "$d/out/$f.age" "$f"; done < SUMS
  cd $d/out; find . -type f | sed 's|^\./||' | xargs -d '\n' sha256sum > "$d/s"; mv $d/s SUMS; tar -cf - . ); local r=$?; rm -rf $d; return $r; }
more() { # stage, recipient: what is no part of the dump; prints its sums
  printf 'format=1\nmade=%s\nstamp=%s\nrelease=made-up\n' "$(date -u -d "@$BEGAN" +%FT%TZ)" "$(date -d "@$BEGAN" +%Y%m%d-%H%M%S)" > "$1/MANIFEST"; cp /deploy/backup_restore.txt "$1/RESTORE.txt" 2>/dev/null || echo by hand > "$1/RESTORE.txt"
  (cd "$1" && sha256sum MANIFEST RESTORE.txt)
}
dump() { BEGAN=$(date +%s); rm -rf $DBDIR; mkdir -p $DBDIR/out; pg_dump -U yanshu -Fd -Z none --no-sync -f $DBDIR/dump yanshu; pg_restore -f /dev/null $DBDIR/dump; }
. /deploy/backup_stage.sh
