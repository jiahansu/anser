# shellcheck shell=bash
# The trial restore, inside a container of its own from the image of db: no network, no volume, gone afterwards.
# Standard input: a tar with LIST and <piece>.gz. Exit 0: every table came back with the rows that were counted when the
# dump was cut. 3: the dump does not load, or a number differs. Anything else: the trial could not run (room, memory, time).
# The last line is what administrators read: a code and a table. Never a line of the database's own, which can quote a message.
set -uo pipefail
export PGDATA=/tmp/pg LC_ALL=C.UTF-8
away() { echo "could not run: $1" >&2; exit 4; }
bad() { echo "$1" >&2; exit 3; }
code() { grep -oE '^[0-9A-Z]{5} (ERROR|FATAL|PANIC)' /tmp/log | head -n 1 | cut -c1-5; } # what follows the first is the other worker's end
stopped() { away "PostgreSQL stopped$(grep -oE 'terminated by signal [0-9]+' /tmp/log | tail -n 1 | sed 's/.* /, signal /')"; }
room() { [ "$(df -kP /tmp | awk 'END { print $(NF - 2) }')" -gt 102400 ]; } # a full disk is no fault of the dump
mkdir -p /tmp/in /tmp/dump
tar -xf - -C /tmp/in || away "the pieces did not arrive"
cd /tmp/in || away "no folder"
[ "$(tail -n 1 LIST)" = "end $(($(wc -l < LIST) - 1))" ] || bad "LIST is cut off"
while read -r file piece _; do
  case "$file" in rows | end) continue ;; esac
  # The names come from the destination, where others may write.
  [[ $file =~ ^(toc|[0-9]+)\.dat$ && $piece =~ ^[0-9a-f]{40}$ ]] || bad "LIST names something that is no piece"
  [ -f "$piece.gz" ] || bad "the piece $piece is missing"
  gzip -dc "$piece.gz" >> "/tmp/dump/$file" || { room || away "no room"; bad "the piece $piece does not open"; }
done < LIST
rm -f ./*.gz
{ initdb -U anser -A trust --encoding=UTF8 --locale-provider=builtin --locale=C.UTF-8 -N &&
  # Nothing here has to survive a crash: no flush, and with wal_level=minimal next to no log on the disk.
  pg_ctl -s -w -l /tmp/log -o "-c listen_addresses='' -c fsync=off -c full_page_writes=off -c wal_level=minimal -c max_wal_senders=0 -c max_wal_size=256MB -c shared_buffers=128MB -c autovacuum=off -c log_line_prefix='%e '" start &&
  createdb -U anser -T template0 anser; } > /tmp/start 2>&1 || away "$(tail -n 1 /tmp/start)"
said=$(pg_restore -U anser -d anser --no-owner --exit-on-error -j 2 /tmp/dump 2>&1) || {
  room || away "no room"; psql -U anser -d anser -qtAXc 'select 1' > /dev/null 2>&1 || stopped
  why=$(code)
  # The name counts only when such a table is there: words of a message could look like these lines.
  where=$(sed -nE 's/^pg_restore: error: COPY failed for table "([a-z0-9_]+)".*/\1/p; s/^Command was: .*(ONLY|ON|TABLE) public\.([a-z0-9_]+).*/\2/p' <<< "$said" | head -n 1)
  where=$(psql -U anser -d anser -qtAXc "select relname from pg_class where relname = '$where' and relkind = 'r'" 2> /dev/null)
  bad "the dump does not load: ${why:-no code}${where:+, $where}"; }
pg_restore -l /tmp/dump | awk '/ TABLE DATA / { sub(";", "", $1); print $1, $6, $7 }' > /tmp/tables
[ -s /tmp/tables ] || bad "the dump has no tables"
while read -r n schema table; do
  want=$(awk -v f="$n.dat" '$1 == "rows" && $2 == f { print $3 }' LIST)
  have=$(psql -U anser -d anser -qtAXc "select count(*) from \"$schema\".\"$table\"" < /dev/null 2> /dev/null) || stopped
  [ "$want" = "$have" ] || bad "$table: $have rows, ${want:-no} expected"
done < /tmp/tables
echo "$(wc -l < /tmp/tables) tables"
