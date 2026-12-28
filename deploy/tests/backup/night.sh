. /deploy/tests/backup/box.sh; dump
s=$(date +%s%N); if make_stage "${1:-}" more; then echo "stage made in $((($(date +%s%N) - s) / 1000000)) ms: $(ls /w/db/out | grep -c gz) new of $(ls $STAGE/db | wc -l) files"; else echo "no stage"; exit 1; fi
