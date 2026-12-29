#!/bin/bash
# Before a first deployment: what this machine, the names and the way to the host lack. Reads only, changes nothing.
#
#   preflight.sh <host> <public-url> <admin e-mail>       <host>: as ssh knows it
#
# "ok", "FAIL" (has to be settled first), "?" (a person has to look), "-" (a note). Ends with 1 after a FAIL. The host itself is
# looked at by "deploy/remote.sh check", which comes next. Asks Cloudflare's public DNS about the site's name and it and Microsoft's
# public directory about the domain of the address.
# shellcheck disable=SC2015  # ok() never fails
set -uo pipefail
cd "$(dirname "$0")/../../../.." || exit 2
[ $# = 3 ] || { sed -n '4,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
HOST=$1 URL=$2 ADMIN=$3 BAD=0
ok() { echo "ok    $*"; }
bad() { echo "FAIL  $*"; BAD=1; }
look() { echo "?     $*"; }
note() { echo "-     $*"; }
dns() { curl -s -m 15 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=$1&type=$2" | jq -r --argjson t "$3" '.Answer[]? | select(.type == $t) | .data' 2>/dev/null; }

echo "This machine"
for tool in git ssh rsync jq curl openssl; do command -v $tool >/dev/null && ok "$tool" || bad "$tool is missing"; done
command -v jq >/dev/null && command -v curl >/dev/null || { echo "Nothing more can be asked without jq and curl."; exit 1; }
git lfs version >/dev/null 2>&1 && ok "Git LFS" || bad "Git LFS is missing: install git-lfs, then 'git lfs install' and 'git lfs pull' here"
python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' 2>/dev/null && ok "Python 3.11 or newer" || bad "Python 3.11 or newer is missing (for the API test)"
if ! command -v docker >/dev/null; then bad "Docker is missing: the API test runs here, not on the host (SKILL.md, 'No Docker here')"
elif ! docker info >/dev/null 2>&1; then bad "Docker does not run, or this user may not use it"
elif ! docker compose version >/dev/null 2>&1; then bad "Docker has no Compose plugin"
else
  ok "Docker with Compose"
  python3 - <<'PY' && ok "ports 18491 and 18492 are free for the API test" || bad "port 18491 or 18492 is taken: API_TEST_PORT and API_TEST_EDGE_PORT name others"
import socket
for port in (18491, 18492):
    with socket.socket() as one: one.bind(("127.0.0.1", port))
PY
fi 2>/dev/null
if [ -z "$(git status --porcelain 2>/dev/null)" ]; then ok "the files are those of commit $(git rev-parse --short HEAD)"
else bad "files here differ from the commit: only a commit becomes a release ('git status')"; fi

echo "The address $URL"
NAME=${URL#https://}
if [[ ! $URL =~ ^https://[a-z0-9-]+(\.[a-z0-9-]+)+$ ]]; then bad "it has to be https://<name>.<domain>, in small letters, with nothing behind it"
else
  zone=$NAME; servers=
  while [[ $zone == *.*.* ]] && [ -z "$servers" ]; do zone=${zone#*.}; servers=$(dns "$zone" NS 2); done
  if [ -z "$servers" ]; then
    servers=$(dns "$NAME" NS 2)
    if [ -n "$servers" ]; then bad "$NAME is a whole domain: take a name in front of it, such as anser.$NAME"
    else bad "no domain is registered above $NAME, or the DNS did not answer"; fi
  elif grep -qiE '\.ns\.cloudflare\.com\.?$' <<< "$servers"; then
    ok "the domain $zone is at Cloudflare"
    [[ ${NAME%."$zone"} != *.* ]] && ok "one level below it: Cloudflare's free certificate covers it" ||
      bad "$NAME is more than one level below $zone: the free certificate does not cover it. Take <name>.$zone"
    if [ -n "$(dns "$NAME" A 1; dns "$NAME" CNAME 5)" ]; then look "$NAME has a record already: whose? A name that is not yet deployed here has none"
    else ok "the name is free"; fi
  else bad "the domain $zone is not at Cloudflare but at $(head -n 1 <<< "$servers") (SKILL.md, 'No domain at Cloudflare'; nameservers of its own name at Cloudflare are fine)"; fi
fi

echo "Sign-in of $ADMIN"
domain=$(tr '[:upper:]' '[:lower:]' <<< "${ADMIN##*@}")
if [[ ! $ADMIN =~ ^[^@[:space:]]+@[A-Za-z0-9.-]+\.[A-Za-z]+$ ]]; then bad "this is no e-mail address"
else case "$domain" in
  gmail.com) ok "a Gmail address: with Google, audience \"External\"; not with Microsoft" ;;
  googlemail.com | outlook.com | hotmail.com | live.com | msn.com | icloud.com | yahoo.com)
    bad "neither way confirms it: take a work or school address of one Microsoft 365 tenant or Google Workspace, or a gmail.com one" ;;
  *)
    tenant=$(curl -s -m 15 "https://login.microsoftonline.com/$domain/v2.0/.well-known/openid-configuration" | jq -r '.issuer // empty' 2>/dev/null | grep -oE '[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}')
    if [ -n "$tenant" ]; then ok "$domain belongs to a Microsoft tenant"; note "its Directory (tenant) ID, to compare with what Entra shows: $tenant"
    else note "Microsoft knows no tenant for $domain"; fi
    if grep -qiE '\.(google|googlemail)\.com\.?$' <<< "$(dns "$domain" MX 15)"; then ok "the mail of $domain is at Google: so probably a Google Workspace"
    elif [ -z "$tenant" ]; then look "$domain is neither at Microsoft nor with its mail at Google: is this really the address they sign in with there?"; fi ;;
  esac; fi

echo "The way to $HOST"
if out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" true 2>&1 < /dev/null); then ok "ssh gets in without asking; next: deploy/remote.sh check"
else bad "ssh does not get in by itself: $(tail -n 1 <<< "$out"). It needs a key, and one login by hand that accepts the host's key (DEPLOY.md, 'Reaching the host')"; fi
exit $BAD
