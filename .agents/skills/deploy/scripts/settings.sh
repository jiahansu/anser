#!/bin/bash
# Puts settings that are no secret into ~/anser/.env on the host, over the lines that are there. Shows no line of the file.
#
#   settings.sh NAME=value...                              then: deploy/remote.sh up
#
# Refuses secrets: their owner puts them there, past every agent (SKILL.md). The host: ANSER_DEPLOY_HOST, or private/deploy.env.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
die() { echo "ERROR: $*" >&2; exit 1; }
[ $# != 0 ] || { sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
names='' lines=''
for one in "$@"; do
  name=${one%%=*} value=${one#*=}
  [[ $one == *=* && $name =~ ^[A-Z][A-Z0-9_]*$ ]] || die "not NAME=value: $name"
  case "$name" in
    POSTGRES_PASSWORD | ANSER_KEY_SECRET | ANSER_AUTH_MICROSOFT_CLIENT_SECRET | ANSER_AUTH_GOOGLE_CLIENT_SECRET | TUNNEL_TOKEN)
      die "$name is a secret. Its owner writes it into the file on the host, in a terminal of their own." ;;
  esac
  grep -qE "^#?$name=" .env.example || die "$name is no setting of .env.example"
  [[ $value != *[$'\n\r\'']* ]] || die "$name: a value on one line, without a single quote"
  if [[ $value =~ ^[A-Za-z0-9_./:@,-]*$ ]]; then lines+="$name=$value"$'\n'; else lines+="$name='$value'"$'\n'; fi
  names+="${names:+|}$name"
done
host=${ANSER_DEPLOY_HOST:-}
if [ -z "$host" ]; then
  private=$(deploy/private.sh)
  [ ! -f "$private/deploy.env" ] || host=$(sed -n 's/^ANSER_DEPLOY_HOST=//p' "$private/deploy.env" | tail -n 1)
fi
[[ $host =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ]] || die "Which host? A line ANSER_DEPLOY_HOST=<host> in private/deploy.env"
# shellcheck disable=SC2016
printf '%s' "$lines" | ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'umask 077; cd anser && [ -s .env ] || { echo "ERROR: no ~/anser/.env there: first deploy/remote.sh setup" >&2; exit 1; }
  new=$(mktemp .env.XXXXXX) && { grep -vE "^('"$names"')=" .env; cat; } > "$new" && mv "$new" .env'
echo "Set on $host: ${names//|/, }. Then: deploy/remote.sh up"
