#!/bin/bash
# The rules that the site needs at Cloudflare, by API. The same by hand, and why: deploy/DEPLOY.md, "Zone rules"; the expressions are read there.
#
#   zone_rules.sh <hostname> [show]             what is there and what is missing. Changes nothing
#   zone_rules.sh <hostname> apply [--https]    adds the missing ones behind those that are there. Changes and deletes none.
#                                               --https: also "Always Use HTTPS", which is for the whole domain
#
# Never touched: Bot Fight Mode, which is for the whole domain. "show" says whether it is on; it is switched off in the dashboard.
# The API token lies in a file that only its owner reads, ~/.config/anser/cloudflare_api_token or CLOUDFLARE_TOKEN_FILE, and is never printed.
# It needs, for this one zone: Zone Read, Config Rules Edit, Cache Rules Edit, Zone WAF Edit, Zone Settings Edit, Bot Management Read; Cloudflare's
# page on cache rules also names Account Rulesets Edit and Account Filter Lists Edit.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
die() { echo "ERROR: $*" >&2; exit 1; }
NAME=${1:-} DO=${2:-show} HTTPS=${3:-} MISSING=0
[[ $NAME =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ && $DO =~ ^(show|apply)$ && $HTTPS =~ ^(--https)?$ && $# -le 3 ]] || { sed -n '4,7p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
API=${CLOUDFLARE_API:-https://api.cloudflare.com/client/v4}
[[ $API == https://api.cloudflare.com/client/v4 || $API =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || die "CLOUDFLARE_API is for the tests on this machine only"
FILE=${CLOUDFLARE_TOKEN_FILE:-$HOME/.config/anser/cloudflare_api_token}
[ -s "$FILE" ] || die "no token in $FILE. Its owner puts it there (SKILL.md, step 5, 'By API')"
[ -z "$(find -L "$FILE" -perm +077 2>/dev/null || find -L "$FILE" -perm /077)" ] || die "others can read $FILE: chmod 600 it"

ANSWER='' CODE=''
ask() { # method, path [body]: sets CODE and ANSWER. The token goes in by curl's own settings, not by its arguments
  local out
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$(tr -d ' \r\n' < "$FILE")" |
    curl -s -m 30 -K - -X "$1" -w '\n%{http_code}' ${3:+-H 'Content-Type: application/json' --data "$3"} "$API$2") || die "Cloudflare did not answer"
  CODE=${out##*$'\n'} ANSWER=${out%$'\n'*}
}
why() { jq -r '[.errors[]? | "\(.code) \(.message)"] | join("; ")' <<< "$ANSWER" 2>/dev/null; }

# From DEPLOY.md, so that there is one copy of each.
expression() { # which line that begins so
  local found
  found=$(sed -n '/^### Zone rules/,/^### /p' deploy/DEPLOY.md | sed -n 's/^ *//p' | grep -E "$2" | sed -n "$1p")
  [ -n "$found" ] || die "deploy/DEPLOY.md, 'Zone rules', does not have the expression I look for"
  echo "${found//anser.example.com/$NAME}"
}
AGENTS=$(expression 1 '^http\.host eq "') CACHE=$(expression 2 '^http\.host eq "') RATE=$(expression 1 '^starts_with\(')
[[ $AGENTS == *'"/mcp"'*'"/api/agent/"'* && $CACHE == *'"/api/"'* ]] || die "the expressions of deploy/DEPLOY.md stand in another order"

zone=$NAME ID=
while [[ $zone == *.*.* ]] && [ -z "$ID" ]; do
  zone=${zone#*.}; ask GET "/zones?name=$zone"
  [ "$CODE" = 200 ] || die "this token does not read zones ($CODE $(why))"
  ID=$(jq -r '.result[0].id // empty' <<< "$ANSWER")
done
[ -n "$ID" ] || die "this token sees no zone above $NAME"
echo "Zone $zone"

rule() { # phase, name, expression, action, its other fields
  local body set here
  body=$(jq -cn --arg d "$2" --arg e "$3" --arg a "$4" --argjson more "$5" '{description: $d, expression: $e, action: $a} + $more')
  ask GET "/zones/$ID/rulesets/phases/$1/entrypoint"
  case "$CODE" in 200 | 404) ;; *) echo "?     $2: not readable with this token ($CODE $(why))"; MISSING=1; return ;; esac
  set=$(jq -r '.result.id // empty' <<< "$ANSWER")
  here=$(jq -c --arg d "$2" '[.result.rules[]? | select(.description == $d)][0] // empty' <<< "$ANSWER")
  if [ -n "$here" ]; then
    if [ "$(jq --argjson b "$body" '. as $r | (.enabled != false) and ($b | to_entries | all(.key as $k | .value as $v | if ($v | type) == "object" then ($v | to_entries | all(.key as $i | .value as $w | if ($w | type) == "array" then ($r[$k][$i] // [] | sort) == ($w | sort) else $r[$k][$i] == $w end)) else $r[$k] == $v end))' <<< "$here")" = true ]
    then echo "ok    $2"
    else echo "FAIL  $2 is there, but switched off or not as DEPLOY.md has it: look at it in the dashboard"; MISSING=1; fi
    return
  fi
  if [ "$1" = http_ratelimit ] && [ "$(jq '.result.rules // [] | length' <<< "$ANSWER")" -gt 0 ]; then
    echo "?     $2: the domain has a rate limiting rule already, and the free plan allows one. Does it cover /mcp and leave 500 requests in 10 seconds?"; return
  fi
  if [ "$DO" = show ]; then echo "-     $2: missing. Would be added behind $(jq '.result.rules // [] | length' <<< "$ANSWER") others:"; jq . <<< "$body" | sed 's/^/        /'; MISSING=1; return; fi
  if [ -n "$set" ]; then ask POST "/zones/$ID/rulesets/$set/rules" "$body"
  else ask POST "/zones/$ID/rulesets" "$(jq -cn --arg p "$1" --argjson r "$body" '{name: "default", kind: "zone", phase: $p, rules: [$r]}')"; fi
  if [ "$CODE" = 200 ] && [ "$(jq .success <<< "$ANSWER")" = true ]; then echo "ok    $2: added"
  else echo "FAIL  $2: Cloudflare refused it ($CODE $(why))"; MISSING=1; fi
}
rule http_config_settings "anser agents" "$AGENTS" set_config '{"action_parameters": {"bic": false}}'
rule http_request_cache_settings "anser no cache" "$CACHE" set_cache_settings '{"action_parameters": {"cache": false}}'
rule http_ratelimit "anser mcp" "$RATE" block '{"ratelimit": {"characteristics": ["cf.colo.id", "ip.src"], "period": 10, "requests_per_period": 500, "mitigation_timeout": 10}}'

ask GET "/zones/$ID/settings/always_use_https"
https=$(jq -r '.result.value // empty' <<< "$ANSWER")
if [ "$https" = off ] && [ "$DO$HTTPS" = apply--https ]; then ask PATCH "/zones/$ID/settings/always_use_https" '{"value": "on"}'; https=$(jq -r '.result.value // empty' <<< "$ANSWER"); fi
case "$https" in
  on) echo "ok    Always Use HTTPS" ;;
  off) echo "-     Always Use HTTPS is off. It is for the whole domain: 'apply --https', once every other site of it can do https"; MISSING=1 ;;
  *) echo "?     Always Use HTTPS: not readable with this token ($CODE $(why))"; MISSING=1 ;;
esac
ask GET "/zones/$ID/bot_management"
case "$(jq -r '.result.fight_mode' <<< "$ANSWER" 2>/dev/null)" in
  false) echo "ok    Bot Fight Mode is off" ;;
  true) echo "FAIL  Bot Fight Mode is on: agents cannot get through. It is for the whole domain: DEPLOY.md, 'Zone rules', point 1"; MISSING=1 ;;
  *) echo "?     Bot Fight Mode: not readable with this token. Look: Security > Settings"; MISSING=1 ;;
esac
echo "?     AI crawler and agent policies: only the dashboard shows them (Security > Settings: Agent on Allow)"
exit $MISSING
