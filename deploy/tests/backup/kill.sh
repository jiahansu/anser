# A run is killed at any moment (whole process group, -9), often on an empty stage; the next one must be exactly the dump.
bad=0 cut=0
for i in $(seq 1 ${1:-40}); do
  [ $((i % 3)) != 0 ] || rm -rf /w/backups/stage /w/backups/stage.made
  psql -qU yanshu -c "select use_it(300)" >/dev/null
  setsid bash /deploy/tests/backup/night.sh > /tmp/n.log 2>&1 & p=$!
  sleep 0.$(printf %03d $((RANDOM % 900 + 60))); kill -9 -- -$p 2>/dev/null && cut=$((cut + 1)); wait $p 2>/dev/null
  # what a power cut may leave besides: a file with its name and without its content, a cut note, a cut list
  f=$(ls /w/backups/stage/db/*.gz 2>/dev/null | shuf -n 1); [ -z "$f" ] || [ $((i % 4)) != 0 ] || : > $f
  [ $((i % 5)) != 0 ] || [ ! -s /w/backups/stage.made ] || truncate -s -30 /w/backups/stage.made
  [ $((i % 7)) != 0 ] || rm -f /w/backups/stage/SHA256SUMS
  bash /deploy/tests/backup/night.sh > /tmp/n.log 2>&1 || { echo "run after kill $i failed: $(tail -2 /tmp/n.log)"; bad=$((bad+1)); continue; }
  bash /deploy/tests/backup/same.sh > /tmp/s.log 2>&1 || { echo "kill $i: $(cat /tmp/s.log)"; bad=$((bad+1)); }
done
echo "$cut of ${1:-40} runs were cut off, $bad stages afterwards were wrong"
