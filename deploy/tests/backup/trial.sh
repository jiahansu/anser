# What the trial restore says of dumps that do not come back: a code and a table, and no word of what is in them.
export LC_ALL=C.UTF-8; W=$(mktemp -d); cd "$W" || exit 1
psql -qX -U anser -d postgres -c 'CREATE DATABASE quotes'; psql -qX -U anser -d quotes -c "
  CREATE TABLE letters (n int NOT NULL, body text NOT NULL, CONSTRAINT uq_letters_body UNIQUE (body));
  INSERT INTO letters SELECT g, 'SECRET words ' || g FROM generate_series(1, 9) g"
pg_dump -U anser -Fd --compress=none -f dump quotes; psql -qX -U anser -d postgres -c 'DROP DATABASE quotes'
data=$(cd dump && ls [0-9]*.dat)
t() { # what, exit status, last line, rows that are expected, sed's words for the rows
  local what=$1 want="$2 $3" file piece out have; rm -rf in; mkdir in
  for file in toc.dat "$data"; do
    if [ "$file" = toc.dat ]; then cp dump/toc.dat now; else sed "${5:-}" "dump/$file" > now; fi
    piece=$(sha1sum < now | cut -c1-40); gzip -c now > "in/$piece.gz"; echo "$file $piece $(stat -c %s now)" >> in/LIST
  done
  echo "rows $data $4" >> in/LIST; echo "end $(wc -l < in/LIST)" >> in/LIST; [ -z "${6:-}" ] || eval "$6"
  # Beside the server of this container: another port, and the folders of the real one.
  out=$(tar -cf - -C in . | PGPORT=5499 bash -c "$(cat /deploy/backup_trial.sh)" 2>&1); have="$? $(tail -n 1 <<< "$out")"
  PGPORT=5499 pg_ctl -D /tmp/pg -m immediate stop > /dev/null 2>&1; rm -rf /tmp/pg /tmp/in /tmp/dump /tmp/log /tmp/start /tmp/tables
  if [ "$have" = "$want" ] && ! grep -q SECRET <<< "$out"; then echo "ok   $what"; else echo "BAD  $what: $have"; fi
}
t "a whole one" 0 "1 tables" 9
t "a row that is there twice" 3 "the dump does not load: 23505, letters" 10 1p
t "a row that does not fit its table" 3 "the dump does not load: 22P02, letters" 9 's/^3\t/SECRET\t/'
t "a row too few" 3 "letters: 8 rows, 9 expected" 9 1d
t "no list of contents" 3 "the dump does not load: no code" 9 '' 'echo SECRET > now; p=$(sha1sum < now | cut -c1-40); gzip -c now > in/$p.gz; sed -i "s/^toc.dat [^ ]*/toc.dat $p/" in/LIST'
