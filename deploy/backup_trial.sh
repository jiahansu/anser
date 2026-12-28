# shellcheck shell=bash
# The trial restore, inside a container of its own from the image of db: no network, no volume, gone afterwards.
# Standard input: a tar with LIST and <piece>.gz. Exit 0: every table came back with the rows that were counted when the
# dump was cut. 3: the dump does not load, or a number differs. Anything else: the trial could not run (room, memory, time).
set -uo pipefail
export PGDATA=/tmp/pg LC_ALL=C.UTF-8
away() { echo "could not run: $1" >&2; exit 4; }
bad() { echo "$1" >&2; exit 3; }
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
{ initdb -U yanshu -A trust --encoding=UTF8 --locale-provider=builtin --locale=C.UTF-8 -N &&
  # Nothing here has to survive a crash: no flush, and with wal_level=minimal next to no log on the disk.
  pg_ctl -s -w -l /tmp/log -o "-c listen_addresses='' -c fsync=off -c full_page_writes=off -c wal_level=minimal -c max_wal_senders=0 -c max_wal_size=256MB -c shared_buffers=128MB -c autovacuum=off" start &&
  createdb -U yanshu -T template0 yanshu; } > /tmp/start 2>&1 || away "$(tail -n 1 /tmp/start)"
said=$(pg_restore -U yanshu -d yanshu --no-owner --exit-on-error -j 2 /tmp/dump 2>&1) || {
  room || away "no room"; psql -U yanshu -d yanshu -qtAXc 'select 1' > /dev/null 2>&1 || away "PostgreSQL stopped: $(tail -n 1 /tmp/log)"; bad "$(tail -n 1 <<< "$said")"; }
pg_restore -l /tmp/dump | awk '/ TABLE DATA / { sub(";", "", $1); print $1, $6, $7 }' > /tmp/tables
[ -s /tmp/tables ] || bad "the dump has no tables"
while read -r n schema table; do
  want=$(awk -v f="$n.dat" '$1 == "rows" && $2 == f { print $3 }' LIST)
  have=$(psql -U yanshu -d yanshu -qtAXc "select count(*) from \"$schema\".\"$table\"" < /dev/null) || away "PostgreSQL stopped"
  [ "$want" = "$have" ] || bad "$table: $have rows, ${want:-no} expected"
done < /tmp/tables
echo "$(wc -l < /tmp/tables) tables"
