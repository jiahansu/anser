# Both forms of RESTORE.txt, their lines run as they stand in a copied generation. One night plain, two encrypted.
. /deploy/tests/backup/box.sh; set +e; [ -e /w/k1 ] || age-keygen -o /w/k1 2>/dev/null; r=$(age-keygen -y /w/k1); n() { bash /deploy/tests/backup/night.sh "$@" 2>&1 | tail -1; }
try() { # text file
  rm -rf /tmp/gen /tmp/dump; cp -a $STAGE /tmp/gen; dropdb -U yanshu --if-exists yanshu_restored 2>/dev/null
  (cd /tmp/gen; sed -n '/^KEY=/p; /^($/,/^)$/p' "$1" | sed 's|<key file>|/w/k1|' > /tmp/lines; PGUSER=yanshu bash /tmp/lines 2>&1 | grep -v 'made=\|release=' | sed 's/^/   /')
  a=$(psql -U yanshu -qtAXc 'select count(*) from messages' yanshu) b=$(psql -U yanshu -qtAXc 'select count(*) from messages' yanshu_restored); echo "   $b of $a messages"; }
echo "--- plain"; n; try /deploy/backup_restore.txt; ls $STAGE | xargs
echo "--- encrypted, twice"; n "$r"; psql -qU yanshu -c "select use_it(300)" >/dev/null; n "$r"; try /deploy/backup_restore_encrypted.txt
(cd $STAGE; find host -type f | sort; grep -c host/ SHA256SUMS; age -d -i /w/k1 "host/secrets/more/a b.txt.age"); grep -rl 'geheim\|agent ' $STAGE /w/backups | head -3; ls /w/backups | xargs
echo "--- back to plain: nothing of the host may stay"; n; ls $STAGE | xargs; grep -c host/ $STAGE/SHA256SUMS
echo "--- .env cannot be read"; mv $HUB/.env $HUB/x; mkdir $HUB/.env 2>/dev/null; rmdir $HUB/.env; (rm() { command rm "$@"; }; dump; make_stage "$r" more; echo "exit $?"); [ -e $STAGE/SHA256SUMS ] && echo "sums are there" || echo "no sums"; mv $HUB/x $HUB/.env
echo "--- one spoiled file"; n; f=$(ls $STAGE/db/*.gz | head -1); printf x >> $f; (cd $STAGE; sha256sum -c SHA256SUMS 2>/dev/null > /dev/null && echo GOOD || echo "no GOOD")
