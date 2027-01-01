# sealed_by_us, with a database that runs, is down, or dies between two questions or in the middle of one. Docker is made up:
# "exec" goes by $DIES, "run" is a container of its own and always answers.
set -uo pipefail
W=$(mktemp -d); P=p RELEASE=/r DB=db RESTORE=$W/r SECRET=ours; mkdir "$RESTORE"; echo 'abc  db/one' > "$RESTORE/SHA256SUMS"
db_image() { echo image; }
docker() {
  local n; echo "$1" >> "$W/asked"
  case $1 in
    exec) n=$(grep -c '^exec$' "$W/asked"); shift 3
      case $DIES in
        never) "$@" ;;
        always) cat > /dev/null; echo 'the container is restarting' >&2; return 1 ;;
        later) if [ "$n" = 1 ]; then "$@"; else cat > /dev/null; return 137; fi ;;
        midway) "$@" | head -c 20; return 137 ;;
        quietly) "$@" | head -c 20 ;;
      esac ;;
    run) shift; while [ "$1" != --entrypoint ]; do shift; done; set -- "$2" "${@:4}"; "$@" ;;
  esac
}
eval "$(sed -n '/^in_db() {/p; /^sealed_by_us() {/,/^}/p' /deploy/backup.sh)"; eval "$(sed -n '/^proof() {/,/^}/p' /deploy/backup_stage.sh)"
check() { # what, expected answer, expected containers of its own
  local said got; : > "$W/asked"; said=$( (sealed_by_us) 2>&1) && got=ours || got=another
  if [ "$got" = "$2" ] && grep -qxE "$3" <<< "$(grep -c '^run$' "$W/asked")" && [ -z "$said" ]; then echo "ok $1"; else echo "BAD $1: $got, $(xargs < "$W/asked"), $said"; fi
}
sealed() { (SECRET=$1; in_db() { "$@"; }; proof "$RESTORE/SHA256SUMS" "$2") > "$RESTORE/SEAL"; }
for DIES in never always later midway quietly; do
  case $DIES in never) own=0 ;; *) own='[12]' ;; esac
  sealed ours anser; check "database dies $DIES: ours" ours "$([ $DIES = later ] && echo 0 || echo "$own")"
  sealed ours yanshu; check "database dies $DIES: ours, of the name before" ours "$own"
  sealed theirs anser; check "database dies $DIES: of another secret" another "$own"
  sealed ours anser; echo 'abd  db/one' > "$RESTORE/SHA256SUMS"; check "database dies $DIES: changed afterwards" another "$own"; echo 'abc  db/one' > "$RESTORE/SHA256SUMS"
done
DB='' DIES=never; sealed ours anser; check "no database at all: ours" ours 1; hasnt=$(grep -c '^exec$' "$W/asked"); [ "$hasnt" = 0 ] && echo "ok and none is asked" || echo "BAD it asked $hasnt"
sealed theirs anser; check "no database at all: of another secret" another 2
rm "$RESTORE/SEAL"; check "no seal" another 0
rm -r "$W"
