# Does the stage hold the dump it was made of? Joined by the list and compared byte for byte; the sums as well.
. /deploy/tests/backup/box.sh; J=$(mktemp -d); cd $STAGE
[ "$(sha256sum -c SHA256SUMS 2>/dev/null | grep -c ': OK$')" = "$(find . -type f ! -name SHA256SUMS ! -name SEAL | wc -l)" ] || { echo "sums BAD"; exit 1; }
while read -r file piece _; do case $file in rows|end) continue;; esac; gzip -dc db/$piece.gz >> $J/$file || { echo "piece BAD"; exit 1; }; done < db/LIST
diff -r $J $DBDIR/dump >/dev/null && echo "the stage is the dump" || { echo "NOT the dump"; exit 1; }; rm -rf $J
