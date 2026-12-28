#!/bin/bash
# Tests of the packaging files, on this machine only: nothing here reaches the real host, Cloudflare, or this user's own
# SSH, cron and Docker settings.
#   run.sh               lint, nginx, guard, gate, host, backup, release, rollback: in parallel (about a minute)
#   run.sh real          the real images: build, an agent's join, a public agent, a file, pages and CSP in Chromium, restore, crash
#   run.sh platforms     our three images, built and started once for linux/amd64 and once for linux/arm64
#   run.sh <group>...    any of them
#   SHOW=1 run.sh ...    also the checks that passed
#   TIMES=1 run.sh ...   also how long each remote.sh command took
# host.sh never runs with this machine's own tools: tests/host/ is a Linux container that plays the host (GNU tools,
# bash, sshd, cron or systemd, the Docker CLI on this machine's Docker socket), and remote.sh reaches it from here with
# the real ssh and rsync. "backup" plays a host with systemd and without cron (a user timer), "gate" one with both, as
# most servers are, the others one with cron alone.
# Beside every pretended host stands another project's container, volume, network and images: no command may touch them.
# Needs Docker, git, Git LFS, jq, ssh, rsync, for "guard" gitleaks; "real" also needs frontend/node_modules with Playwright's Chromium. Uses the
# projects yanshu-dev-deploy-*, removed at the end. "code" is tested from repositories of its own in a temporary
# folder: this repository is only read.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
TESTS_DIR=$PWD; ROOT=$(cd ../.. && pwd)
WORK=$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd -P)/yanshu-deploy.XXXXXX") || exit 1
# No git command of a test looks for a repository above its own folder.
export GIT_CEILING_DIRECTORIES=$WORK
# Nor for this machine's own private/ folder and host: a test that wants one makes it.
export YANSHU_PRIVATE_DIR='' YANSHU_DEPLOY_HOST=pretended
GIT=(git -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false -c core.hooksPath=/dev/null)
FAILS=0
is() { # what expected actual
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$2], got [$3]"; FAILS=$((FAILS + 1)); fi
}
has() { # what pattern text
  if grep -qE -- "$2" <<< "$3"; then echo "ok   $1"; else echo "FAIL $1: no [$2] in:"; tail -n 25 <<< "$3" | cut -c1-300 | sed 's/^/     /'; FAILS=$((FAILS + 1)); fi
}
hasnt() { if grep -qE -- "$2" <<< "$3"; then echo "FAIL $1: found [$2]"; FAILS=$((FAILS + 1)); else echo "ok   $1"; fi; }
picture() { # file: a small PNG that no other one equals
  python3 -c 'import os, struct, sys, zlib
part = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
rows = b"".join(b"\0" + os.urandom(90) for _ in range(8))
open(sys.argv[1], "wb").write(b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", 30, 8, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(rows)) + part(b"IEND", b""))' "$1"
}
own_logo() { # source folder: what an installation keeps in its private/ folder
  mkdir -p "$1/private/brand"
  echo '{"name": "Example Ltd.", "logo": "logo.png", "width": 192}' > "$1/private/brand/brand.json"
  picture "$1/private/brand/logo.png"; echo x > "$1/private/brand/.DS_Store"
  export YANSHU_PRIVATE_DIR=$1/private
}
exists() { if [ -e "$1" ]; then echo yes; else echo no; fi; }
ran() { # what expected-status status output: a command's result, with its last lines when it is the wrong one
  is "$1" "$2" "$3"
  [ "$2" = "$3" ] || tail -n 45 <<< "$4" | cut -c1-300 | sed 's/^/     /'
}
# Everything a project left behind, also the images that "down --rmi local" keeps because they have a name, and the
# pretended host with its home folder.
clean() {
  local p=$1 found
  found=$(docker ps -aq --filter "label=com.docker.compose.project=$p"; docker ps -aq --filter "name=^$p-")
  [ -z "$found" ] || echo "$found" | xargs docker rm -fv >/dev/null 2>&1
  found=$(docker volume ls -q | grep -E "^$p(_|-linux_home$)")
  [ -z "$found" ] || echo "$found" | xargs docker volume rm -f >/dev/null 2>&1
  found=$(docker network ls --format '{{.Name}}' | grep "^${p}_")
  [ -z "$found" ] || echo "$found" | xargs docker network rm >/dev/null 2>&1
  found=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$p-")
  [ -z "$found" ] || echo "$found" | xargs docker rmi -f >/dev/null 2>&1
  docker image prune -f --filter "label=com.docker.compose.project=$p" >/dev/null 2>&1
}

# The pins of images that come from elsewhere, as "<name>:<tag>@sha256:<digest>".
pins() { grep -hoE '[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}' "$ROOT/backend/Dockerfile" "$ROOT/frontend/Dockerfile" "$ROOT/deploy/age/Dockerfile" "$ROOT/docker-compose.yml" | sort -u; }

lint() {
  local out f d=$WORK/lint cache
  out=$(docker run -q --rm -v "$ROOT/deploy:/mnt:ro" koalaman/shellcheck:v0.12.0 remote.sh host.sh snapshot.sh private.sh tests/run.sh tests/host/start.sh tests/host/docker.sh 2>&1); is "shellcheck" "" "$out"
  out=$(docker run -q --rm -v "$ROOT/.githooks:/mnt:ro" koalaman/shellcheck:v0.12.0 guard setup 2>&1); is "shellcheck .githooks" "" "$out"
  out=$(docker run -q --rm -i koalaman/shellcheck:v0.12.0 - < "$ROOT/backend/docker-entrypoint.sh" 2>&1); is "shellcheck entrypoint" "" "$out"
  for f in backend frontend deploy/age; do
    out=$(docker run -q --rm -i hadolint/hadolint:v2.17.0 < "$ROOT/$f/Dockerfile" 2>&1); is "hadolint $f" "" "$out"
  done
  # The stand-in for the host takes Ubuntu's packages as they come.
  out=$(docker run -q --rm -i hadolint/hadolint:v2.17.0 hadolint --ignore DL3008 - < "$TESTS_DIR/host/Dockerfile" 2>&1); is "hadolint tests/host" "" "$out"
  out=$(grep -hE '^FROM |^ +image: ' "$ROOT/backend/Dockerfile" "$ROOT/frontend/Dockerfile" "$ROOT/deploy/age/Dockerfile" "$ROOT/docker-compose.yml" |
    grep -vE '@sha256:[0-9a-f]{64}( AS [a-z]+)?$|image: \$\{COMPOSE_PROJECT_NAME\}-')
  is "every image from elsewhere is named by digest" "" "$out"
  # The host builds for its own processor: a pin must name the list of all platforms, not the image of one. What a
  # registry holds under a digest never changes, so each answer is asked for once and kept.
  cache=$(cd "${TMPDIR:-/tmp}" && pwd -P)/yanshu-deploy-pins; mkdir -p "$cache"
  for f in $(pins); do
    [ -s "$cache/${f##*:}" ] || { docker buildx imagetools inspect --raw "$f" > "$d.pin" 2>/dev/null && mv "$d.pin" "$cache/${f##*:}"; }
  done
  out=$(pins | python3 -c '
import hashlib, json, pathlib, sys
cache = pathlib.Path(sys.argv[1]); bad = []
for pin in sys.stdin.read().split():
    digest = pin.rsplit(":", 1)[1]; file = cache / digest
    if not file.exists(): bad.append(f"{pin}: the registry did not answer"); continue
    raw = file.read_bytes(); doc = json.loads(raw)
    if hashlib.sha256(raw).hexdigest() != digest: bad.append(f"{pin}: the answer is not what the digest names")
    if "manifests" not in doc: bad.append(f"{pin}: the digest of one platform, not of the list"); continue
    have = {m["platform"]["os"] + "/" + m["platform"]["architecture"] for m in doc["manifests"] if "platform" in m}
    bad += [f"{pin}: no {want}" for want in ("linux/amd64", "linux/arm64") if want not in have]
print("; ".join(bad))' "$cache")
  is "every pin is the digest of the list of platforms, with linux/amd64 and linux/arm64 in it" "" "$out"
  is "and there are seven of them" 7 "$(pins | wc -l | tr -d ' ')"
  has "the default timeout of ordinary routes is 60 s" 'YANSHU_API_TIMEOUT=60s' "$(cat "$ROOT/frontend/Dockerfile")"
  is "nginx gives up connecting to a backend that is gone after 5 s" 1 "$(grep -c '^ *proxy_connect_timeout 5s;' "$ROOT/frontend/nginx.conf")"

  # host.sh is for the Linux host only; there is no second way through it for another system.
  out=$(/bin/bash "$ROOT/deploy/host.sh" check 2>&1); f=$?
  if [ "$(uname -s)" != Linux ] || [ "${BASH_VERSINFO[0]}" -lt 4 ]; then
    is "host.sh refuses to run on this machine" 1 $f; has "and names remote.sh" 'host.sh is the side of the Linux host.*remote.sh' "$out"
  fi
  # A shared host: nothing is removed or cleaned that is not named as ours.
  # shellcheck disable=SC2016
  out=$(grep -nE 'prune|docker (system|builder|container) |compose[^|;&]* down|--rmi|--volumes|docker (rm|kill|stop|restart|update) ' "$ROOT/deploy/host.sh" "$ROOT/deploy/remote.sh" |
    grep -vE 'docker image prune -f --filter "\$OURS"|:[0-9]+:prune\(\) \{|:[0-9]+: +prune$|:[0-9]+:#')
  is "the scripts prune only images with the project's label, and remove no container, network or cache by hand" "" "$out"
  out=$(git -C "$ROOT" grep -n -i -E --untracked 'launchd|launchctl|filevault|pmset|sysadminctl|docker desktop|\.plist' -- . \
    ':!doc/protocol_survey.md' ':!deploy/tests/run.sh' ':!*.lock' ':!*package-lock.json' | cut -c1-160)
  is "the host is a Linux machine: nothing speaks of a mechanism of macOS" "" "$out"

  # The runbooks: what section 11 asks of them.
  has "DEPLOY.md: a look at the host first, the administrator's part, the reboot test before acceptance" \
    '## 1\. A look at the host.*## 2\. What the administrator of the host confirms.*## 6\. Reboot test, or its stand-in.*## 7\. Acceptance' "$(grep '^## ' "$ROOT/deploy/DEPLOY.md" | tr '\n' ' ')"
  for f in 'Bot Fight Mode: off' '"/api/agent/"' '"/files/"' 'Bypass cache' 'Rate limiting rule' 'Tunnel Health Alert' 'A restart while agents wait' \
           'YANSHU_RESTART_GAP_SECONDS' 'hold the Docker socket' 'run_api_tests.py' 'A file from one agent to another' 'YANSHU_AUTH_MICROSOFT_CERTIFICATE_FILE' \
           'systemctl is-enabled docker' 'passphrase' 'power cut' 'sudo loginctl enable-linger' 'sudo systemctl restart docker' 'Which of the two was done' \
           'outbound address' 'COMPOSE_PROJECT_NAME' 'usermod -aG docker' 'ProxyJump' 'max_parallel_jobs' 'cron/output' 'approved domains' 'INSTALLED'; do
    has "DEPLOY.md: $f" "$f" "$(cat "$ROOT/deploy/DEPLOY.md")"
  done
  for f in 'Tests before a release' 'Files that agents and people share' 'A shared host' 'Moving to another machine' 'The database does not start' \
           'The disk or the machine is lost' "A user's computer is lost" 'When someone leaves the company' 'Every quarter: raise the pinned images'; do
    has "OPERATIONS.md: $f" "^## $f" "$(cat "$ROOT/deploy/OPERATIONS.md")"
  done

  # What GitHub shows, in three languages: the same parts, commands, files and film in all, and no picture or file that is missing.
  out=$(python3 - "$ROOT" <<'PY'
import pathlib, re, sys
root = pathlib.Path(sys.argv[1]); bad = []; seen = {}
for name in ("README.md", "README.zh-TW.md", "README.zh-CN.md"):
    text = (root / name).read_text(); shown = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    commands = re.findall(r"^```\w*\n(.*?)^```", shown, re.M | re.S)
    prose = re.sub(r"^```.*?^```", "", shown, flags=re.M | re.S)
    named = set(re.findall(r"`([\w./-]+)`", prose)); pictures = re.findall(r"!\[[^]]*\]\(([^)]+)\)", shown)
    bad += [f"{name}: {f} is missing" for f in [*pictures, *(n for n in named if "/" in n and not n.startswith("/") or n.endswith(".md"))] if not (root / f).exists()]
    if "YOUTUBE_ID" in shown: bad.append(f"{name}: the film has no id yet")
    seen[name] = {
        "parts": re.findall(r"^(#+) ", prose, re.M), "points": len(re.findall(r"^(?:- |\d\. )", prose, re.M)),
        "commands": [[line for line in block.splitlines() if not line.startswith("#")] for block in commands],
        "files and names": named - {"README.md"}, "pictures": [re.sub(r"\.(en|zh-TW|zh-CN)\.", ".", p) for p in pictures],
        "film shown": "youtube.com/watch" in shown, "links": len(re.findall(r"\]\(", shown)),
    }
one = seen.pop("README.md")
bad += [f"{what} differ: {one[what]} / {name}: {two[what]}" for name, two in seen.items() for what in one if one[what] != two[what]]
print("; ".join(bad))
PY
  ); is "README.md, README.zh-TW.md and README.zh-CN.md say the same" "" "$out"

  mkdir -p "$d/deploy"; cp "$ROOT/docker-compose.yml" "$d/"; cp "$ROOT/deploy/compose.local.yml" "$d/deploy/"; : > "$d/.env"; : > "$d/bare.env"
  cfg() { (cd "$d" && docker compose --env-file "$1" -f docker-compose.yml "${@:2}"); }
  out=$(cfg bare.env config -q 2>&1); is "compose refuses missing settings" 1 $?
  printf '%s=x\n' POSTGRES_PASSWORD YANSHU_KEY_SECRET YANSHU_PUBLIC_URL YANSHU_ADMIN_EMAIL TUNNEL_TOKEN > "$d/full.env"
  cfg full.env --profile tunnel --profile tools config --format json > "$d/production.json" 2>/dev/null; is "compose config is valid" 0 $?
  cfg full.env -f deploy/compose.local.yml config --format json > "$d/local.json" 2>/dev/null; is "and with the local port" 0 $?
  echo COMPOSE_PROJECT_NAME=other-name >> "$d/full.env"
  cfg full.env --profile tunnel --profile tools config --format json > "$d/renamed.json" 2>/dev/null; is "and under another project name" 0 $?
  echo YANSHU_DEV_LOGIN=true >> "$d/full.env"
  out=$(cfg full.env config -q 2>&1); is "compose refuses the developer sign-in together with a tunnel token" 1 $?
  has "and says which two" 'YANSHU_DEV_LOGIN and TUNNEL_TOKEN are both set' "$out"
  out=$(python3 - "$d" "$ROOT" <<'PY'
import json, pathlib, re, sys
d = pathlib.Path(sys.argv[1]); root = pathlib.Path(sys.argv[2]); bad = []
whole = json.loads((d / "production.json").read_text()); c = whole["services"]
local = json.loads((d / "local.json").read_text())["services"]
renamed = json.loads((d / "renamed.json").read_text())
for name in ("db", "backend", "web", "tunnel"):
    s = c[name]
    if s.get("restart") != "unless-stopped": bad.append(f"{name}: restart {s.get('restart')}")
    if s.get("labels", {}).get("com.centurylinklabs.watchtower.enable") != "false": bad.append(f"{name}: no label for image updaters")
    if "healthcheck" not in s and name != "backend": bad.append(f"{name}: no health check")
# A shared host: no port of the host, no name that another project could have, no share in the host's own network,
# processes or devices, and of the host's files only the folder of secrets and, to be read, that of the logo.
folders = {"backend": ["/run/yanshu"], "web": ["/usr/share/nginx/html/brand"]}
for name, s in c.items():
    if s.get("ports"): bad.append(f"{name}: publishes a host port in production")
    if "container_name" in s: bad.append(f"{name}: a fixed container name")
    if s.get("network_mode") == "host" or s.get("pid") or s.get("ipc") or s.get("privileged") or s.get("devices"): bad.append(f"{name}: shares the host")
    binds = [(v["source"], v["target"], v.get("read_only", False)) for v in s.get("volumes", []) if v["type"] == "bind"]
    if [t for _, t, _ in binds] != folders.get(name, []) or not all(r for _, _, r in binds): bad.append(f"{name}: host folders {binds}")
for doc, project in ((whole, "yanshu"), (renamed, "other-name")):
    names = [v["name"] for v in doc["volumes"].values()] + [n["name"] for n in doc["networks"].values()]
    names += [s["image"].split(":")[0] for s in doc["services"].values() if "build" in s]
    if doc["name"] != project or [n for n in names if not re.match(re.escape(project) + "[_-]", n)]: bad.append(f"names outside the project {project}: {names}")
ports = [(n, p["host_ip"], p["published"]) for n, s in local.items() for p in s.get("ports", [])]
if ports != [("web", "127.0.0.1", "18100")]: bad.append(f"local run publishes {ports}")
for name in ("db", "backend", "web"):
    if c[name]["environment"].get("TUNNEL_TOKEN"): bad.append(f"{name} sees TUNNEL_TOKEN")
if set(c["tunnel"]["networks"]) != {"edge"} or "edge" in c["db"]["networks"]: bad.append("networks")
# What agents share lies in a named volume; nginx and the backend take one limit from one line of .env.
if not any(v["type"] == "volume" and v["source"] == "files" and v["target"] == "/data/files" for v in c["backend"]["volumes"]): bad.append("backend: no volume for files")
if c["web"]["environment"].get("YANSHU_FILE_MAX_MB") != "50": bad.append("web: file limit")
# The backend reads the folder of secrets as a member of a group that host.sh names; without one, its own.
if c["backend"].get("group_add") != ["10001"]: bad.append(f"backend: group_add {c['backend'].get('group_add')}")
# Names in our files are settings somebody reads.
fields = re.findall(r"^    ([a-z_]+): [^=\n]+(?:= (?:Field\()?([^,\s)]+))?", (root / "backend/app/settings.py").read_text(), re.M)
known = {"YANSHU_" + name.upper(): {"False": "0", "None": ""}.get(default, default) for name, default in fields}
known["YANSHU_DUMP_ACCESS"] = "0"  # read by nginx.conf
example = (root / ".env.example").read_text()
ours = (root / "docker-compose.yml").read_text() + (root / "deploy/compose.local.yml").read_text() + (root / "deploy/host.sh").read_text()
names = set(re.findall(r"^#?([A-Z][A-Z0-9_]+)=", example, re.M))
used = {n for n in names if n.startswith("YANSHU_")} | {k for k in c["backend"]["environment"] if k.startswith("YANSHU_")}
bad += [f"unknown setting {k}" for k in used - set(known)]
bad += [f"{n} is read by nothing" for n in names if not n.startswith("YANSHU_") and n not in ours]
for k, v in re.findall(r"^#([A-Z][A-Z0-9_]+)=(.*)$", example, re.M):
    default = known.get(k) if k.startswith("YANSHU_") else (re.findall(r"\$\{%s:-([^}]*)\}" % k, ours) or [None])[0]
    if default != v: bad.append(f"{k}: the default is {default}, not {v}")
print("; ".join(sorted(bad)))
PY
  ); is "compose: restart policy, labels, networks, volume for files, settings; of the host only the folders of secrets and of the logo; every name inside the project" "" "$out"
  has "the folder for files belongs to the backend's user" 'install -d -o yanshu -g yanshu -m 700 /data/files' "$(cat "$ROOT/backend/Dockerfile")"
}

nginx() {
  local p=yanshu-dev-deploy-nginx env=$WORK/nginx.env net=10.213.81 url=http://127.0.0.1:18181 out t i pids
  mkdir -p "$WORK/nginx-secrets"
  stubbed() { YANSHU_SECRETS_DIR=$WORK/nginx-secrets docker compose -p $p --project-directory "$ROOT" --env-file "$env" -f "$ROOT/docker-compose.yml" -f "$TESTS_DIR/compose.stub.yml" -f "$ROOT/deploy/compose.local.yml" "$@"; }
  printf '%s\n' POSTGRES_PASSWORD=x YANSHU_KEY_SECRET=x YANSHU_PUBLIC_URL=http://yanshu.example.com YANSHU_ADMIN_EMAIL=admin@example.com \
    NET_PREFIX=$net WEB_PORT=18181 MCP_CONNECTIONS_PER_ADDRESS=2 EVENT_CONNECTIONS_PER_ADDRESS=3 YANSHU_FILE_MAX_MB=2 > "$env"
  clean $p; trap 'clean '$p EXIT
  code() { curl -s -o /dev/null -m "${T:-10}" -w '%{http_code}' "$@"; }
  reachable() { for i in $(seq 40); do [ "$(code $url/api/x)" = 200 ] && return; sleep 0.5; done; }
  stubbed up -d --build --no-deps web >"$WORK/nginx.log" 2>&1 || { cat "$WORK/nginx.log"; is "nginx starts" 0 1; return; }
  sleep 1

  out=$(curl -s -i "$url/api/x?code=one-time-code")
  has "nginx starts without a backend and answers 503 as JSON" '^HTTP/1.1 503' "$out"
  has "503 body" '"code":"UNAVAILABLE"' "$out"; has "503: when to try again" '^Retry-After: 10' "$out"
  hasnt "a failed request leaves no query string in the log" 'one-time-code' "$(stubbed logs web 2>&1)"
  out=$(curl -s -i "$url/files/dl/t0")
  has "a file link without a backend: 503 as JSON too" '^HTTP/1.1 503' "$out"; has "503 body" '"code":"UNAVAILABLE"' "$out"
  stubbed up -d --build --no-deps --wait backend >>"$WORK/nginx.log" 2>&1
  t=$SECONDS; reachable; t=$((SECONDS - t))
  is "nginx finds it within seconds, also where the name server fails while it is away" yes "$([ "$t" -le 8 ] && echo yes || echo "$t s")"
  out=$(curl -s -i $url/api/x)
  has "nginx finds the backend when it appears" '^HTTP/1.1 200' "$out"
  has "API is never cached" '^Cache-Control: no-store' "$out"
  is "long response headers pass" 200 "$(code $url/api/long-header)"

  # In this test ordinary routes give up after 4 s; in the image after 60 s.
  ( t=$SECONDS; out=$(curl -s -m 20 $url/api/hang); echo "$((SECONDS - t)) $out" > "$WORK/hang" ) &
  pids=$!
  ( curl -s -m 20 -X POST -d '{}' "$url/mcp?silent=7" > "$WORK/held" ) & pids="$pids $!"
  ( curl -s -m 20 "$url/api/events?silent=7" > "$WORK/stream" ) & pids="$pids $!"
  # File links: silent for longer than that, and slow in both directions (2 MB is the limit in this test).
  head -c 2097152 /dev/urandom > "$WORK/2mb"; { cat "$WORK/2mb"; echo; } > "$WORK/2mb+1"
  ( curl -s -m 20 "$url/files/dl/t1?silent=6" > "$WORK/file-silent" ) & pids="$pids $!"
  ( curl -s -m 20 -T "$WORK/2mb" "$url/files/up/t2?silent=6" > "$WORK/file-sent" ) & pids="$pids $!"
  ( curl -s -m 30 --limit-rate 400k -T "$WORK/2mb" "$url/files/up/t3" > "$WORK/file-slow" ) & pids="$pids $!"
  ( curl -s -m 30 --limit-rate 500k -o "$WORK/file-big" "$url/files/dl/t4?mb=3" ) & pids="$pids $!"
  # A download for the web page is an ordinary route.
  ( curl -s -m 30 --limit-rate 500k -o "$WORK/file-web" "$url/api/files/f-abc?mb=3" ) & pids="$pids $!"

  # From the published port: every client header is a claim.
  out=$(curl -s -H 'CF-Connecting-IP: 203.0.113.9' -H 'X-Forwarded-For: 203.0.113.9' -H 'X-Forwarded-Proto: https' $url/api/x)
  hasnt "client address cannot be forged from outside the tunnel" '203\.0\.113\.9' "$out"
  has "local requests are http" '"X-Forwarded-Proto": "http"' "$out"
  # From the tunnel's address.
  tun() { docker run --rm --network ${p}_edge --ip $net.10 --entrypoint curl nginx:1.30.9-alpine -s "$@"; }
  out=$(tun -i -H 'CF-Connecting-IP: 203.0.113.9' -H 'X-Forwarded-For: 198.51.100.1' -H 'Host: yanshu.example.com' http://web:8080/api/x)
  has "tunnel: client address" '"X-Forwarded-For": "203\.0\.113\.9"' "$out"
  hasnt "tunnel: no other address gets through" '198\.51\.100\.1|Connecting' "$out"
  has "tunnel: https" '"X-Forwarded-Proto": "https"' "$out"
  has "tunnel: host name" '"Host": "yanshu.example.com"' "$out"
  has "tunnel: HSTS" '^Strict-Transport-Security: max-age' "$out"
  out=$(docker run --rm --network ${p}_edge --ip $net.77 --entrypoint curl nginx:1.30.9-alpine -s -H 'CF-Connecting-IP: 203.0.113.9' http://web:8080/api/x)
  hasnt "another container on that network is not trusted" '203\.0\.113\.9' "$out"

  # The developer sign-in: only from this machine, never through the tunnel.
  has "developer sign-in reaches the backend locally" '/api/auth/dev' "$(curl -s -X POST -d '{}' $url/api/auth/dev)"
  out=$(tun -i -X POST -d '{}' -H 'CF-Connecting-IP: 203.0.113.9' http://web:8080/api/auth/dev)
  has "developer sign-in is refused through the tunnel" '^HTTP/1.1 404' "$out"; has "as JSON" '"code":"NOT_FOUND"' "$out"

  # A public agent's key travels in this header.
  has "agent key reaches the web API" '"Authorization": "Bearer ak_test"' "$(curl -s -H 'Authorization: Bearer ak_test' $url/api/agent/wake)"
  has "agent key reaches MCP" '"Authorization": "Bearer ak_test"' "$(curl -s -X POST -d '{}' -H 'Authorization: Bearer ak_test' $url/mcp)"

  # Events must arrive one by one, not at the end.
  t=$(curl -sN $url/api/events | python3 -uc '
import sys, time
at = [time.monotonic() for line in iter(sys.stdin.readline, "") if line.startswith("data")]
print("spread" if len(at) == 4 and at[-1] - at[0] > 2.5 else at)')
  is "event stream is not buffered" spread "$t"
  out=$(curl -sN -m 10 -X POST -d '{}' "$url/mcp?wait=3")
  has "held MCP call: keep-alives" '^: ping' "$out"
  has "held MCP call: result" '"result"' "$out"

  out=$(curl -s -i $url/groups/g-abc)
  has "SPA route" '<div id=app>' "$out"
  has "page is revalidated" '^Cache-Control: no-cache' "$out"
  has "CSP: scripts from this site only" "^Content-Security-Policy: .*script-src 'self';" "$out"
  hasnt "CSP: no inline or eval scripts" "script-src[^;]*unsafe" "$out"
  is "CSP: one other address, the player's, and only for frames" "frame-src https://www.youtube-nocookie.com/embed/" \
    "$(grep -i '^content-security-policy:' <<< "$out" | tr -d '\r' | sed 's/^[^:]*: //' | tr ';' '\n' | sed 's/^ *//' | grep -E '[a-z]+://|\*| https?:( |$)')"
  has "CSP: videos and sounds from this site only" "^Content-Security-Policy: .*; media-src 'self';" "$out"
  has "links to other sites learn nothing of ours" '^Referrer-Policy: same-origin' "$out"
  has "no framing" "frame-ancestors 'none'" "$out"
  has "no search engine lists it" '^X-Robots-Tag: noindex' "$out"
  has "nosniff" '^X-Content-Type-Options: nosniff' "$out"
  hasnt "no HSTS on plain http" '^Strict-Transport' "$out"
  hasnt "no nginx version" '^Server: nginx/' "$out"
  out=$(curl -s -i $url/assets/index-abc123.js)
  has "hashed files are cached for a year" '^Cache-Control: public, max-age=31536000, immutable' "$out"
  has "security headers on files too" '^X-Content-Type-Options: nosniff' "$out"
  is "missing hashed file" 404 "$(code $url/assets/gone.js)"
  is "no OAuth metadata" 404 "$(code $url/.well-known/oauth-protected-resource/mcp)"
  out=$(curl -s -i $url/brand/brand.json)
  has "the logo's folder is mounted, not in the image; as it comes it names none" '^{}$' "$out"
  has "as JSON" '^Content-Type: application/json' "$out"; has "asked for anew at each visit" '^Cache-Control: no-cache' "$out"
  has "with the security headers" "^Content-Security-Policy: default-src 'none'" "$out"; is "a picture that is missing is no page" 404 "$(code $url/brand/gone.png)"
  # A phone's home screen: names without a hash, so every use asks again.
  out=$(curl -sI $url/site.en.webmanifest)
  has "manifest type" '^Content-Type: application/manifest\+json' "$out"; has "and it is revalidated" '^Cache-Control: no-cache' "$out"
  out=$(curl -sI $url/apple-touch-icon.png)
  has "home screen icon: type" '^Content-Type: image/png' "$out"; has "and it is revalidated" '^Cache-Control: no-cache' "$out"
  has "CSP: both may be loaded from this site" "^Content-Security-Policy: .*img-src 'self'.*manifest-src 'self'" "$out"

  # shellcheck disable=SC2086
  wait $pids
  read -r t out < "$WORK/hang"
  has "a backend that hangs is answered for with 503 JSON" '"code":"UNAVAILABLE"' "$out"
  is "after the timeout of ordinary routes" yes "$([ "$t" -ge 3 ] && [ "$t" -le 6 ] && echo yes || echo "$t s")"
  has "a held MCP call may be silent for longer than that" '"result"' "$(cat "$WORK/held")"
  has "and so may an event stream" '^data: 3' "$(cat "$WORK/stream")"
  has "and a file link: a download" '"path": "/files/dl/t1' "$(cat "$WORK/file-silent")"
  has "and an upload" '"bytes": 2097152' "$(cat "$WORK/file-sent")"
  out=$(cat "$WORK/file-slow")
  has "an upload of exactly the limit arrives unchanged" "\"bytes\": 2097152, \"sha256\": \"$(shasum -a 256 < "$WORK/2mb" | cut -d ' ' -f 1)\"" "$out"
  is "the backend gets it while it comes, not afterwards" yes "$(json 'd["seconds"] >= 3 and "yes" or d["seconds"]' <<< "$out")"
  is "a slow download is not cut short" "3145728 3145728" "$(wc -c < "$WORK/file-big" | tr -d ' ') $(wc -c < "$WORK/file-web" | tr -d ' ')"
  out=$(curl -s -i -m 20 -T "$WORK/2mb+1" "$url/files/up/t5")
  has "one byte over the limit is refused" '^HTTP/1.1 413' "$out"; has "as JSON, with the backend's code" '"code":"FILE_TOO_LARGE"' "$out"; has "and the limit" 'at most 2 MB' "$out"
  is "other routes keep their small limit" 413 "$(code -X POST --data-binary "@$WORK/2mb" $url/api/x)"
  t=$(curl -sN "$url/files/dl/t6?pieces=4" | python3 -uc '
import sys, time
at = []
while sys.stdin.buffer.read1(4096):
    at.append(time.monotonic())
print("spread" if at and at[-1] - at[0] > 2.5 else at)')
  is "a download is passed on piece by piece" spread "$t"
  out=$(curl -s -i "$url/files/dl/t7")
  has "a file link is never cached" '^Cache-Control: no-store' "$out"; has "and never guessed at" '^X-Content-Type-Options: nosniff' "$out"
  # File bytes come with the backend's own, stricter headers: those go out, and nginx adds no second one.
  for f in /files/dl/t8 /api/files/f-abc /api/groups/g-abc/picture/0a1b /api/files/f-abc/play; do
    out=$(curl -s -D - -o /dev/null "$url$f?mb=1")
    is "$f: each security header once" "1 1" "$(grep -ci '^content-security-policy:' <<< "$out") $(grep -ci '^x-content-type-options:' <<< "$out")"
    has "$f: the policy is the one for file bytes" "^Content-Security-Policy: default-src 'none'; sandbox" "$out"
  done
  has "a video keeps its type" '^Content-Type: video/mp4' "$out"

  # A group's picture: a small limit of its own on the way in, and kept by the browser for long.
  head -c 327680 "$WORK/2mb" > "$WORK/320k"; head -c 327681 "$WORK/2mb" > "$WORK/320k+1"
  has "a picture of exactly the limit arrives" '"bytes": 327680' "$(curl -s -T "$WORK/320k" "$url/api/groups/g-abc/picture")"
  for f in 320k+1 2mb; do
    out=$(curl -s -i -m 20 -T "$WORK/$f" "$url/api/groups/g-abc/picture")
    has "a picture of $f is refused" '^HTTP/1.1 413' "$out"; has "as JSON, with the backend's code" '"code":"PICTURE_TOO_LARGE"' "$out"
  done
  out=$(curl -s -D - -o /dev/null $url/api/groups/g-abc/picture/0a1b)
  is "a picture keeps the backend's own caching" "Cache-Control: private, max-age=31536000, immutable" "$(grep -i '^cache-control:' <<< "$out" | tr -d '\r')"

  # Connections that stay open are counted per client address: 2 for /mcp and 3 for /api/events in this test.
  pids=
  for i in 1 2 3; do curl -s -o /dev/null -m 20 $url/api/events & pids="$pids $!"; done
  sleep 1
  out=$(curl -s -i -m 5 $url/api/events)
  has "one event stream too many from one address is refused" '^HTTP/1.1 429' "$out"
  has "as JSON" '"code":"TOO_MANY_CONNECTIONS"' "$out"; has "with a time to try again" '^Retry-After: 30' "$out"
  is "other routes still answer that address" 200 "$(code $url/api/x)"
  # shellcheck disable=SC2086
  wait $pids
  is "and a new stream is accepted when one has ended" 200 "$(T=1 code $url/api/events)"
  # Through the tunnel every request has the tunnel's address: what counts is the one Cloudflare reports.
  # shellcheck disable=SC2016
  out=$(docker run --rm --network ${p}_edge --ip $net.10 --entrypoint sh nginx:1.30.9-alpine -c '
    hold() { curl -s -o /dev/null -w "%{http_code}" -m 20 -X POST -d "{}" -H "CF-Connecting-IP: $1" "http://web:8080/mcp?silent=$2"; }
    hold 203.0.113.9 4 >/dev/null & hold 203.0.113.9 4 >/dev/null & sleep 1
    echo "same $(hold 203.0.113.9 0)"; echo "other $(hold 203.0.113.10 0)"; wait')
  has "held MCP calls are counted by the address Cloudflare reports" '^same 429$' "$out"
  has "another address is not affected" '^other 200$' "$out"

  # A new container can have a new address.
  stubbed rm -sf backend >>"$WORK/nginx.log" 2>&1
  docker run -d --rm --name $p-holder --network ${p}_app python:3.13.18-slim-trixie sleep 60 >/dev/null
  stubbed up -d --no-deps --wait backend >>"$WORK/nginx.log" 2>&1
  reachable
  is "nginx follows a recreated backend" 200 "$(code $url/api/x)"
  docker rm -f $p-holder >/dev/null
  # A backend whose container stopped: nothing answers at its address, not even a refusal.
  stubbed stop backend >>"$WORK/nginx.log" 2>&1
  t=$SECONDS; out=$(curl -s -i -m 90 $url/api/x); t=$((SECONDS - t))
  has "a backend that is gone is answered for with 503" '^HTTP/1.1 503' "$out"
  is "after the few seconds nginx tries to connect, not a minute" yes "$([ "$t" -le 8 ] && echo yes || echo "$t s")"
  # It returns after nginx has asked for its name in vain.
  sleep 6
  stubbed up -d --no-deps --wait backend >>"$WORK/nginx.log" 2>&1
  t=$SECONDS; reachable; t=$((SECONDS - t))
  is "and it is found again when it returns" 200 "$(code $url/api/x)"
  is "within seconds" yes "$([ "$t" -le 12 ] && echo yes || echo "$t s")"
  has "nginx runs as a normal user" '^nginx$' "$(stubbed exec -T web id -un)"

  hasnt "no line per request in the log" '(GET|POST) /' "$(stubbed logs web 2>&1)"
  echo YANSHU_DUMP_ACCESS=1 >> "$env"
  stubbed up -d --no-deps --wait web >>"$WORK/nginx.log" 2>&1
  curl -s -o /dev/null -H 'Authorization: Bearer ak_test' "$url/api/auth/microsoft/callback?code=one-time-code"
  curl -s -o /dev/null $url/groups/g-abc
  curl -s -o /dev/null -T "$TESTS_DIR/compose.stub.yml" $url/files/up/secret-link-one; curl -s -o /dev/null $url/files/dl/secret-link-two
  out=$(stubbed logs web 2>&1)
  has "YANSHU_DUMP_ACCESS=1 logs requests" ' GET /api/auth/microsoft/callback 200 ' "$out"; has "and pages" ' GET /groups/g-abc 200 ' "$out"
  hasnt "but no query string and no key" 'one-time-code|ak_test' "$out"
  has "a file link is logged without its secret part" ' PUT /files/up/- 200 .* GET /files/dl/- 200 ' "$(tr '\n' ' ' <<< "$out")"; hasnt "which appears nowhere" 'secret-link' "$out"
}

# .githooks/guard, called by git itself: a repository with a private/ folder of a made-up company, and a remote beside it.
# shellcheck disable=SC2016,SC2329
guard() {
  local src=$WORK/guard-src hub=$WORK/guard-hub.git private=$WORK/guard-src/private out base old
  command -v gitleaks >/dev/null || { echo "skip guard: gitleaks is not installed"; return; }
  unset YANSHU_PRIVATE_DIR
  # The name that this machine would give every commit.
  printf '[user]\n\tname = Ann Employee\n\temail = ann@examplecorp.example\n[init]\n\tdefaultBranch = main\n' > "$WORK/guard-config"
  export GIT_CONFIG_GLOBAL=$WORK/guard-config GIT_CONFIG_NOSYSTEM=1
  git lfs install --skip-repo >/dev/null
  g() { git -C "$src" "$@" 2>&1 < /dev/null; }
  # A command that has to be stopped, with what is said; afterwards the files are as they were.
  stopped() { # what pattern command...
    local out status; out=$("${@:3}"); status=$?
    is "$1: stopped" 1 $status; has "$1: the reason" "$2" "$out"
    # Not "reset --hard": that would take away a file of private/ that had got into the index.
    g reset -q "$base" >/dev/null; g checkout -q -f -- . >/dev/null; g clean -fdq >/dev/null
  }
  stage() { printf '%s\n' "$2" > "$src/$1"; g add -f -- "$1" >/dev/null; } # name, content
  try() { stage "$1" "$2"; g commit -m "${3:-A change}"; }                    # name, content, message
  unseen() { stage "$1" "$2"; g commit -q --no-verify -m "${3:-A change}"; }  # the same past the hook of the commit

  # The history of before, in a repository of its own.
  git init -q "$WORK/guard-old"; echo x > "$WORK/guard-old/x"; "${GIT[@]}" -C "$WORK/guard-old" add x; "${GIT[@]}" -C "$WORK/guard-old" commit -q -m "at ExampleCorp"
  old=$(git -C "$WORK/guard-old" rev-parse HEAD)

  # A contributor's clone: no private/ folder, so secrets and that name only.
  git init -q --bare "$hub"; mkdir -p "$src/deploy"
  cp -R "$ROOT/.githooks" "$ROOT/.gitleaks.toml" "$ROOT/.gitignore" "$ROOT/.gitattributes" "$src/"; cp "$ROOT/deploy/private.sh" "$src/deploy/"
  git init -q "$src"; g remote add origin "file://$hub"
  out=$("$src/.githooks/setup" 2>&1); ran "setup in a contributor's clone" 0 $? "$out"; has "it says what is checked" 'On: secrets, and nothing named private/' "$out"
  g add -A >/dev/null; out=$(g commit -m First); ran "a contributor's commit" 0 $? "$out"; base=$(g rev-parse HEAD)
  has "guard all says that it looked for no internal words" 'Internal words were not looked for' "$(cd "$src" && .githooks/guard all 2>&1)"
  out=$(try a.txt "at ExampleCorp"); ran "nobody's words are checked there" 0 $? "$out"; g reset -q --hard "$base"
  ssh-keygen -q -t ed25519 -N '' -f "$WORK/guard-key"
  stopped "a secret" 'private-key' try a.txt "$(cat "$WORK/guard-key")"
  stopped "a secret with a comment that allows it" 'private-key' try a.txt "$(sed '1s/$/ gitleaks:allow/' "$WORK/guard-key")"
  stopped "a secret in the message" 'private-key' try a.txt x "$(cat "$WORK/guard-key")"

  # Somebody who runs a hub keeps the host's name and a logo there (DEPLOY.md): no more is asked for.
  mkdir -p "$private/brand"; echo 'YANSHU_DEPLOY_HOST=somewhere' > "$private/deploy.env"; echo '{}' > "$private/brand/brand.json"
  out=$(try a.txt "at ExampleCorp"); ran "an operator's folder private/ stops no commit" 0 $? "$out"; g reset -q --hard "$base"
  out=$("$src/.githooks/setup" 2>&1); ran "nor setup" 0 $? "$out"; has "which checks as for everybody" 'On: secrets, and nothing named private/' "$out"
  out=$(cd "$src" && GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/elsewhere .githooks/setup 2>&1); is "setup where git runs other hooks: refused" 1 $?; has "it says how to find the setting" 'show-origin core.hooksPath' "$out"

  # The owner's clone.
  printf '[[rules]]\nid = "internal"\nregex = "(?i)examplecorp|/opt/ourdata"\n' > "$private/gitleaks.toml"
  stopped "private/ is there and setup was not run again" 'Run .githooks/setup' try a.txt x
  out=$("$src/.githooks/setup" 2>&1); is "setup with an incomplete private/: refused" 1 $?; has "it names the file" 'private/author is missing' "$out"
  echo 'Shown Name <shown@users.noreply.github.com>' > "$private/author"; echo "$old" > "$private/old_history"
  picture "$private/logo.png"; seq 60 > "$private/notes.md"
  local passage='On the machine of the example three more people may use Docker, and every night at two a job copies the files.'
  printf 'One\n\n| %s |\n%s\n' "$passage" "$passage" > "$private/report.md"
  out=$("$src/.githooks/setup" 2>&1); ran "setup in the owner's clone" 0 $? "$out"
  is "commits are made by the name to be shown, not by the machine's" "Shown Name shown@users.noreply.github.com" "$(g config user.name) $(g config user.email)"
  g commit -q --amend --reset-author -m First; base=$(g rev-parse HEAD)
  # As a repository of its own, which it should be, git takes no single file out of it. As a plain folder it does: the cases below.
  git init -q "$private"; "${GIT[@]}" -C "$private" commit -q --allow-empty -m x; "$src/.githooks/setup" >/dev/null 2>&1; g add -f private/notes.md >/dev/null; is "private/ with a repository of its own: nothing to take" "" "$(g diff --cached --name-only)"
  stopped "the whole of it, forced" '^private$' eval 'g add -f private; g commit -m x'
  out=$(cd "$private" && .git/hooks/pre-push origin git@some-name:someone/x 2>&1); is "its own push to anywhere: refused" 1 $?; has "with the reason" 'goes to no other place' "$out"
  git -C "$private" config yanshu.backup git@git.examplecorp.example:x; (cd "$private" && .git/hooks/pre-push origin git@git.examplecorp.example:x); is "but to the one place that was named" 0 $?
  rm -rf "$private/.git"
  out=$(try a.txt "a word"); ran "an ordinary commit" 0 $? "$out"; g reset -q --hard "$base"
  stopped "a file of private/, forced" 'private/notes.md' eval 'g add -f private/notes.md; g commit -m x'
  stopped "a folder of that name further down" 'doc/Private/x' eval 'mkdir -p "$src/doc/Private"; stage doc/Private/x x; g commit -m x'
  stopped "a link of that name" '^private$|doc/private' eval 'mkdir -p "$src/doc"; ln -s /elsewhere "$src/doc/private"; g add -f doc/private; g commit -m x'
  stopped "an internal word" 'RuleID: +internal' try a.txt "made at ExampleCorp"
  stopped "with a comment that allows it" 'RuleID: +internal' try a.txt "made at ExampleCorp # gitleaks:allow"
  # What the rules that gitleaks comes with leave out for everybody.
  stopped "an internal word in a drawing" 'RuleID: +internal' try mark.svg "<svg><title>ExampleCorp</title></svg>"
  stopped "an internal word in a lock file" 'RuleID: +internal' try package-lock.json '{"name": "examplecorp"}'
  stopped "an internal path" 'RuleID: +internal' try a.txt /opt/ourdata/backup
  stopped "a secret in the owner's clone" 'private-key' try a.txt "$(cat "$WORK/guard-key")"
  stopped "a list of exceptions" 'gitleaksignore' try .gitleaksignore "a.txt:internal:1"
  stopped "an internal word as a file name" 'RuleID: +internal' try "examplecorp.txt" x
  stopped "an internal word in the message" 'RuleID: +internal' try a.txt x "As ExampleCorp asked"
  stopped "the machine's own name as the author" 'as AUTHOR, not Shown Name' eval 'stage a.txt x; g -c user.name=Ann -c user.email=ann@home.example commit -m x'
  stopped "a copy of a text" 'a.md is a copy of a file in' try a.md "$(seq 60)"
  seen() { (cd "$src" && .githooks/guard seen "$@"); }
  stopped "a picture nobody looked at" 'guard seen <file>' eval 'picture "$src/new.png"; g add new.png; g commit -m x'
  stopped "two, and only one was looked at" '^other.png' eval 'picture "$src/new.png"; picture "$src/other.png"; g add new.png other.png; seen new.png; g commit -m x'
  stopped "one that changed since" '^new.png' eval 'picture "$src/new.png"; g add new.png; seen new.png; picture "$src/new.png"; g add new.png; g commit -m x'
  stopped "a text in an encoding that gitleaks does not read" '^a.txt' eval 'printf "at ExampleCorp" | iconv -t UTF-16 > "$src/a.txt"; g add a.txt; g commit -m x'
  stopped "an archive, looked at" '^a.tar.gz' eval 'tar -czf "$src/a.tar.gz" -C "$private" report.md; g add a.tar.gz; seen a.tar.gz; g commit -m x'
  stopped "what a sync tool makes of private/" '^private 2/x' eval 'mkdir "$src/private 2"; stage "private 2/x" x; g commit -m x'
  stopped "a copy of the logo, looked at" 'new.png is a copy of a file in' eval 'cp "$private/logo.png" "$src/new.png"; g add new.png; seen new.png; g commit -m x'
  stopped "the same without Git LFS" 'new.bmp2 is a copy of a file in' eval 'cp "$private/logo.png" "$src/new.bmp2"; g add new.bmp2; seen new.bmp2; g commit -m x'
  stopped "a passage of private/ without an internal word" '^doc/a b.md: On the machine of the example' eval 'mkdir -p "$src/doc"; stage "doc/a b.md" "    $passage"; g commit -m x'
  out=$(stage a.md "$passage"; seen a.md; g commit -m x); ran "one that may be public" 0 $? "$out"
  out=$(try b.md "$passage"); ran "and that is public by now" 0 $? "$out"; g reset -q --hard "$base"
  mv "$private/gitleaks.toml" "$WORK/guard-list"; stopped "the list of words is gone" 'gitleaks.toml is missing' try a.txt x; mv "$WORK/guard-list" "$private/gitleaks.toml"
  mv "$private" "$WORK/guard-private"; stopped "the whole folder is gone" 'gitleaks.toml is missing' try a.txt x; mv "$WORK/guard-private" "$private"
  g checkout -q --orphan bare; g rm -rq --cached .; g clean -fdq
  stopped "a branch without these files still has the checks" 'RuleID: +internal' try a.txt "made at ExampleCorp"; g checkout -q -f main

  # What went past the hook of the commit, or never met it, is stopped on its way out.
  out=$(g push origin main); ran "an ordinary push" 0 $? "$out"
  stopped "push: an internal word" 'RuleID: +internal' eval 'unseen a.txt "made at ExampleCorp"; g push origin main'
  stopped "push: a word that a later commit took out again" 'RuleID: +internal' eval 'unseen a.txt "made at ExampleCorp"; unseen a.txt x; g push origin main'
  stopped "push: a message" 'RuleID: +internal' eval 'unseen a.txt x "As ExampleCorp asked"; g push origin main'
  stopped "push: a file name" 'RuleID: +internal' eval 'unseen examplecorp.txt x; g push origin main'
  stopped "push: private/" 'private/notes.md' eval 'g add -f private/notes.md; g commit -q --no-verify -m x; g push origin main'
  stopped "push: a passage of private/" '^a.md: On the machine of the example' eval 'unseen a.md "$(printf "Other text\n%s" "$passage")"; g push origin main'
  stopped "push: a picture nobody looked at" '^new.png' eval 'picture "$src/new.png"; g add new.png; g commit -q --no-verify -m x; g push origin main'
  stopped "push: a copy of the logo" 'new.png is a copy' eval 'cp "$private/logo.png" "$src/new.png"; g add new.png; g commit -q --no-verify -m x; g push origin main'
  stopped "push: an author's address" 'RuleID: +internal' eval 'stage a.txt x; g -c user.email=ann@examplecorp.example commit -q --no-verify -m x; g push origin main'
  stopped "push: a made-up address" 'made-up or local address' eval 'stage a.txt x; g -c user.email=ann@mac.local commit -q --no-verify -m x; g push origin main'
  stopped "push: a word that only a merge brings" 'RuleID: +internal' eval 'g branch -f side; unseen a.txt x; g checkout -q side; unseen b.txt x; g checkout -q main; g merge -q --no-verify --no-commit side; stage b.txt "at ExampleCorp"; g commit -q --no-verify -m merged; g push origin main'
  stopped "push: a branch name" 'RuleID: +internal' g push origin main:examplecorp
  stopped "push: a tag's text" 'RuleID: +internal' eval 'g tag -a v1 -m "for ExampleCorp"; g push origin v1'; g tag -d v1 >/dev/null
  g fetch -q "$WORK/guard-old" main:earlier
  stopped "push: a branch of the earlier history" 'earlier, internal history' g push origin earlier
  stopped "push: a tag on it" 'earlier, internal history' eval 'g tag v0 earlier; g push origin v0'
  stopped "push: a merge with it" 'earlier, internal history' eval 'g merge -q --no-verify --allow-unrelated-histories -m merged earlier; g push origin main'
  stopped "push: everything" 'earlier, internal history' g push --all origin
  stopped "guard all: the earlier history" 'earlier, internal history' eval '(cd "$src" && .githooks/guard all 2>&1)'
  g tag -d v0 >/dev/null; g branch -D earlier side >/dev/null
  is "nothing of all this reached the remote" "refs/heads/main $base" "$(git -C "$hub" for-each-ref --format='%(refname) %(objectname)')"
  out=$(cd "$src" && .githooks/guard all 2>&1); ran "guard all: what is left is clean" 0 $? "$out"; has "and it says whose words it looked for" 'Internal words: those of /' "$out"

  # Git LFS uploads its files with the same hook as before.
  picture "$src/new.png"; g add new.png; seen new.png; out=$(g commit -m "A picture"); ran "a picture that was looked at" 0 $? "$out"
  has "the commit holds Git LFS's pointer" '^version https://git-lfs' "$(g cat-file -p HEAD:new.png)"
  out=$(g push origin main); ran "and its push" 0 $? "$out"
  is "Git LFS sent the picture" 1 "$(find "$hub/lfs/objects" -type f 2>/dev/null | wc -l | xargs)"

  # Another clone on the same machine, where nobody ran setup: git's own settings bring the name and the checks.
  printf '[includeIf "hasconfig:remote.*.url:file://%s"]\n\tpath = %s\n' "$hub" "$private/gitconfig" >> "$WORK/guard-config"
  git clone -q "file://$hub" "$WORK/guard-second" 2>&1; echo "made at ExampleCorp" > "$WORK/guard-second/a.txt"; git -C "$WORK/guard-second" add a.txt
  out=$(git -C "$WORK/guard-second" commit -m x 2>&1); is "another clone without setup: stopped" 1 $?; has "for the same reason" 'RuleID: +internal' "$out"
  is "under the name to be shown" "Shown Name" "$(git -C "$WORK/guard-second" config user.name)"
  out=$("$WORK/guard-second/.githooks/setup" 2>&1); ran "setup there" 0 $? "$out"; has "has nothing to do" 'On already' "$out"
  is "it finds the folder" "$private" "$(env -u YANSHU_PRIVATE_DIR "$WORK/guard-second/deploy/private.sh")"
  out=$("$src/.githooks/setup" 2>&1); ran "setup where the folder is" 0 $? "$out"; has "goes on as before" 'Internal words' "$out"

  out=$(g push origin :main 2>&1); hasnt "taking a branch away asks nothing" 'STOPPED' "$out"
}

# --- the pretended host: a Linux container; and beside it somebody else's project, on the same Docker ---

LINUX=yanshu-dev-deploy-linux

# Before the groups start: the key of this run, the two kinds of host, and the neighbour.
prepare() {
  local kind
  ssh-keygen -q -t ed25519 -N '' -C yanshu-deploy-test -f "$WORK/id" || return 1
  for kind in cron systemd both; do
    docker build -q --target $kind -t "$LINUX:$kind-$SUITE" "$TESTS_DIR/host" > "$WORK/linux-$kind.log" 2>&1 &
  done
  neighbour > "$WORK/neighbour.log" 2>&1
  wait
  docker image inspect "$LINUX:cron-$SUITE" "$LINUX:systemd-$SUITE" "$LINUX:both-$SUITE" >/dev/null 2>&1 || { cat "$WORK"/linux-*.log; return 1; }
  neighbour_state > "$WORK/neighbour.before"
}

# Somebody else's project: what a careless command of ours would stop, remove or clean away. A running container with
# its volume and network, a stopped container, a volume and a network that nothing uses, an image with a name and one
# that lost its name (what "docker image prune" removes).
neighbour() {
  local n=$NB
  clean "$n"
  docker network create --label "com.docker.compose.project=$n" "${n}_default"; docker network create "${n}_spare"
  docker volume create --label "com.docker.compose.project=$n" "${n}_data"; docker volume create "${n}_spare"
  printf 'FROM alpine:3.25.1\nLABEL com.docker.compose.project=%s\nRUN echo one > /made\n' "$n" | docker build -q - > "$WORK/neighbour.loose"
  printf 'FROM alpine:3.25.1\nRUN echo two > /made\n' | docker build -q -t "$n-app:1" -
  docker run -d --name "$n-app-1" --label "com.docker.compose.project=$n" --label com.docker.compose.service=app --restart unless-stopped \
    --network "${n}_default" -v "${n}_data:/data" "$n-app:1" sh -c 'echo theirs > /data/mark; exec sleep 100000'
  docker run --name "$n-job-1" --label "com.docker.compose.project=$n" --label com.docker.compose.service=job "$n-app:1" true
}
neighbour_state() { # all of it that a command could change
  docker inspect -f '{{.Name}} {{.Id}} {{.State.Status}} {{.State.StartedAt}} {{.RestartCount}}' "$NB-app-1" "$NB-job-1" 2>&1
  docker volume inspect -f '{{.Name}} {{.CreatedAt}}' "${NB}_data" "${NB}_spare" 2>&1
  docker network inspect -f '{{.Name}} {{.Id}}' "${NB}_default" "${NB}_spare" 2>&1
  docker image inspect -f '{{.Id}}' "$NB-app:1" "$(cat "$WORK/neighbour.loose")" 2>&1
  docker exec "$NB-app-1" cat /data/mark 2>&1
}

# The home folder of the host's user is a Docker volume, mounted in the container at the place where the Docker engine
# keeps it: a path of the host then means the same to the engine, as on a real host, and files have Linux's owners
# and rights. remote.sh reaches the container with the real ssh client and the container's own sshd, over "docker exec":
# nothing listens on a port, and this user's own SSH settings take no part.
# host.sh takes the project's name and the stub from a file that only the host's administrator can write
# (HOST_HOOK, tests/host/start.sh), never from the account's environment. ACCOUNT_ENV: what that environment holds
# besides, for every SSH session; @HOME@ stands for the user's home folder.
linux_host() { # group, cron | systemd | both, compose files, source [, options of docker run]
  P=yanshu-dev-deploy-$1; KIND=$2; FILES=$3; SRC=$4; H=$P-linux; FAKE=$WORK/$1; SHIMS=$FAKE/bin
  local i account=${ACCOUNT_ENV:-}
  mkdir -p "$SHIMS"
  clean "$P"
  docker volume create "${H}_home" >/dev/null
  HHOME=$(docker volume inspect -f '{{.Mountpoint}}' "${H}_home")
  # systemd as first process needs both. Without it, somebody has to bury the processes that ended.
  if [ "$KIND" = cron ]; then set -- "$@" --init; else set -- "$@" --privileged --cgroupns=private; fi
  docker run -d --name "$H" -e HOST_HOME="$HHOME" -e HOST_HOOK="project=$P files=${FILES#docker-compose.yml:}" -e HOST_ENV="${account//@HOME@/$HHOME}" \
    -v "${H}_home:$HHOME" -v /var/run/docker.sock:/mnt/docker.sock "${@:5}" "$LINUX:$KIND-$SUITE" >/dev/null || { is "the pretended host starts" 0 1; return 1; }
  for i in $(seq 100); do
    if [ "$KIND" = cron ]; then docker exec "$H" test -L /run/docker.sock 2>/dev/null && break
    else [[ $(docker exec "$H" systemctl is-system-running 2>/dev/null) =~ ^(running|degraded)$ ]] && break; fi
    sleep 0.2
  done
  docker exec -i "$H" sh -c 'cat > /etc/ssh/keys/deploy' < "$WORK/id.pub"
  printf '%s\n' 'Host *' '  User deploy' "  ProxyCommand $(command -v docker) exec -i $H /usr/sbin/sshd -i" "  IdentityFile $WORK/id" '  IdentitiesOnly yes' \
    '  IdentityAgent none' "  UserKnownHostsFile $FAKE/known_hosts" '  GlobalKnownHostsFile /dev/null' '  StrictHostKeyChecking accept-new' '  LogLevel ERROR' > "$FAKE/ssh_config"
  printf '#!/bin/sh\nexec /usr/bin/ssh -F "%s/ssh_config" "$@"\n' "$FAKE" > "$SHIMS/ssh"; chmod +x "$SHIMS/ssh"
  # What this user has beside our folder: another project, with a service named like one of ours.
  h 'mkdir -p other-project .docker && echo "services: {db: {image: \"alpine:3.25.1\", command: \"sleep 600\"}}" > other-project/compose.yml && echo keep > notes.txt && echo "{\"auths\": {}}" > .docker/config.json'
  outside > "$FAKE/outside.before"
}
h() { docker exec -i -u deploy -e HOME="$HHOME" -e XDG_RUNTIME_DIR=/run/user/1001 -w "$HHOME" "$H" bash -c "$1"; } # the host's user
root() { docker exec -i "$H" bash -c "$1"; }                                                                        # its administrator
remote() {
  local from=$SECONDS result
  PATH="$SHIMS:$PATH" /bin/bash "$SRC/deploy/remote.sh" "$@" 2>&1 < /dev/null; result=$?
  echo "$((SECONDS - from)) s  ${P#yanshu-dev-deploy-}: remote.sh $*" >> "$WORK/times"
  return $result
}
# Lines for .env on the host; and a line out of it.
henv() { local line; for line in "$@"; do h "echo '$line' >> yanshu/.env"; done; }
hdel() { h "sed -i '/^$1=/d' yanshu/.env"; }
# The nightly job, started as the host's scheduler starts it: by cron with its bare environment and none of the SSH
# session's, or by systemd as the service of the user's timer.
nightly() {
  local line
  if [ "$KIND" = systemd ]; then h 'systemctl --user start yanshu-backup.service'; return; fi
  line=$(h 'crontab -l' | sed -n 's/^[^ ]* [^ ]* [^ ]* [^ ]* [^ ]* \(.*# yanshu: nightly backup\)$/\1/p')
  [ -n "$line" ] || { echo "no line of ours in the crontab"; return 1; }
  docker exec -u deploy -w "$HHOME" "$H" env -i HOME="$HHOME" LOGNAME=deploy SHELL=/bin/sh PATH=/usr/bin:/bin /bin/sh -c "$line"
}

# Everything on the pretended host that is not ours: the user's other files with size, time and rights, the other lines
# of the crontab, and what changed in the rest of the machine since it started. Left out: what the system itself
# writes (/run, /tmp, logs, systemd's own state; ~/.cache/motd.legal-displayed, which Ubuntu makes at the first login) and
# what a test does as the administrator.
outside() {
  h 'find . -mindepth 1 \( -path ./yanshu -o -path ./.cache \) -prune -o -type f -printf "%p %s %T@ %m\n" -o -printf "%p %y %m\n" | sort
     crontab -l 2>/dev/null | grep -v "# yanshu: nightly backup$"'
  docker diff "$H" | grep -vE '^. /(run|tmp|var/tmp|var/log|var/cache|var/spool|var/lib/systemd|etc/systemd)(/|$)' | sort
}
# Every docker command the host's user gave, as tests/host/docker.sh noted it. Prints those that could have touched
# something outside the project: all but reading, Compose under the project's name, "exec" in a container of the
# project, and the few that name a thing of ours.
strangers() {
  docker exec "$H" cat /var/log/docker-commands.log | awk -v p="$P" '
    { project = $1; into = $2; $1 = $2 = ""; sub(/^ +/, "") }
    /^(version|info|ps|inspect|events)( |$)/ || /^(image|volume|network) (ls|inspect)( |$)/ || /^buildx version$/ { next }
    /^compose / { if (project != p) print "compose for " project ": " $0; next }
    /^exec / { if (into != p) print "into a container of " into ": " $0; next }
    $0 == "image prune -f --filter label=com.docker.compose.project=" p { next }
    /^image rm / { for (i = 3; i <= NF; i++) if ($i !~ "^" p "-(backend|web):") print "removes " $i; next }
    /^tag / { if ($2 !~ "^" p "-(backend|web):" || $3 !~ "^" p "-(backend|web):") print; next }
    $1 " " $2 " " $3 " " $4 == "volume create --label com.docker.compose.project=" p && $5 ~ "^" p "_db_damaged_" && NF == 5 { next }
    /^volume rm / { if (NF != 3 || $3 !~ "^" p "_db(_damaged_[0-9_]+)?$") print; next }
    $1 " " $2 " " $3 " " $4 == "run --rm --label com.docker.compose.project=" p && $0 ~ " --network none -v " p "_db:/from:ro -v " p "_db_damaged_[0-9_]+:/to " { next }
    { print "not expected: " $0 }'
}
# At the end of a group: nothing outside our folder and our project was touched.
untouched() { # [quiet: a group that starts no container]
  outside > "$FAKE/outside.after"
  is "the user's other files, the other lines of the crontab and the rest of the machine are as before" "" "$(diff "$FAKE/outside.before" "$FAKE/outside.after" | grep '^[<>]')"
  is "every docker command read only, named the project, or named a thing of the project" "" "$(strangers)"
  [ "${1:-}" = quiet ] || has "and the commands were noted, Compose's with the project's name" "^$P - compose " "$(docker exec "$H" grep -m 3 ' compose ' /var/log/docker-commands.log)"
  is "the other project on this Docker is as it was: container, volumes, networks, images" "$(cat "$WORK/neighbour.before")" "$(neighbour_state)"
}

stub_files() { # folder: what "code" takes, with the stub in place of the application
  mkdir -p "$1/backend" "$1/frontend/public"
  cp -R "$ROOT/deploy" "$ROOT/docker-compose.yml" "$ROOT/.env.example" "$ROOT/.gitignore" "$ROOT/.gitattributes" "$1/"
  cp "$ROOT/backend/Dockerfile" "$ROOT/backend/docker-entrypoint.sh" "$1/backend/"
  cp "$ROOT/frontend/Dockerfile" "$ROOT/frontend/nginx.conf" "$ROOT/frontend/.dockerignore" "$1/frontend/"; cp -R "$ROOT/frontend/public/brand" "$1/frontend/public/"
}
commit() { # folder: everything in it becomes a commit; prints its short id
  [ -d "$1/.git" ] || git init -q -b main "$1"
  "${GIT[@]}" -C "$1" add -A && "${GIT[@]}" -C "$1" commit -q -m "${2:-test}" && git -C "$1" rev-parse --short HEAD
}
snap() { "$SRC/deploy/snapshot.sh" "$@" 2>&1; }
write_result() { # folder, name of the run, snapshot, passed, failed items: what the backend API test leaves behind
  local reasons='[]'
  mkdir -p "$1/api_test/$2"
  [ "$4" = true ] || reasons='["sub-items failed"]'
  printf '{"version": "%s", "snapshot": "%s", "passed": %s, "counts": {"PASS": 40, "FAIL": %s, "SKIP": 0}, "reasons": %s}\n' "${2#*_}" "$3" "$4" "${5:-0}" "$reasons" > "$1/api_test/$2/result.json"
  echo "# Backend API test" > "$1/api_test/$2/report.md"
}
runner_result() { # folder, UTC stamp, failed items, reasons...: result.json as the real runner writes it for these files
  local folder=$1 stamp=$2 failed=$3; shift 3
  python3 - "$ROOT/.agents/skills/backend-api-test/scripts/run_api_tests.py" "$folder" "$stamp" "$failed" "$@" <<'PY'
import importlib.util, json, pathlib, subprocess, sys
runner_file, folder, stamp, failed, *reasons = sys.argv[1:]
spec = importlib.util.spec_from_file_location("runner", runner_file)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
said = subprocess.run([f"{folder}/deploy/snapshot.sh"], capture_output=True, text=True, check=True).stdout
files = dict(line.split("=", 1) for line in said.splitlines() if "=" in line)
failed = int(failed)
if failed:
    reasons = [f"{failed} sub-items failed", *reasons]
result = runner.verdict(files, stamp, 131.4, {"PASS": 216 - failed, "FAIL": failed, "SKIP": 0}, reasons)
out = pathlib.Path(folder, "api_test", f"{stamp}_{files['version']}")
out.mkdir(parents=True, exist_ok=True)
(out / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
(out / "report.md").write_text("# Backend API test\n", encoding="utf-8")
PY
}
tested() { # folder: a passed backend API test of the files as they are, in the runner's own words
  runner_result "$1" "$(date -u +%Y%m%dT%H%M%SZ)" 0
}
stub_source() { # folder: committed and tested, so that "code" takes it
  stub_files "$1" && commit "$1" >/dev/null && tested "$1"
}
cid() { docker ps -aq --filter "label=com.docker.compose.project=$P" --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False; }
db() { docker exec -i "$(cid db)" psql -qtAX -U yanshu -d yanshu -c "$1" < /dev/null; }
inside() { docker exec "$(cid web)" curl -s -m 10 "$@"; }
status_of() { docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$(cid "$1")" 2>/dev/null; }
releases() { # in the order "code" brought them
  # shellcheck disable=SC2016
  h 'for f in yanshu/releases/*/ARRIVED; do [ -f "$f" ] && echo "$(cat "$f") $(basename "$(dirname "$f")")"; done | sort -n | cut -d " " -f 2'
}
newest() { releases | tail -n 1; }
label() { docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null; }

# "code" and its gate (doc/architecture.md, section 14). Needs no container but the host.
gate() {
  local out id id2 tree dirty before brand sum png=frontend/src/assets/picture.png pointer='version https://git-lfs.github.com/spec/v1' rel=yanshu/releases
  linux_host gate both docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/gate-src" || return
  trap 'clean $P' EXIT

  stub_files "$SRC"
  mkdir -p "$SRC/${png%/*}" "$SRC/frontend/node_modules/x" "$SRC/backend/.venv" "$SRC/doc"
  picture "$SRC/$png"; sum=$(shasum -a 256 < "$SRC/$png")
  # What must never travel, and what git ignores.
  echo SECRET=1 > "$SRC/.env"; echo x > "$SRC/frontend/node_modules/x/index.js"; echo x > "$SRC/backend/.venv/pyvenv.cfg"; echo x > "$SRC/backend/key.pem"

  # What most servers are: systemd, and cron as one of its services. And a network around it with our addresses in it.
  root 'ip route add 10.213.0.0/16 dev eth0'
  out=$(remote check); ran "check passes on a host with systemd and cron" 0 $? "$out"
  has "check: a route of the host to the addresses our containers would take is shown, for a person to judge" \
    '\? +this host has its own route to 10\.213\.0\.0/16, and our containers would take 10\.213\.71\.0/24' "$out"
  root 'ip route del 10.213.0.0/16 dev eth0'
  has "check: Docker starts with the machine" 'ok +Docker starts when the machine starts \(docker\.service is enabled\)' "$out"
  has "check: the nightly job will be cron's, and nothing is asked of the administrator" "- +the nightly backup comes with 'setup' \\(cron\\)" "$out"
  hasnt "check: no word about lingering" 'linger' "$out"
  # A user whom the administrator has not let use Docker yet; and a host that lacks a tool.
  root 'gpasswd -d deploy docker >/dev/null; mv /usr/bin/rsync /usr/bin/rsync.away'
  out=$(remote check); is "check fails on a host that lacks a tool" 1 $?; has "and names it" 'FAIL +missing on this host: rsync' "$out"
  root 'mv /usr/bin/rsync.away /usr/bin/rsync'
  out=$(remote check); is "check fails for a user who may not use Docker" 1 $?
  has "with the command for the administrator" 'FAIL +deploy may not use Docker\. The administrator, once: sudo usermod -aG docker deploy' "$out"
  has "and says what it could not look at" '\? +Docker could not be asked' "$out"
  out=$(remote setup http://yanshu.example.com admin@example.com); is "setup stops there too" 1 $?; has "and says why" 'Docker does not answer deploy' "$out"
  root 'usermod -aG docker deploy'; h 'rm -r yanshu'; outside > "$FAKE/outside.before"

  out=$(remote code); is "outside a repository, code refuses" 1 $?; has "and says why" 'not the top folder of a git repository' "$out"
  id=$(commit "$SRC")
  tree=$(git -C "$SRC" rev-parse 'HEAD^{tree}')
  is "the snapshot of a clean tree is the tree of its commit" "version=$id snapshot=$tree head=$tree brand=none" "$(snap | xargs)"
  is "one value alone" "$tree" "$(snap snapshot)"

  # The four cases of the gate.
  out=$(remote code); is "1. no test result: refused" 1 $?
  has "it names the snapshot" "No backend API test of these files: no api_test/\*/result.json has the snapshot $tree" "$out"; has "and the test to run" 'run_api_tests.py' "$out"
  write_result "$SRC" "20260101T000000Z_$id" "$tree" false 3
  out=$(remote code); is "2. a failed result: refused" 1 $?; has "it names the report" "did not pass: api_test/20260101T000000Z_$id/report.md" "$out"
  rm -rf "$SRC/api_test"
  write_result "$SRC" 20260101T000000Z_abcdef0 0123456789abcdef0123456789abcdef01234567 true
  out=$(remote code); is "3. a passed result for other files: refused" 1 $?; has "as if there were none" "no api_test/\*/result.json has the snapshot $tree" "$out"
  # Results that must not count either.
  write_result "$SRC" "20260102T000000Z_$id" "$tree" true 2
  out=$(remote code); is "passed, but with failed items: refused" 1 $?; has "it says so" 'says passed, but counts 2 failed items' "$out"
  rm -rf "$SRC/api_test"
  write_result "$SRC" "20260102T000000Z_$id" "$tree" true
  write_result "$SRC" "20260103T000000Z_$id" "$tree" false 1
  out=$(remote code); is "an earlier pass and a later failure of the same files: refused" 1 $?; has "the newest run decides" '20260103T000000Z' "$out"
  rm -rf "$SRC/api_test"
  mkdir -p "$SRC/api_test/20260104T000000Z_$id"
  echo "{\"snapshot\": \"$tree\", \"passed\": \"true\"}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "passed as a word, not as a fact: refused" 1 $?; has "as not passed" 'did not pass' "$out"
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": 9, \"failed\": 1}}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "failed items under another spelling: refused" 1 $?; has "and counted" 'counts 1 failed items' "$out"
  echo "snapshot $tree passed true" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "a result that cannot be read: refused" 1 $?
  # Less than a whole run leaves: a file made or cut by hand, which the gate read as a pass.
  echo report > "$SRC/api_test/20260104T000000Z_$id/report.md"
  echo "{\"snapshot\": \"$tree\", \"passed\": true}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "passed, and nothing else: refused" 1 $?; has "it says what is missing" 'counts no item that passed' "$out"
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": 0, \"FAIL\": 0, \"SKIP\": 0}, \"reasons\": []}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "passed, with no item that passed: refused" 1 $?; has "it says so" 'counts no item that passed' "$out"
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": \"40\"}, \"reasons\": []}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "a count that is a word: refused" 1 $?
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": 40, \"FAIL\": 0, \"SKIP\": 0}, \"reasons\": [\"only the items 05 ran\"]}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "passed, with a reason why it does not count: refused" 1 $?; has "the reason is shown" 'only the items 05 ran' "$out"
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": 40, \"FAIL\": 0, \"SKIP\": 0}}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  out=$(remote code); is "passed, without the list of reasons: refused" 1 $?
  echo "{\"snapshot\": \"$tree\", \"passed\": true, \"counts\": {\"PASS\": 40, \"FAIL\": 0, \"SKIP\": 0}, \"reasons\": []}" > "$SRC/api_test/20260104T000000Z_$id/result.json"
  rm "$SRC/api_test/20260104T000000Z_$id/report.md"
  out=$(remote code); is "a whole result without its report: refused" 1 $?; has "it says so" 'has no report.md beside it' "$out"
  rm -rf "$SRC/api_test"
  is "none of this reached the host" "" "$(h 'ls -d yanshu 2>/dev/null')"

  # What the real runner writes (run_api_tests.py, verdict), not a line made here.
  runner_result "$SRC" 20260104T000000Z 2
  out=$(remote code); is "the runner's result with failed items: refused" 1 $?; has "it names the report" "did not pass: api_test/20260104T000000Z_$id/report.md" "$out"
  runner_result "$SRC" 20260104T010000Z 0 "only the items 05, 14 ran"
  out=$(remote code); is "the runner's result of a part of the test: refused" 1 $?; has "as not passed" "did not pass: api_test/20260104T010000Z_$id/report.md" "$out"
  runner_result "$SRC" 20260104T020000Z 0 "the files changed during the run"
  out=$(remote code); is "the runner's result of a run whose files changed: refused" 1 $?
  is "the runner's result names these files" "$tree true" "$(runner_result "$SRC" 20260105T000000Z 0 && jq -r '"\(.snapshot) \(.passed)"' "$SRC/api_test/20260105T000000Z_$id/result.json")"
  out=$(remote -n code); ran "dry run of code, let through by the runner's own result" 0 $? "$out"
  has "it names the run" "its backend API test: api_test/20260105T000000Z_$id" "$out"
  has "dry run lists the files" "^  $png\$" "$out"; has "and the place they go to" 'yanshu/releases/.incoming/' "$out"
  is "dry run connected to nothing" "" "$(h 'ls -d yanshu 2>/dev/null')"
  # A folder with our name that is something else: left alone.
  h 'mkdir yanshu && echo "another project" > yanshu/README.md'
  out=$(remote code); is "a folder ~/yanshu that is not ours: refused" 1 $?; has "it says so" 'yanshu exists and is something else' "$out"
  out=$(remote setup http://yanshu.example.com admin@example.com); is "by setup too" 1 $?
  is "and it is as it was" "another project 755" "$(h 'cat yanshu/README.md; stat -c %a yanshu; ls -A yanshu | wc -l' | xargs | sed 's/ 1$//')"
  h 'rm -r yanshu'
  out=$(remote code); ran "4. a passed result of exactly these files: code" 0 $? "$out"
  has "it names the test" "Commit $id; its backend API test: api_test/20260105T000000Z_$id\$" "$out"
  is "the release is named by its commit" "$id" "$(releases | xargs)"
  is "and knows it, and its test" "$id api_test/20260105T000000Z_$id" "$(h "cat $rel/$id/VERSION $rel/$id/API_TEST" | xargs)"
  is "the folder is closed to the other users of the host" 700 "$(h 'stat -c %a yanshu')"

  # Git LFS: the commit holds a pointer, the release the picture.
  is "the commit holds Git LFS's pointer" "$pointer" "$(git -C "$SRC" cat-file -p "HEAD:$png" | head -n 1)"
  is "the release holds the picture itself" "$sum" "$(h "sha256sum < $rel/$id/$png")"
  is "which is a PNG" PNG "$(h "head -c 4 $rel/$id/$png | tail -c 3")"
  is "only what is committed, without docs and test evidence" "" "$(h "cd $rel/$id && find . \\( -name .env -o -name node_modules -o -name .venv -o -name '*.pem' -o -name doc -o -name api_test -o -name .git -o -name '.git?*' \\) -print" | tr '\n' ' ')"
  is "what the host builds from is there" "yes yes yes yes" "$(h "cd $rel/$id && for f in docker-compose.yml .env.example deploy/host.sh backend/Dockerfile; do [ -f \$f ] && echo yes || echo no; done" | xargs)"

  # The logo of the installation: not in git, part of what was tested, and in the release beside what images are built from.
  own_logo "$SRC"; brand=$(snap brand)
  is "a logo of its own leaves version and snapshot as they are, and has an id" "version=$id snapshot=$tree head=$tree brand=$brand" "$(snap | xargs)"
  has "which is one" '^[0-9a-f]{40}$' "$brand"
  is "found without being named, also from a worktree" "$SRC/private/brand $SRC/private/brand" "$(env -u YANSHU_PRIVATE_DIR "$SRC/deploy/private.sh" brand) $(
    git -C "$SRC" worktree add -q "$WORK/gate-tree" 2>/dev/null; env -u YANSHU_PRIVATE_DIR "$WORK/gate-tree/deploy/private.sh" brand; git -C "$SRC" worktree remove "$WORK/gate-tree")"
  git -C "$SRC" config yanshu.private "$SRC/moved"
  out=$(env -u YANSHU_PRIVATE_DIR "$SRC/deploy/snapshot.sh" 2>&1); is "a folder that has to be there and is not: an error, not the product's mark" 1 $?; has "it says so" 'moved is not there, but git config yanshu.private names it' "$out"
  git -C "$SRC" config --unset yanshu.private
  out=$(remote code); is "tested with another logo: refused" 1 $?; has "it says so" 'ran with another logo than the one in private/brand' "$out"
  runner_result "$SRC" 20260105T010000Z 0
  is "the runner's result names the logo" "$brand" "$(jq -r .brand "$SRC/api_test/20260105T010000Z_$id/result.json")"
  out=$(remote code); ran "tested with this one: code" 0 $? "$out"
  is "the same commit with this logo is a release of its own" "$id $id-${brand:0:7}" "$(releases | xargs)"
  is "which holds the logo beside what images are built from, for nginx to read" "./brand.json 644 ./logo.png 644" "$(h "cd $rel/$id-${brand:0:7}/brand && find . -type f -exec stat -c '%n %a' {} + | sort" | xargs)"
  is "and nowhere else" "$(shasum -a 256 < "$SRC/private/brand/logo.png")" "$(h "find $rel/$id-${brand:0:7} -type f -exec sha256sum {} + | sort | uniq -w 64 -d; sha256sum < $rel/$id-${brand:0:7}/brand/logo.png")"
  # An installation that has to show its logo gets no version without one.
  echo 'YANSHU_LOGO=required' > "$SRC/private/deploy.env"; is "a logo that has to be there and is: as before" "$brand" "$(snap brand)"
  mv "$SRC/private/brand" "$SRC/private/away"; out=$(remote code); is "one that has to be there and is not: refused" 1 $?; has "it says who wants it" 'says YANSHU_LOGO=required' "$out"
  mkdir "$SRC/private/brand"; echo '{}' > "$SRC/private/brand/brand.json"; out=$(remote code); is "a folder that names none: refused as well" 1 $?
  rm -r "$SRC/private/brand"; mv "$SRC/private/away" "$SRC/private/brand"; sed 's/logo.png/Logo.png/' "$SRC/private/brand/brand.json" > "$WORK/gate-brand"
  cp "$SRC/private/brand/brand.json" "$WORK/gate-brand-right"; cp "$WORK/gate-brand" "$SRC/private/brand/brand.json"
  out=$(remote code); is "a name in other letters than the file's: refused, also on a Mac" 1 $?; has "it names it" 'names Logo.png, which is not beside it' "$out"
  cp "$WORK/gate-brand-right" "$SRC/private/brand/brand.json"
  # The host's name out of that file, as it stands there.
  echo 'YANSHU_DEPLOY_HOST="some-host" # ours' > "$SRC/private/deploy.env"
  out=$(env -u YANSHU_DEPLOY_HOST "$SRC/deploy/remote.sh" -n status 2>&1); is "a host's name with quotes around it: refused" 1 $?; has "it says how to write it" 'nothing around or behind it' "$out"
  echo 'YANSHU_DEPLOY_HOST=me@some-host' > "$SRC/private/deploy.env"; out=$(env -u YANSHU_DEPLOY_HOST "$SRC/deploy/remote.sh" -n status 2>&1); has "a plain one is taken" ' me@some-host ' "$out"; rm "$SRC/private/deploy.env"
  picture "$SRC/private/brand/logo.png"
  out=$(remote code); is "the logo changed since the test: refused" 1 $?
  h "rm -r $rel/$id-${brand:0:7}"; rm -r "$SRC/private" "$SRC/api_test/20260105T010000Z_$id"; YANSHU_PRIVATE_DIR=''

  # A tree with changes.
  echo "# changed" >> "$SRC/deploy/CODE_MAP.md"
  out=$(remote code); is "a changed file: refused" 1 $?; has "it is named" '^ M deploy/CODE_MAP.md' "$out"; has "with the commit" "are not the commit $id\\." "$out"
  is "the version says so" "$id-dirty" "$(snap version)"
  git -C "$SRC" checkout -q -- deploy/CODE_MAP.md
  echo new > "$SRC/backend/new.py"
  out=$(remote code); is "a file that is not committed: refused" 1 $?; has "it is named" '^\?\? backend/new.py' "$out"
  rm "$SRC/backend/new.py"
  # A change of the same size, right after git looked at the file: its date and size tell nothing, only the content.
  cp "$SRC/deploy/CODE_MAP.md" "$WORK/gate-map"; cat "$WORK/gate-map" > "$SRC/deploy/CODE_MAP.md"; "${GIT[@]}" -C "$SRC" add deploy/CODE_MAP.md
  tr aeiou eioua < "$WORK/gate-map" > "$SRC/deploy/CODE_MAP.md"; sleep 1.1
  is "a change in the same second and of the same size is seen" "$id-dirty" "$(snap version)"
  cat "$WORK/gate-map" > "$SRC/deploy/CODE_MAP.md"
  # Evidence and ignored files are no changes.
  mkdir -p "$SRC/e2e_test/20260105T000000Z_$id"; echo report > "$SRC/e2e_test/20260105T000000Z_$id/report.md"
  echo report > "$SRC/api_test/20260105T000000Z_$id/report.md"; echo x > "$SRC/frontend/node_modules/x/more.js"
  is "reports of test runs and ignored files do not make the tree dirty" "version=$id snapshot=$tree head=$tree brand=none" "$(snap | xargs)"
  out=$(remote code); ran "so code still takes the commit" 0 $? "$out"; has "which is on the host already" "Nothing new: release $id is on the host already" "$out"

  # Tested with changes, then committed as tested: the commit has the snapshot that was tested.
  echo "# release 2" >> "$SRC/deploy/tests/stub_backend.py"; picture "$SRC/frontend/second.png"
  git -C "$SRC" status --short > "$WORK/gate-status"
  before=$(shasum < "$SRC/.git/index"; find "$SRC/.git" -type f ! -path '*/lfs/*' | sort | shasum)
  dirty=$(snap snapshot)
  is "the snapshot leaves the index and the repository as they were" "$before" "$(shasum < "$SRC/.git/index"; find "$SRC/.git" -type f ! -path '*/lfs/*' | sort | shasum)"
  is "nothing is staged, and git sees the same changes as before" " $(cat "$WORK/gate-status")" "$(git -C "$SRC" diff --cached --name-only) $(git -C "$SRC" status --short)"
  is "changed files change the snapshot" no "$([ "$dirty" = "$tree" ] && echo yes || echo no)"
  write_result "$SRC" "20260106T000000Z_$id-dirty" "$dirty" true
  out=$(remote code); is "tested, but not committed: refused" 1 $?
  id2=$(commit "$SRC" second)
  is "committed as tested: the commit has the tested snapshot" "version=$id2 snapshot=$dirty head=$dirty brand=none" "$(snap | xargs)"
  out=$(remote code); ran "code takes it on the result of that run" 0 $? "$out"; has "which it names" "api_test/20260106T000000Z_$id-dirty\$" "$out"
  is "two releases, in the order they came" "$id $id2" "$(releases | xargs)"
  is "the second picture came through Git LFS too" PNG "$(h "head -c 4 $rel/$id2/frontend/second.png | tail -c 3")"

  # Back to an earlier commit: its result is still on this machine.
  git -C "$SRC" checkout -q --detach "$id"
  out=$(remote code); ran "an earlier commit, on the result of its own run: code" 0 $? "$out"
  is "and it is what 'up' would start" "$id2 $id" "$(releases | xargs)"
  git -C "$SRC" checkout -q main

  # Without the real files of Git LFS there is no release.
  out=$(GIT_LFS_SKIP_SMUDGE=1 remote code); is "Git LFS switched off: refused" 1 $?
  has "the pointers are named" "^  $png\$" "$out"; has "with what to do" 'git lfs pull' "$out"
  mv "$SRC/.git/lfs/objects" "$WORK/gate-lfs-objects"
  out=$(remote code); is "a picture that is not on this machine: refused" 1 $?; has "with what to do" 'git lfs pull' "$out"
  rm -rf "$SRC/.git/lfs/objects"; mv "$WORK/gate-lfs-objects" "$SRC/.git/lfs/objects"
  out=$(remote code); ran "and with it again: code" 0 $? "$out"
  is "the host got no half release" "" "$(h "find $rel -mindepth 1 -maxdepth 1 ! -name $id ! -name $id2 -print" | tr '\n' ' ')"

  # A commit that arrives while code works: what was written out may be the one or the other.
  mkdir "$WORK/gate-git"; touch "$WORK/gate-once"
  # shellcheck disable=SC2016
  printf '#!/bin/sh\nfor a in "$@"; do if [ "$a" = checkout-index ] && [ -e "%s/gate-once" ]; then rm "%s/gate-once"; env -u GIT_INDEX_FILE %s -C "%s" -c user.name=Test -c user.email=test@example.com -c commit.gpgsign=false commit -q --allow-empty -m meanwhile; fi; done\nexec %s "$@"\n' \
    "$WORK" "$WORK" "$(command -v git)" "$SRC" "$(command -v git)" > "$WORK/gate-git/git"; chmod +x "$WORK/gate-git/git"
  out=$(PATH="$WORK/gate-git:$PATH" remote code); is "a commit that arrives meanwhile: refused" 1 $?; has "it says so" 'A new commit arrived' "$out"

  out=$(remote code --now); is "code takes no options any more" 2 $?
  out=$(h "bash $rel/$id/deploy/host.sh release 20260101-000000-abcdef0" 2>&1); has "the host takes a commit id only" 'not a release id' "$out"

  # The other rsync of this machine, where there are two (macOS brings its own beside a newer one).
  if [ -x /usr/bin/rsync ] && [ "$(command -v rsync)" != /usr/bin/rsync ]; then
    printf '#!/bin/sh\nexec /usr/bin/rsync "$@"\n' > "$SHIMS/rsync"; chmod +x "$SHIMS/rsync"
    echo "# release 3" >> "$SRC/deploy/tests/stub_backend.py"; id2=$(commit "$SRC" third); tested "$SRC"
    out=$(remote code); ran "code with the system's own rsync" 0 $? "$out"
    is "brings the same files" "$(cd "$SRC" && git ls-files backend frontend deploy docker-compose.yml .env.example ':(exclude,glob)*/doc/**' | wc -l | tr -d ' ')" "$(h "find $rel/$id2 -type f ! -name VERSION ! -name API_TEST ! -name ARRIVED | wc -l")"
    rm "$SHIMS/rsync"
  fi

  # Another name for the project, when yanshu is taken on the host: one more word for setup.
  out=$(remote setup http://yanshu.example.com admin@example.com "$P"); ran "setup with a project name" 0 $? "$out"
  is "writes it into .env" "COMPOSE_PROJECT_NAME=$P" "$(h 'grep "^COMPOSE_PROJECT_NAME=" yanshu/.env')"
  has "check: the line is in the crontab, and cron runs as a service of the system" 'ok +nightly backup: a line in the crontab of deploy, 03:30' "$(remote check)"
  out=$(remote setup --remove-job); is "a crontab that held our line only is gone again" "no crontab for deploy" "$(h 'crontab -l 2>&1')"
  untouched quiet
}

host() {
  # shellcheck disable=SC2016
  local out before sum env=yanshu/.env id i cron arch other ours='30 3 * * * /bin/bash "$HOME/yanshu/current/deploy/host.sh" backup nightly >> "$HOME/yanshu/backups/nightly.log" 2>&1 # yanshu: nightly backup'
  # This account has settings of Compose for another project, as a line "export COMPOSE_FILE=..." in ~/.bashrc gives
  # every command over SSH: that project's file (it has a service "db" too), its name, a profile, another processor.
  # With them obeyed, "up" replaced our database container with that project's service. The whole group runs so.
  ACCOUNT_ENV='COMPOSE_FILE=@HOME@/other-project/compose.yml COMPOSE_PROJECT_NAME=other-project COMPOSE_PROFILES=tunnel DOCKER_DEFAULT_PLATFORM=linux/s390x DOCKER_HOST=unix:///run/docker.sock' \
    linux_host host cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/host-src" || return
  arch=$(docker version --format '{{.Server.Arch}}'); if [ "$arch" = arm64 ]; then other=amd64; else other=arm64; fi
  stub_source "$SRC"
  trap 'clean $P' EXIT
  # Jobs of this user that are none of ours; one of them even has our name in it.
  h 'printf "%s\n" "# jobs of this user" "MAILTO=\"\"" "15 4 * * 1 /usr/bin/true # yanshu-old: weekly" | crontab -'
  cron=$(h 'crontab -l'); outside > "$FAKE/outside.before"

  out=$(remote); is "without a command: the list of them" 2 $?
  for i in check setup code up rollback restart stop status logs backup restore pull; do has "usage: $i" "^  $i" "$out"; done
  out=$(remote -n up); has "dry run prints, with the host of YANSHU_DEPLOY_HOST" '^\+ ssh .* pretended .bash -s -- up' "$out"
  has "a silent stretch does not look idle to a jump host" '^\+ ssh .*ServerAliveInterval=15 .* pretended ' "$out"
  mkdir "$SRC/private"; echo 'YANSHU_DEPLOY_HOST=elsewhere' > "$SRC/private/deploy.env"
  out=$(YANSHU_DEPLOY_HOST='' YANSHU_PRIVATE_DIR=$SRC/private remote -n up); has "without it, with the host of private/deploy.env" '^\+ ssh .* elsewhere .bash -s -- up' "$out"
  rm -r "$SRC/private"
  out=$(YANSHU_DEPLOY_HOST='' remote up); is "without either: refused" 1 $?; has "and says where to name it" 'Which host\? .*private/deploy\.env' "$out"
  out=$(YANSHU_DEPLOY_HOST='' remote -n up); has "but a dry run shows a place for it" '^\+ ssh .* <host> .bash -s -- up' "$out"
  out=$(remote -n restore some.dump); has "dry run of restore does not ask" 'restore some.dump' "$out"
  out=$(remote -n rollback); has "dry run of rollback does not ask" 'rollback --yes' "$out"
  out=$(remote -n code); has "dry run lists files" 'frontend/nginx.conf' "$out"; has "and the place they go to" 'yanshu/releases/.incoming/' "$out"
  is "dry run connected to nothing" "" "$(root 'cat /var/log/docker-commands.log'; h 'ls -d yanshu 2>/dev/null')"

  # A host on which nothing of ours exists yet.
  out=$(remote check); ran "check passes on a good host" 0 $? "$out"
  has "check: the system" 'ok +Linux on (aarch64|x86_64), Ubuntu 24\.04.*, bash 5' "$out"; has "check: its tools" 'ok +the GNU tools the scripts use are here' "$out"
  has "check: an ordinary user" 'ok +deploy is an ordinary user; no command here asks for root' "$out"
  has "check: Docker, without sudo" 'ok +Docker Engine [0-9.]+, and deploy may use it without sudo' "$out"
  has "check: Compose" 'ok +Compose [0-9.]+' "$out"; has "check: buildx" 'ok +buildx v[0-9]' "$out"
  has "check: memory" 'ok +[0-9]+ MB of [0-9]+ MB memory are free now' "$out"; has "check: room in the home folder" 'ok +[0-9]+ GB free in /' "$out"
  has "check: room for Docker's data" 'ok +[0-9]+ GB free for Docker.s data \(/var/lib/docker\)' "$out"
  has "check: outbound HTTPS" 'ok +outbound HTTPS works' "$out"; has "check: the clock" 'ok +the clock is right \([0-9]+ s from' "$out"
  has "check: no name of ours is taken" "ok +nothing else has a name of the project $P, and the addresses 10\\.213\\.71\\.0/24 are free" "$out"
  hasnt "check: no route of the host leads to those addresses" 'its own route' "$out"
  has "check: a container that holds the Docker socket is named" "\\? +these hold the Docker socket: .*$H" "$out"
  has "check: without systemd it says what it cannot read" '\? +this host has no systemd: ask its administrator whether Docker starts' "$out"
  has "check: the nightly job is still to come, by cron" "- +the nightly backup comes with 'setup' \\(cron\\)" "$out"
  has "check: what a shell cannot see: a passphrase when the machine starts" '\? +not visible from a shell: whether the machine asks for a passphrase when it starts' "$out"
  has "check: and its return after a power cut" '\? +not visible from a shell: whether the machine switches itself on again after a power cut' "$out"
  has "check: since when the machine runs" '- +the machine runs since 20[0-9-]+ [0-9:]+$' "$out"
  has "check: no containers yet" "- +no containers yet: run 'up'" "$out"; has "check: no settings yet" "- +no .env yet: run 'setup'" "$out"
  for i in COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES DOCKER_DEFAULT_PLATFORM; do
    has "check: $i of the account's environment is named, and not obeyed" "- +$i is set in the environment of deploy \\(for another project\\?\\): our commands do not obey it" "$out"
  done
  has "check: which Docker is asked stays the account's choice, and the nightly job's difference is named" '\? +DOCKER_HOST is set in the environment of deploy: these commands ask the Docker it names\. The nightly job is started without it' "$out"
  is "check writes nothing, in the home folder or elsewhere" "" "$(outside | diff "$FAKE/outside.before" -; h 'ls -d yanshu 2>/dev/null')"

  # Things on the shared host that have our names and are not ours: found before anything is made.
  docker volume create "${P}_db" >/dev/null
  docker run -d --name "$P-web-1" alpine:3.25.1 sleep 600 >/dev/null
  docker run -d --name "$NB-same-host" --label "com.docker.compose.project=$P" --label com.docker.compose.service=worker \
    --label com.docker.compose.project.working_dir=/srv/other alpine:3.25.1 sleep 600 >/dev/null
  printf 'FROM alpine:3.25.1\nRUN echo theirs > /made\n' | docker build -q -t "$P-backend:theirs" - >/dev/null
  theirs() { docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}' "$P-web-1" "$NB-same-host" 2>&1; docker image inspect -f '{{.Id}}' "$P-backend:theirs" 2>&1; }
  before=$(theirs)
  out=$(remote setup http://yanshu.example.com admin@example.com); is "setup makes no settings beside a volume that has the database's name" 1 $?
  has "and offers another name for the project" 'Then give another project name: setup http://yanshu.example.com admin@example.com <name>' "$out"
  out=$(remote check); is "check fails when names of ours are taken" 1 $?
  has "check: a volume with the database's name" "the volume ${P}_db exists and was not made by a Compose project $P" "$out"
  has "check: a container with a name ours would get" "the container $P-web-1 is not of this project, and has a name that ours would get" "$out"
  has "check: another Compose project of the same name" "the container $NB-same-host belongs to another Compose project that is also named $P \\(started from /srv/other\\)" "$out"
  has "check: an image under our name" "the image $P-backend:theirs was not built by a Compose project $P" "$out"
  has "check: and what follows" "FAIL +these have names or addresses of the project $P. 'up' refuses" "$out"
  docker volume rm "${P}_db" >/dev/null

  out=$(remote setup); is "setup needs address and admin" 1 $?
  out=$(remote setup "https://yanshu.example.com/" admin@example.com); is "setup refuses a trailing slash" 1 $?
  out=$(remote setup http://yanshu.example.com admin@example.com); ran "setup" 0 $? "$out"
  is ".env, the folder and the dumps are closed to other users; secrets open to the user's group only" "600 700 700 750" "$(h "stat -c %a $env yanshu yanshu/backups yanshu/secrets" | xargs)"
  is "random secrets" 2 "$(h "grep -cE '^(POSTGRES_PASSWORD|YANSHU_KEY_SECRET)=[0-9a-f]{48,64}\$' $env")"
  hasnt "secrets are not shown" "$(h "sed -n 's/^YANSHU_KEY_SECRET=//p' $env")" "$out"
  has "setup says how the nightly backup is started" 'Nightly backup \(03:30\): one line in the crontab of deploy' "$out"
  has "and that names are taken" "NOTE: these on this host have names or addresses of the project $P" "$out"
  is "the crontab has our line, and every other line as it was" "$cron
$ours" "$(h 'crontab -l')"
  sum=$(h "sha256sum $env"); out=$(remote setup https://other.example.com x@example.com)
  is "setup keeps an existing .env" "$sum" "$(h "sha256sum $env")"
  is "and our line is there once" 1 "$(h 'crontab -l' | grep -c '# yanshu: nightly backup$')"
  out=$(remote setup --remove-job); ran "setup --remove-job" 0 $? "$out"
  is "takes our line out and leaves every other" "$cron" "$(h 'crontab -l')"
  henv NET_PREFIX=10.213.82 "COMPOSE_PROJECT_NAME=$P" YANSHU_AUTH_MICROSOFT_CLIENT_ID=00000000-0000-4000-8000-000000000001
  # Addresses that another network has.
  docker network create --subnet 10.213.82.64/26 "${NB}_overlap-host" >/dev/null
  out=$(remote check); is "check fails without the job and when another network has our addresses" 1 $?
  has "check: the job is missing" "FAIL +the nightly backup is not installed: run 'setup'" "$out"
  has "check: it names the network and the setting" "the Docker network ${NB}_overlap-host has the addresses 10\\.213\\.82\\.64/26; ours would be 10\\.213\\.82\\.0/24\\. Put three other numbers into NET_PREFIX" "$out"
  out=$(remote setup); is "setup puts it back" "$cron
$ours" "$(h 'crontab -l')"

  out=$(remote code); ran "code" 0 $? "$out"
  id=$(newest); is "a release is named by its commit" "$(git -C "$SRC" rev-parse --short HEAD)" "$id"
  has "code says what is next" "Release $id is on the host" "$out"
  is "the release knows its id" "$id" "$(h "cat yanshu/releases/$id/VERSION")"
  out=$(remote code); has "the same commit makes no second release" 'Nothing new' "$out"; is "still one" "$id" "$(releases | xargs)"

  # "up" beside those things: nothing is built, started or removed.
  out=$(remote up); is "up refuses while names or addresses of ours are taken" 1 $?
  has "it lists them" "the container $NB-same-host belongs to another Compose project" "$out"; has "the network too" "the Docker network ${NB}_overlap-host" "$out"
  has "and says the way out" 'COMPOSE_PROJECT_NAME=<name>' "$out"; hasnt "nothing was built" 'Building|Built' "$out"
  out=$(remote status); is "and so does status, which would read the wrong containers" 1 $?
  is "nothing of ours was made: no container, network, volume or image" "" "$(docker ps -aq --filter "label=com.docker.compose.project.working_dir=$HHOME/yanshu/releases/$id"
    docker network ls --format '{{.Name}}' | grep "^${P}_"; docker volume ls -q | grep "^${P}_"; docker images -q "$P-web")"
  is "and theirs are as they were" "$before" "$(theirs)"
  docker rm -f "$P-web-1" "$NB-same-host" >/dev/null; docker rmi "$P-backend:theirs" >/dev/null; docker network rm "${NB}_overlap-host" >/dev/null

  out=$(remote up); ran "up" 0 $? "$out"
  has "up: version" "ok +$id\$" "$out"; has "up: healthy, and since when" 'ok +backend: running \(healthy\), since 20' "$out"; has "up: MCP" 'ok +MCP endpoint' "$out"
  has "up: public agents" 'ok +wake check' "$out"; has "up: file links" 'ok +file links' "$out"; has "up: no tunnel yet" 'tunnel: no TUNNEL_TOKEN' "$out"
  has "up: sign-in" 'ok +sign-in with Microsoft' "$out"; has "up: no backup yet" '- +no nightly dump yet' "$out"
  has "status asks from inside Docker" '^Inside Docker' "$out"; has "status: room for Docker's data" 'ok +[0-9]+ GB free for Docker.s data' "$out"
  has "status: age of the images that come from elsewhere" 'ok +db image: [0-9]+ days old' "$out"
  has "status: the secret's end date is not known" '- +the end date of the sign-in secret is unknown' "$out"
  has "status: the nightly job" 'ok +nightly backup: a line in the crontab of deploy, 03:30' "$out"
  has "status: the test that let this release through" "- +its backend API test: api_test/[0-9TZ]+_$id\$" "$out"
  has "status: room for files" 'ok +0 files, 0 MB of at most 5 GB; one file at most 50 MB' "$out"
  is "files lie in a volume of their own" "${P}_files" "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/files"}}{{.Name}}{{end}}{{end}}' "$(cid backend)")"
  has "nginx takes the file limit from the settings" 'client_max_body_size 50m;' "$(docker exec "$(cid web)" cat /tmp/nginx.conf)"
  is "no port is published on the host" "" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Ports}}' | grep -E '(0\.0\.0\.0|127\.0\.0\.1|\[::\]):')"
  is "every container has the name Compose gives it, inside the project" "$P-backend-1 $P-db-1 $P-web-1" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs)"
  # The account's Compose settings were for another project: none of them reached ours.
  is "the database is the release's own, not the service of that name in the account's COMPOSE_FILE" postgres "$(docker inspect -f '{{.Config.Image}}' "$(cid db)" | cut -d: -f1)"
  is "every container was started from the release's own file" "$HHOME/yanshu/releases/$id/docker-compose.yml,$HHOME/yanshu/releases/$id/deploy/tests/compose.stub.yml" \
    "$(for i in db backend web; do docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$(cid $i)"; done | sort -u)"
  is "the images are built for this host, not for the account's DOCKER_DEFAULT_PLATFORM" "$arch $arch" "$(docker image inspect -f '{{.Architecture}}' "$P-backend:$id" "$P-web:$id" | xargs)"
  is "no profile of the account's environment was started, and nothing under that project's name" "" "$(cid tunnel)$(docker ps -aq --filter label=com.docker.compose.project=other-project)"
  is "the running release" "releases/$id" "$(h 'readlink yanshu/current')"
  is "the images carry the release id" "$id $id" "$(label "$P-backend:$id") $(label "$P-web:$id")"
  is "image updaters are told to keep off" "false false false" "$(for i in db backend web; do docker inspect -f '{{index .Config.Labels "com.centurylinklabs.watchtower.enable"}}' "$(cid $i)"; done | xargs)"
  is "buildx keeps its notes in our folder, not in the user's" "yes no" "$(h '[ -d yanshu/.buildx ] && echo yes; [ -e .docker/buildx ] && echo yes || echo no' | xargs)"
  is "database locale" "b|C.UTF-8" "$(db "select datlocprovider, datlocale from pg_database where datname='yanshu'")"
  is "data is in the named volume" "${P}_db /var/lib/postgresql" "$(docker inspect -f '{{range .Mounts}}{{.Name}} {{.Destination}}{{end}}' "$(cid db)")"

  # The nightly job, started the way cron starts it: /usr/bin:/bin, no login, nothing of an SSH session.
  out=$(nightly); ran "the line in the crontab makes a dump" 0 $? "$out$(h 'tail -n 5 yanshu/backups/nightly.log' 2>&1)"
  is "one nightly dump, closed to other users" "1 600" "$(h 'ls yanshu/backups/yanshu_nightly_*.dump | wc -l; stat -c %a yanshu/backups/yanshu_nightly_*.dump' | xargs)"
  has "the log says so" 'yanshu_nightly_[0-9_]+\.dump \([0-9]+ bytes\)' "$(h 'tail -n 2 yanshu/backups/nightly.log')"
  has "status knows the nightly dump" 'ok +last nightly: yanshu_nightly_' "$(remote status)"

  # One command at a time: two that dumped in the same second wrote one file, and one died on a file that was gone.
  remote up > "$WORK/host-up.log" 2>&1 & i=$!
  sleep 2
  out=$(remote backup); is "a second command while 'up' is at work: refused" 1 $?
  has "it says who is at work" "Another command is changing things on this host: 'up' of deploy, started 20[0-9-]+ [0-9:]+, process [0-9]+\\. Run this one again" "$out"
  out=$(remote rollback --yes); is "rollback too" 1 $?; has "for the same reason" 'Another command is changing things' "$out"
  out=$(remote status); has "what only reads is not held up" '^Version' "$out"
  wait "$i"; ran "the first one ends as if nothing had been" 0 $? "$(cat "$WORK/host-up.log")"
  out=$(remote backup); ran "and afterwards the same command works" 0 $? "$out"
  # These two went past the lock: a "restart" in the middle of a restore brought the hub back on the database that was
  # about to be dropped, and what people wrote then was in no dump.
  h 'flock yanshu/.lock sleep 6' & i=$!
  sleep 1; before=$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}')
  out=$(remote restart); is "restart waits its turn like the others" 1 $?; has "for the same reason" 'Another command is changing things' "$out"
  out=$(remote stop); is "stop too" 1 $?; has "for the same reason" 'Another command is changing things' "$out"
  is "and every container runs on" "$before" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}')"
  wait "$i"
  # The nightly job has nobody to start it again: it waits.
  h 'flock yanshu/.lock sleep 4' & i=$!
  sleep 1
  before=$SECONDS; out=$(nightly); ran "the nightly job waits for a command that is at work" 0 $? "$out$(h 'tail -n 3 yanshu/backups/nightly.log' 2>&1)"
  is "and ran after it" yes "$([ $((SECONDS - before)) -ge 2 ] && echo yes || echo no)"
  wait "$i"
  is "two nightly dumps now, and no half-written one" "2 0" "$(h 'ls yanshu/backups/yanshu_nightly_*.dump | wc -l; ls yanshu/backups | grep -c "\.part$"' | xargs)"
  h 'ls -t yanshu/backups/yanshu_nightly_*.dump | tail -n +2 | xargs rm -f; rm -f yanshu/backups/yanshu_manual_*'
  h 'touch -d "2 days ago" yanshu/backups/yanshu_nightly_* yanshu/backups/nightly.since'
  henv "YANSHU_AUTH_MICROSOFT_SECRET_EXPIRES=$(date -v+12d +%F 2>/dev/null || date -d '+12 days' +%F)"
  # One file of 3 MB, one upload on its way, and room for less than that.
  docker exec "$(cid backend)" sh -c 'head -c 3145728 /dev/zero > /data/files/0123abcd; head -c 1048576 /dev/zero > /data/files/4567cdef.89ab.part'
  henv YANSHU_FILE_STORE_MAX_GB=0.003
  root 'pkill -x cron'
  out=$(remote status); is "status fails when the nightly backup stopped" 1 $?; has "and says so" 'FAIL +no nightly dump in the last 26 hours' "$out"
  has "status: a crontab that nothing reads" 'FAIL +the nightly backup is in the crontab, but no cron runs on this host' "$out"
  has "status: more files than the limit allows" 'FAIL +1 files, 4 MB: more than the 0.003 GB' "$out"
  has "status: the sign-in secret ends soon" 'FAIL +the sign-in secret or certificate ends in 1[12] days' "$out"
  root cron; hdel YANSHU_FILE_STORE_MAX_GB; h 'touch yanshu/backups/yanshu_nightly_*'

  # A certificate tells its own end date. The backend is another user than the one who put the file there.
  h 'cd yanshu/secrets && umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 400 -subj /CN=test -keyout key.pem -out crt.pem 2>/dev/null && cat key.pem crt.pem > entra.pem && rm key.pem crt.pem'
  henv YANSHU_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/yanshu/entra.pem
  out=$(remote status); has "a certificate that only its owner may read is closed to the backend, and status says so" 'FAIL +the backend cannot read /run/yanshu/entra.pem' "$out"

  h 'touch /tmp/before-check'; sleep 1
  out=$(remote check); ran "check with everything running" 0 $? "$out"
  is "restart policy of every service" 3 "$(grep -cE 'ok +(db|backend|web): restart policy unless-stopped' <<< "$out")"
  has "tunnel is known to be off" '- +tunnel: no TUNNEL_TOKEN' "$out"
  has "check: the nightly job" 'ok +nightly backup: a line in the crontab of deploy' "$out"
  has "check: the names are ours now" "ok +nothing else has a name of the project $P" "$out"
  has "check: the folder is closed" 'ok +/.*/yanshu is closed to every other user of this host' "$out"
  is "check changed no file" "" "$(h 'find . -newer /tmp/before-check -not -path "./.cache*"')"
  # Docker starts an image it has, for whatever processor: here one stands in the place of the tunnel.
  printf 'FROM scratch\nLABEL made=for-another-processor\n' | docker build -q --platform "linux/$other" -t "$P-foreign:1" - >/dev/null
  docker create --name "$P-tunnel-1" --label "com.docker.compose.project=$P" --label com.docker.compose.service=tunnel --label com.docker.compose.oneoff=False \
    --label "com.docker.compose.project.working_dir=$HHOME/yanshu/releases/$id" "$P-foreign:1" true >/dev/null 2>&1
  out=$(remote check); is "check fails when a container's image is for another processor" 1 $?
  has "and says which, and how to get the right one" "FAIL +tunnel: its image is built for $other, and this host is $arch: it runs under emulation, or not at all\\. .*docker pull --platform linux/$arch" "$out"
  hasnt "the others are for this host" "FAIL +(db|backend|web): its image is built for" "$out"
  # That container was made and never started: it is still seen, with the three that run.
  has "a container that never started is not left out of the answer" 'FAIL +tunnel: restart policy no' "$out"
  is "and the running ones are still all there" 3 "$(grep -cE 'ok +(db|backend|web): restart policy unless-stopped' <<< "$out")"
  has "status says it too" "FAIL +tunnel: its image is built for $other, and this host is $arch" "$(remote status)"
  docker rm "$P-tunnel-1" >/dev/null; docker rmi "$P-foreign:1" >/dev/null
  henv YANSHU_DEV_LOGIN=true YANSHU_FILE_MAX_MB=96; h 'chmod 755 yanshu'
  docker stop "$(cid backend)" >/dev/null; docker rm -f "$(cid web)" >/dev/null; docker update --restart no "$(cid db)" >/dev/null
  out=$(remote check); is "check fails when a service would not come back" 1 $?
  has "a stopped service" 'FAIL +backend: exited' "$out"; has "a missing service" 'FAIL +web: no container' "$out"; has "a wrong policy" 'FAIL +db: restart policy no' "$out"
  has "the developer sign-in is reported" 'FAIL +YANSHU_DEV_LOGIN is set' "$out"
  has "and a file limit that Cloudflare would not let through" 'FAIL +YANSHU_FILE_MAX_MB must be a number from 1 to 95' "$out"
  has "and a folder that other users of the host can read" 'FAIL +/.*/yanshu has mode 755, not 700' "$out"
  docker update --restart unless-stopped "$(cid db)" >/dev/null
  henv TUNNEL_TOKEN=not-a-token
  out=$(remote up); is "up refuses the developer sign-in together with the tunnel" 1 $?; has "and says which two" 'YANSHU_DEV_LOGIN and TUNNEL_TOKEN are both set' "$out"
  hdel YANSHU_DEV_LOGIN
  out=$(remote up); is "up refuses a file limit that Cloudflare would not let through" 1 $?; has "and says so" 'YANSHU_FILE_MAX_MB in .env must be a number from 1 to 95' "$out"
  hdel YANSHU_FILE_MAX_MB

  out=$(remote stop); is "stop" "0 " "$? $(docker ps -q --filter "label=com.docker.compose.project=$P")"
  out=$(remote up); is "a wrong tunnel token is reported" 1 $?; has "with the reason" 'token is not valid' "$out"
  # The version is the one that ran: an earlier one reads the same .env, so no way back is named.
  has "and what to do: the version did not change" "The version did not change: $id was installed already\\. What changed is \\.env or the host: correct it and run 'up' again" "$out"
  hasnt "going back is not offered as the cure" 'remote\.sh rollback' "$out"
  hdel TUNNEL_TOKEN
  out=$(remote up); ran "up without the tunnel again" 0 $? "$out"; is "tunnel container is gone" "" "$(cid tunnel)"
  is "up closes the folder again, and opens the secrets to the user's group and to nobody else" "700 750 640" "$(h 'stat -c %a yanshu yanshu/secrets yanshu/secrets/entra.pem' | xargs)"
  is "through that group the backend, an ordinary user of its own, reads the certificate" "10001 yes" "$(docker exec "$(cid backend)" sh -c 'id -u; test -r /run/yanshu/entra.pem && echo yes' | xargs)"
  hasnt "status has no complaint about it any more" 'cannot read' "$out"
  has "status: the certificate's end date" 'ok +the sign-in secret or certificate is good for 399 more days' "$out"
  has "status counts the files, not an unfinished upload" 'ok +1 files, 4 MB of at most 5 GB' "$out"

  before=$(docker inspect -f '{{.State.StartedAt}}' "$(cid backend)")
  out=$(remote restart); ran "restart" 0 $? "$out"; has "restart waits until it is healthy" 'backend was restarted and is healthy' "$out"
  has "and says how long the backend was away" 'The backend was away for [0-9]+ s' "$out"
  is "restart: the same container, started anew" no "$([ "$before" = "$(docker inspect -f '{{.State.StartedAt}}' "$(cid backend)")" ] && echo yes || echo no)"
  out=$(remote restart everything); is "restart takes one known service" 1 $?
  has "logs" 'database system is ready' "$(remote logs db)"
  is "no file of ours is left half-written in the folder" "" "$(h 'ls -A yanshu | grep -E "^\.(gap|env\.new)"')"

  h "mv $env /tmp/saved.env"
  out=$(remote setup http://yanshu.example.com admin@example.com); is "no new .env beside an existing database" 1 $?
  h "mv /tmp/saved.env $env"
  untouched
}

backup() {
  local out i env=yanshu/.env b=yanshu/backups first name
  linux_host backup systemd docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/backup-src" || return
  stub_source "$SRC"
  trap 'clean $P' EXIT
  # A timer of this user that is none of ours.
  h 'mkdir -p .config/systemd/user && printf "[Timer]\nOnCalendar=weekly\n" > .config/systemd/user/other.timer'; outside > "$FAKE/outside.before"

  # A host with systemd and without cron, before its administrator did anything for us.
  out=$(remote check); is "check fails until the administrator has done one thing" 1 $?
  has "check: Docker starts with the machine" 'ok +Docker starts when the machine starts \(docker\.service is enabled\)' "$out"
  has "check: no cron, so a timer of the user, which would stop at logout; with the command for the administrator" \
    'FAIL +no cron here, and a systemd user timer runs only while deploy is logged in\. The administrator, once: sudo loginctl enable-linger deploy' "$out"
  has "check: the job is still to come, by systemd" "- +the nightly backup comes with 'setup' \\(systemd\\)" "$out"
  is "that is its only complaint" 1 "$(grep -c FAIL <<< "$out")"
  root 'systemctl disable -q docker'
  has "check: a Docker that does not start with the machine, with the command for the administrator" \
    'FAIL +Docker does not start when the machine starts \(docker\.service is disabled\)\. The administrator, once: sudo systemctl enable docker\.service' "$(remote check)"
  root 'systemctl enable -q docker; loginctl enable-linger deploy'
  out=$(remote check); ran "check passes after that" 0 $? "$out"

  out=$(remote setup http://yanshu.example.com admin@example.com); ran "setup" 0 $? "$out"
  has "setup says that it is a timer" 'Nightly backup \(03:30\): the systemd user timer yanshu-backup\.timer, as this host has no cron for deploy' "$out"
  is "the timer is enabled and waits" "enabled active" "$(h 'systemctl --user is-enabled yanshu-backup.timer; systemctl --user is-active yanshu-backup.timer' | xargs)"
  has "for 03:30" ' 03:30:00 ' "$(h 'systemctl --user show yanshu-backup.timer -p NextElapseUSecRealtime --value')"
  is "systemd finds no fault in the two units" "" "$(h 'systemd-analyze --user verify .config/systemd/user/yanshu-backup.timer 2>&1' | grep -v other.timer)"
  out=$(remote setup); is "setup again changes nothing" "enabled active 3" "$(h 'systemctl --user is-enabled yanshu-backup.timer; systemctl --user is-active yanshu-backup.timer; find .config/systemd/user -name "yanshu*" | wc -l' | xargs)"
  has "check: the timer, and when it runs next" 'ok +nightly backup: systemd user timer yanshu-backup\.timer, next run .* 03:30:00' "$(remote check)"
  out=$(remote setup --remove-job); ran "setup --remove-job" 0 $? "$out"
  is "takes the two units out; the user's other timer and every other file are as before" "" "$(outside | diff "$FAKE/outside.before" -)"
  hasnt "systemd knows it no more" 'yanshu' "$(h 'systemctl --user list-timers --all')"
  out=$(remote setup); has "setup puts it back" active "$(h 'systemctl --user is-active yanshu-backup.timer')"
  henv NET_PREFIX=10.213.84 "COMPOSE_PROJECT_NAME=$P"
  remote code >/dev/null; out=$(remote up); ran "up" 0 $? "$out"
  has "status: the timer" 'ok +nightly backup: systemd user timer' "$out"; has "status: Docker at boot" 'ok +Docker starts when the machine starts' "$out"
  docker build -q --label "com.docker.compose.project=$P" -t "$P-age:1.4.0" "$ROOT/deploy/age" >/dev/null &

  db "create table t as select 'one' as v"
  # As in the backend's migration; "run.sh real" writes to the real one.
  db "create table ops_status (name text primary key, at timestamptz not null default now(), detail jsonb not null default '{}')"
  # Started by systemd as the timer would: the user's service, not a shell of ours.
  out=$(nightly); ran "the timer's service makes a dump" 0 $? "$out$(h "tail -n 5 $b/nightly.log" 2>&1)"
  first=$(h "ls $b/yanshu_nightly_*.dump"); is "dump mode" 600 "$(h "stat -c %a $first")"
  has "its log is in our folder" 'yanshu_nightly_[0-9_]+\.dump \([0-9]+ bytes\)' "$(h "cat $b/nightly.log")"
  is "the database knows of the dump" "nightly|$(basename "$first")" "$(db "select detail->>'kind', detail->>'file' from ops_status where name = 'backup' and at > now() - interval '1 minute'")"
  has "status knows the nightly dump" 'ok +last nightly' "$(remote status)"
  # shellcheck disable=SC2016
  h 'cd yanshu/backups && for i in $(seq 10 29); do : > yanshu_nightly_202601${i}_033000.dump; done; : > yanshu_manual_20260101_000000.dump'
  h "cat $first" > "$WORK/good.dump"
  sleep 1; nightly >/dev/null
  is "14 nightly dumps are kept" 14 "$(h "find $b -name 'yanshu_nightly_*' | wc -l")"
  is "the oldest went first" no "$(h "[ -e $b/yanshu_nightly_20260117_033000.dump ] && echo yes || echo no")"
  is "other kinds are not touched" yes "$(h "[ -e $b/yanshu_manual_20260101_000000.dump ] && echo yes || echo no")"

  db "update t set v = 'two'"
  echo garbage > "$WORK/bad.dump"
  out=$(remote restore "$WORK/bad.dump" --yes); is "a bad dump is refused" 1 $?
  is "live data unchanged" two "$(db 'select v from t')"
  out=$(remote restore "$WORK/good.dump"); is "restore asks first" 1 $?
  # While the backend is stopped somebody takes its address, so it returns with another one, of which nginx hears within
  # 5 s (here 12, to be sure to meet it). Until then the site answered 503, and an "up" that had gone well ended with FAIL.
  docker exec "$(cid web)" sh -c 'sed -i "s/valid=5s/valid=12s/" /tmp/nginx.conf && nginx -s reload -c /tmp/nginx.conf' 2>/dev/null
  docker create --name "$NB-holder" --network "${P}_app" --ip "$(docker inspect -f "{{(index .NetworkSettings.Networks \"${P}_app\").IPAddress}}" "$(cid backend)")" alpine:3.25.1 sleep 600 >/dev/null
  { until docker start "$NB-holder"; do sleep 0.1; done; } >/dev/null 2>&1 & i=$!
  out=$(remote restore "$WORK/good.dump" --yes); ran "restore from this machine" 0 $? "$out"
  is "when it says that the backend runs again, the site answers" "200 running" "$(inside -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/healthz) $(docker inspect -f '{{.State.Status}}' "$NB-holder")"
  kill "$i" 2>/dev/null; docker rm -f "$NB-holder" >/dev/null
  is "restored data" one "$(db 'select v from t')"
  hasnt "a database without the hub's tables has nothing to be done again" 'Undone by|nobody was shut out|from memory' "$out"
  has "restore starts the backend again" 'healthy' "$(status_of backend)"
  is "the uploaded copy is removed" "" "$(h "find $b -name 'upload_*'")"
  has "after a restore the database knows of the safety copy" '^restore\|yanshu_restore_' "$(db "select detail->>'kind', detail->>'file' from ops_status where name = 'backup'")"
  out=$(remote restore); has "restore lists dumps" 'yanshu_restore_' "$out"
  out=$(remote restore "$(basename "$(h "find $b -name 'yanshu_restore_*'")")" --yes); is "undo with the safety copy" two "$(db 'select v from t')"

  # Encrypted to a public key: the private half never comes to the host.
  wait
  docker run --rm --entrypoint age-keygen "$P-age:1.4.0" -pq=false > "$WORK/key.txt" 2>/dev/null
  henv "BACKUP_AGE_RECIPIENT=$(sed -n 's/^# public key: //p' "$WORK/key.txt")"
  out=$(remote backup); ran "backup with a recipient" 0 $? "$out"
  name=$(basename "$(h "find $b -name 'yanshu_manual_*.dump.age'")")
  is "the dump is an age file" age-encryption.org/v1 "$(h "head -n 1 $b/$name")"
  h "cat $b/$name" | docker exec -i "$(cid db)" pg_restore -l >/dev/null 2>&1; is "and no archive that the host could read" 1 $?
  out=$(remote restore "$name" --yes); is "an encrypted dump needs its key" 1 $?; has "and says how" '--identity' "$out"
  db "update t set v = 'three'"
  # "age" on this machine: the same tool, from the image.
  # shellcheck disable=SC2016
  printf '#!/bin/sh\nexec docker run --rm -i -u "$(id -u)" -v "%s:%s" --entrypoint age %s "$@"\n' "$WORK" "$WORK" "$P-age:1.4.0" > "$SHIMS/age"; chmod +x "$SHIMS/age"
  mkdir "$WORK/tmp"
  # shellcheck disable=SC2016
  h 'cd yanshu/backups && for i in 1 2 3; do : > yanshu_restore_2026010${i}_000000.dump; done; touch /tmp/before-age'
  out=$(TMPDIR=$WORK/tmp remote restore "$name" --identity "$WORK/key.txt" --yes); ran "restore of an encrypted dump, opened on this machine" 0 $? "$out"
  is "its data" two "$(db 'select v from t')"
  is "no readable copy stays behind, there or here" "" "$(h "find $b -name 'upload_*' -o -name 'yanshu_manual_*.dump' -newer /tmp/before-age"; find "$WORK/tmp" -type f)"
  is "what rollback and undo read stays readable" 0 "$(h "find $b \\( -name 'yanshu_restore_*' -o -name 'yanshu_update_*' \\) -name '*.age' | wc -l")"
  is "and of those only three are kept" "3 no" "$(h "find $b -name 'yanshu_restore_*' | wc -l; [ -e $b/yanshu_restore_20260101_000000.dump ] && echo yes || echo no" | xargs)"

  mkdir -p "$WORK/copies" "$WORK/Dropbox/copies"
  out=$(remote pull "$WORK/copies"); ran "pull" 0 $? "$out"
  is "pull brings the nightly and manual dumps" "manual nightly" "$(find "$WORK/copies" -type f | sed -E 's/.*yanshu_([a-z]+)_.*/\1/' | sort -u | xargs)"
  out=$(remote pull "$WORK/Dropbox/copies"); is "into a synced folder: only encrypted dumps" "$name" "$(find "$WORK/Dropbox/copies" -type f -exec basename {} \; | paste -sd' ' -)"
  hdel BACKUP_AGE_RECIPIENT

  db "drop table ops_status"
  out=$(remote backup); is "a database without the table still gets its dump" 0 $?; has "with a note" 'NOTE: the dump is good' "$out"

  # A data folder that PostgreSQL no longer accepts, as after a power cut at the wrong moment.
  docker stop "$(cid db)" >/dev/null
  docker run --rm -u 0 -v "${P}_db:/v" --entrypoint sh "$P-web:$(newest)" -c ': > /v/18/docker/global/pg_control' 2>&1
  out=$(remote restore "$WORK/good.dump" --yes); is "restore cannot use a database that does not start" 1 $?; has "and names the way out" 'restore --fresh' "$out"
  out=$(remote up); is "nor can up" 1 $?; has "which says so" 'The database does not start' "$out"
  out=$(remote restore "$WORK/good.dump" --fresh); is "restore --fresh asks first" 1 $?
  out=$(remote restore "$WORK/good.dump" --fresh --yes); ran "restore --fresh" 0 $? "$out"
  has "it says that nobody can read any more what was decided since the dump" 'cannot be read here\. Do it again first, from memory: accounts disabled' "$out"
  has "and reminds of it at the end" 'do again what is listed above' "$(tail -n 1 <<< "$out")"
  is "its data" one "$(db 'select v from t')"
  name=$(docker volume ls -q | grep "^${P}_db_damaged")
  has "the damaged data is kept aside" "^${P}_db_damaged_[0-9_]+\$" "$name"
  is "under the project's label, like everything we make in Docker" "$P" "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$name")"
  has "and the backend runs again" 'healthy' "$(status_of backend)"

  docker ps -aq --filter "label=com.docker.compose.project=$P" | xargs docker rm -fv >/dev/null; docker volume rm "${P}_db" >/dev/null
  h 'rm yanshu/current'
  out=$(remote restore "$WORK/good.dump" --yes); ran "restore on a new machine" 0 $? "$out"; has "says what is next" 'remote.sh up' "$out"
  is "data on the new machine" one "$(db 'select v from t')"

  remote setup --remove-job >/dev/null
  untouched
}

next_release() { # number [what]: a further commit, with a stub that fails in that way or in none; prints the new release
  sed "s/^${2:-NOTHING} = False/${2:-} = True/" "$ROOT/deploy/tests/stub_backend.py" > "$SRC/deploy/tests/stub_backend.py"
  echo "# release $1" >> "$SRC/deploy/tests/stub_backend.py"
  commit "$SRC" "release $1" >/dev/null; tested "$SRC"
  remote code >/dev/null; newest
}

release() {
  local out r1 r2 r4 before loose failed back
  linux_host release cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/release-src" || return
  stub_source "$SRC"
  trap 'clean $P' EXIT
  remote setup http://yanshu.example.com admin@example.com >/dev/null; henv NET_PREFIX=10.213.85
  remote code >/dev/null; r1=$(newest); out=$(remote up); ran "first version" 0 $? "$out"
  hasnt "nothing to go back to yet" 'rollback' "$out"
  out=$(remote rollback --yes); is "rollback without an earlier version" 1 $?
  db "create table alembic_version as select 'r1' as version_num; create table t as select 'one' as v"

  # A version whose migration fails: the old one never stops.
  r2=$(next_release 2 MIGRATE_FAILS)
  before=$(cid backend)
  out=$(remote up); is "a failing migration fails 'up'" 1 $?
  has "and says that nothing was swapped" "nothing was swapped: version $r1 is still serving" "$out"
  is "the old containers were not touched" "$before running healthy" "$(cid backend) $(status_of backend)"
  is "the site still answers" 200 "$(inside -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/healthz)"
  is "the running release is the old one" "releases/$r1" "$(h 'readlink yanshu/current')"
  # Nothing of that try stays. Its record of a way back would outlive it, and the next "up" would keep it: a later
  # rollback then loaded the dump of the failed try, and everything written since was lost.
  is "a failed migration leaves no record of a way back, and no images under that name" "no no" \
    "$(h '[ -e yanshu/rollback ] && echo yes || echo no') $(docker image inspect "$P-backend:previous" >/dev/null 2>&1 && echo yes || echo no)"
  failed=$(h 'ls yanshu/backups/yanshu_update_*.dump | sort | tail -n 1 | xargs basename')
  # The old version goes on serving: this stands for the messages of the hours or days until a fixed version comes.
  db "update t set v = 'written between'"; sleep 1.1

  # A good version, and the first one with the installation's own logo.
  has "until then there is none beside the product's own" '^{}$' "$(inside http://127.0.0.1:8080/brand/brand.json)"
  own_logo "$SRC"; r4=$(next_release 4)
  has "a logo is named in the release id" '^[0-9a-f]{7,40}-[0-9a-f]{7}$' "$r4"
  # Two that came long ago. Their names say nothing about their age: commits have no order.
  # shellcheck disable=SC2016
  h 'cd yanshu/releases && for r in fffffff eeeeeee; do mkdir $r; echo $r > $r/VERSION; echo 0 > $r/ARRIVED; done'
  docker tag "$P-web:$r1" "$P-web:fffffff"
  docker exec "$(cid backend)" sh -c 'echo shared > /data/files/one'
  # An image of ours that lost its name: "up" clears it away. The other project has one too.
  loose=$(printf 'FROM alpine:3.25.1\nLABEL com.docker.compose.project=%s\nRUN echo one > /made\n' "$P" | docker build -q -)
  is "two images without a name wait to be cleared away: ours and the other project's" 2 "$(docker images -q --no-trunc --filter dangling=true | grep -c -e "$loose" -e "$(cat "$WORK/neighbour.loose")")"
  out=$(remote up); ran "a new version" 0 $? "$out"
  has "up: the new version runs" "ok +$r4\$" "$out"; is "up: both containers are the new ones" "$r4 $r4" "$(label "$(cid backend)") $(label "$(cid web)")"
  has "up: the page shows the installation's logo" '"name": "Example Ltd."' "$(inside http://127.0.0.1:8080/brand/brand.json)"
  has "and status names it" 'its logo: Example Ltd\.' "$(remote status)"
  is "the picture itself" "$(shasum -a 256 < "$SRC/private/brand/logo.png")" "$(inside http://127.0.0.1:8080/brand/logo.png | shasum -a 256)"
  has "up measures how long the backend was away" 'The backend was away for [0-9]+ s' "$out"
  is "the images of the old version are kept" "$r1 $r1" "$(label "$P-backend:previous") $(label "$P-web:previous")"
  is "a dump before each update" yes "$([ "$(h "find yanshu/backups -name 'yanshu_update_*' | wc -l")" -ge 2 ] && echo yes || echo no)"
  back=$(h "sed -n 's/^dump=//p' yanshu/rollback")
  is "the way back is the dump of this 'up', not the one of the try that failed before it" "$(h 'ls yanshu/backups/yanshu_update_*.dump | sort | tail -n 1 | xargs basename') no" \
    "$back $([ "$back" = "$failed" ] && echo yes || echo no)"
  has "and it holds what was written in between" 'written between' "$(h "cat yanshu/backups/$back" | docker exec -i "$(cid db)" pg_restore -a -t t -f - 2>&1)"
  is "old releases and their images go; the one to return to stays" "$r1 $r2 $r4 gone" "$(releases | xargs) $(docker image inspect "$P-web:fffffff" >/dev/null 2>&1 && echo kept || echo gone)"
  is "of the images without a name ours is gone, the other project's is still there" "gone kept" \
    "$(docker image inspect "$loose" >/dev/null 2>&1 && echo kept || echo gone) $(docker image inspect "$(cat "$WORK/neighbour.loose")" >/dev/null 2>&1 && echo kept || echo gone)"
  is "what agents shared is still there under the new version" shared "$(docker exec "$(cid backend)" cat /data/files/one)"
  db "update t set v = 'written by the new version'"
  out=$(remote rollback); has "without a change of the database, rollback keeps the data" 'all data stays' "$out"
  out=$(remote rollback --yes); ran "rollback of a good version" 0 $? "$out"
  is "the old version, the new data" "$r1 written by the new version" "$(label "$(cid backend)") $(db 'select v from t')"
  is "and the files" shared "$(docker exec "$(cid backend)" cat /data/files/one)"
  out=$(remote up "$r4"); ran "a version can be named" 0 $? "$out"; has "and runs" "ok +$r4\$" "$out"
  untouched
}

rollback() {
  local out r1 r3
  linux_host rollback cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/rollback-src" || return
  stub_source "$SRC"
  trap 'clean $P' EXIT
  remote setup http://yanshu.example.com admin@example.com >/dev/null; henv NET_PREFIX=10.213.86
  remote code >/dev/null; r1=$(newest); out=$(remote up); ran "first version" 0 $? "$out"
  db "create table alembic_version as select 'r1' as version_num; create table t as select 'one' as v"

  # A version that never becomes healthy, after a migration that changed the database.
  r3=$(next_release 3 UNHEALTHY)
  out=$(remote up); is "a version that does not become healthy fails 'up'" 1 $?; has "and points to rollback" "To return to version $r1: remote.sh rollback" "$out"
  is "the images of the old version are kept" "$r1 $r1" "$(label "$P-backend:previous") $(label "$P-web:previous")"
  db "update alembic_version set version_num = 'r3'; update t set v = 'written by the bad version'"
  out=$(remote status); has "status shows what is installed and what runs" "FAIL +$r1 is installed, but the containers run: backend=$r3 web=$r3" "$out"
  has "status names the way back" "- +'rollback' returns to $r1" "$out"
  out=$(remote rollback); is "rollback asks first" 1 $?; has "and says what is lost" "the data goes back to yanshu_update_.*everything written since then is lost" "$out"
  has "and that what was shut out since is back" 'accounts, rights, agents and keys that were taken away since are back' "$out"
  has "with the time of that dump" 'the data goes back to yanshu_update_[0-9_]+\.dump, made 20[0-9-]+ [0-9:]+: everything written since' "$out"
  has "and since when the version it leaves is there" "Back to version $r1 \\(leaving $r3, put in on 20[0-9-]+ [0-9:]+\\)" "$out"
  hasnt "a fresh change of version needs no word about its age" 'NOTE: that was' "$out"
  # Long after: the record is as old as the last change of version, and a fault of today has another cause.
  h 'touch -d "40 days ago" yanshu/rollback'
  out=$(remote rollback); has "a way back that is weeks old is named as such" "NOTE: that was 40 days ago\\. If $r3 worked until a change of \\.env or of the host, going back does not help" "$out"
  h 'touch yanshu/rollback'
  is "nothing changed yet" "written by the bad version" "$(db 'select v from t')"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"
  has "rollback: the old version runs" "ok +$r1\$" "$out"; has "rollback: healthy" 'ok +backend: .*healthy' "$out"
  is "rollback: the data from before the update" "one r1" "$(db 'select v, version_num from t, alembic_version' | tr '|' ' ')"
  is "rollback: a safety copy of what was replaced" 1 "$(h "find yanshu/backups -name 'yanshu_restore_*' | wc -l")"
  out=$(remote up); ran "up after a rollback" 0 $? "$out"; has "does not start the version that was left" "^Version $r1, running: $r1" "$out"
  untouched

  # Leaving the host for good, as OPERATIONS.md says ("A shared host"): by the project's name, and by nothing wider.
  remote stop >/dev/null; remote setup --remove-job >/dev/null
  out=$(h "docker compose -p $P down --volumes --rmi all; docker image ls -q --filter 'reference=$P-*' | xargs -r docker image rm -f" 2>&1); ran "the project is taken off the host by its name" 0 $? "$out"
  is "nothing of it is left in Docker" "" "$(docker ps -aq --filter "label=com.docker.compose.project=$P"; docker volume ls -q | grep "^${P}_"; docker network ls --format '{{.Name}}' | grep "^${P}_"; docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$P-")"
  is "and the other project is still as it was" "$(cat "$WORK/neighbour.before")" "$(neighbour_state)"
}

json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)" 2>/dev/null; }
healthy() { # service, seconds
  local i
  for ((i = 0; i < $2; i++)); do
    if [[ $(status_of "$1") == *" healthy" ]]; then echo yes; return; fi
    sleep 1
  done
  echo no
}

real() {
  local out before env=yanshu/.env result app='' url=http://localhost:18183 me=admin@example.com id
  if [ -f "$ROOT/backend/app/api/__init__.py" ] && [ -f "$ROOT/backend/app/mcp_server/__init__.py" ]; then app=1; fi
  # In the network of the machine that runs Docker, as a real host is: the port of the local run is reachable from it.
  linux_host real cron docker-compose.yml:deploy/compose.local.yml "$WORK/real-src" --network host || return
  trap 'clean $P' EXIT
  # The files as they are here, committed or not, as a repository of their own, with the logo of some company.
  mkdir -p "$SRC"
  rsync -a --exclude node_modules --exclude .venv --exclude dist --exclude __pycache__ --exclude '.*_cache' --exclude test-results --exclude '.env' --exclude '*.log' \
    "$ROOT/backend" "$ROOT/frontend" "$ROOT/deploy" "$ROOT/docker-compose.yml" "$ROOT/.env.example" "$ROOT/.gitignore" "$ROOT/.gitattributes" "$SRC/"
  own_logo "$SRC"; commit "$SRC" >/dev/null; tested "$SRC"

  remote setup $url $me >/dev/null
  henv YANSHU_DEV_LOGIN=true NET_PREFIX=10.213.83 WEB_PORT=18183 "COMPOSE_PROJECT_NAME=$P" 'YANSHU_HELP_VIDEO_ZH=https://youtu.be/deploytest0?si=x'
  out=$(remote code); ran "code" 0 $? "$out"; id=$(newest)
  out=$(remote up); result=$?
  if grep -q 'Error loading ASGI app' <<< "$out"; then
    out=$(docker run --rm -e YANSHU_DATABASE_URL=postgresql://u:p@127.0.0.1:1/x -e YANSHU_KEY_SECRET=0123456789abcdef0123456789abcdef0123 \
      --entrypoint python "$P-backend:$id" -c 'import app.main as m; m.create_app()' 2>&1 | tail -n 4)
    is "the application can be loaded" "" "$out"
    # The packaging is still tested, with the core alone.
    app=''; rm -rf "$SRC/backend/app/api" "$SRC/backend/app/mcp_server"
    commit "$SRC" >/dev/null; tested "$SRC"; remote code >/dev/null; id=$(newest); out=$(remote up); result=$?
  fi
  if [ -n "$app" ]; then ran "up" 0 $result "$out"; fi
  is "the images build and all three containers are healthy" 3 "$(grep -cE 'ok +(db|backend|web): .*healthy' <<< "$out")"
  if ! grep -q 'ok *web: ' <<< "$out"; then tail -n 60 <<< "$out"; return; fi
  has "web page" 'ok +web page' "$out"; has "backend and database" 'ok +backend and database' "$out"
  has "version" "ok +$id\$" "$out"
  has "status says that sign-in is off" '- +sign-in with Microsoft is off' "$out"
  is "backend user" 10001 "$(docker exec "$(cid backend)" id -u)"; is "web user" 101 "$(docker exec "$(cid web)" id -u)"
  out=$(docker version --format '{{.Server.Arch}}')
  is "built on the host for the host's own processor ($out)" "$out $out" "$(docker image inspect -f '{{.Architecture}}' "$P-backend:$id" "$P-web:$id" | xargs)"
  is "the images carry the release id" "$id $id" "$(label "$P-backend:$id") $(label "$P-web:$id")"
  is "no tests or secrets in the backend image" "" "$(docker exec "$(cid backend)" sh -c 'ls -a /srv | grep -E "^(tests|\.env.*|\.venv)$"')"
  has "the schema is the newest one" '\(head\)$' "$(docker exec "$(cid backend)" alembic current 2>/dev/null)"
  is "ordinary routes give up after 60 s" 1 "$(docker exec "$(cid web)" grep -c 'proxy_read_timeout 60s;' /tmp/nginx.conf)"
  is "first administrator" "active|t" "$(db "select status, is_admin from users where email = '$me'")"
  # The logo of the installation: on the page, and in no image.
  is "the page serves the installation's logo" "$(shasum -a 256 < "$SRC/private/brand/logo.png")" "$(curl -s "$url/brand/logo.png" | shasum -a 256)"
  is "the image names none" "brand.json" "$(docker run --rm --entrypoint ls "$P-web:$id" /usr/share/nginx/html/brand | xargs)"
  # The one place the backend may write to, apart from /tmp.
  is "files lie in a volume that belongs to the backend's user" "${P}_files 10001 700" \
    "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/files"}}{{.Name}}{{end}}{{end}}' "$(cid backend)") $(docker exec "$(cid backend)" stat -c '%u %a' /data/files)"
  is "it can write there and not beside its code" "yes no" "$(docker exec "$(cid backend)" sh -c 'touch /data/files/probe && rm /data/files/probe && echo yes; touch /srv/probe 2>/dev/null && echo yes || echo no' | xargs)"

  if [ -n "$app" ]; then use_site; else echo "skip sign-in, joining, a shared file, public agent, open stream: backend/app/api or backend/app/mcp_server is missing or cannot be loaded"; fi

  # What "status" asks through Cloudflare, here at the local port: no tunnel runs, so only that container is missing.
  h "sed -i 's/^YANSHU_DEV_LOGIN=/#&/' $env"; henv TUNNEL_TOKEN=none
  out=$(remote status)
  h "sed -i -e '/^TUNNEL_TOKEN=/d' -e 's/^#YANSHU_DEV_LOGIN=/YANSHU_DEV_LOGIN=/' $env"
  is "status asks the public address too: page, health, MCP, wake check, file links" 5 "$(sed -n '/^Through Cloudflare/,/^Files/p' <<< "$out" | grep -c '^  ok')"
  is "and inside Docker everything answers" "" "$(sed -n '/^Inside Docker/,/^Through Cloudflare/p' <<< "$out" | grep FAIL)"

  # Sign-in with a certificate: the real backend, an ordinary user of its own, reads the file of another user of the host.
  h 'cd yanshu/secrets && umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 400 -subj /CN=test -keyout key.pem -out crt.pem 2>/dev/null && cat key.pem crt.pem > entra.pem && rm key.pem crt.pem'
  henv YANSHU_AUTH_MICROSOFT_TENANT_ID=00000000-0000-4000-8000-00000000a001 YANSHU_AUTH_MICROSOFT_CLIENT_ID=00000000-0000-4000-8000-00000000a002 YANSHU_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/yanshu/entra.pem
  out=$(remote up); ran "up with a sign-in certificate" 0 $? "$out"
  has "sign-in with Microsoft is configured" 'ok +sign-in with Microsoft is configured' "$out"; hasnt "and the backend can read the certificate" 'cannot read' "$out"
  has "whose end date status shows" 'ok +the sign-in secret or certificate is good for 399 more days' "$out"
  is "the backend loads the key from it" "10001 RSAPrivateKey" "$(docker exec "$(cid backend)" python -c '
import os
from cryptography.hazmat.primitives.serialization import load_pem_private_key
print(os.getuid(), type(load_pem_private_key(open("/run/yanshu/entra.pem", "rb").read(), None)).__name__.lstrip("_"))' 2>&1 | xargs)"
  is "on the host the folder is closed to others, the certificate open to the user's group only" "700 750 640" "$(h 'stat -c %a yanshu yanshu/secrets yanshu/secrets/entra.pem' | xargs)"

  # The new version reads its settings before anything else: a wrong one is no failed migration, and one line cures it.
  before="$(cid backend) $(cid web)"
  henv YANSHU_KEY_IDLE_DAYS=90
  out=$(remote up); is "a setting out of its bounds ends 'up'" 1 $?
  has "it is named, with what is wrong with it" 'key_idle_days Input should be less than or equal to 60' "$(tr -s '\n ' ' ' <<< "$out")"
  has "and the last line speaks of settings too" "The new version refused its settings, or its migration failed, so nothing was swapped: version $id is still serving" "$out"
  is "the containers were not touched" "$before" "$(cid backend) $(cid web)"
  hdel YANSHU_KEY_IDLE_DAYS

  if [ -n "$app" ]; then before_dump; fi
  out=$(remote backup); is "backup" 1 "$(h "find yanshu/backups -name 'yanshu_manual_*' | wc -l")"
  is "the real schema takes note of a dump" manual "$(db "select detail->>'kind' from ops_status where name = 'backup' and at > now() - interval '1 minute'")"
  if [ -n "$app" ]; then after_dump; fi
  db "update users set display_name = 'changed'"
  # As if somebody had generated the installed migration anew with one more column: the revision is recorded here, so
  # the upgrade does nothing and says that all is well, and the pages that read the table fail.
  db "alter table questions drop column answers"
  out=$(remote up); is "a migration that was edited after it was installed ends 'up'" 1 $?
  has "it says what is missing" "New upgrade operations detected.*answers" "$(tr '\n' ' ' <<< "$out")"; has "and nothing was swapped" "nothing was swapped: version $id is still serving" "$out"
  is "the containers were not touched" "$before" "$(cid backend) $(cid web)"
  out=$(remote restore "$(basename "$(h "find yanshu/backups -name 'yanshu_manual_*'")")" --yes); ran "restore with the real schema" 0 $? "$out"
  is "restored data" 0 "$(db "select count(*) from users where display_name = 'changed'")"
  if [ -n "$app" ]; then
    after_restore
    out=$(remote restore "$(basename "$(h "find yanshu/backups -name 'yanshu_manual_*'")")" --fresh --yes); ran "the same dump into a new database" 0 $? "$out"
    is "there too no counter is behind and no browser signed in" "2 0 0" \
      "$(db "select count(*) || ' ' || count(*) filter (where key_issued < extract(epoch from now()) - 600) from agents") $(db 'select count(*) from web_sessions')"
    has "and what to do again has to come from memory" 'cannot be read here' "$out"
    api -o /dev/null -d '{"email":"'"$me"'"}' "$url/api/auth/dev"
  fi
  out=$(nightly); ran "the line in the crontab makes a dump of the real database" 0 $? "$out$(h 'tail -n 5 yanshu/backups/nightly.log' 2>&1)"
  is "of which the real schema takes note too" nightly "$(db "select detail->>'kind' from ops_status where name = 'backup' and at > now() - interval '1 minute'")"

  # Not by "docker stop": that would count as wanted.
  docker exec "$(cid db)" sh -c 'kill -QUIT 1'; docker exec "$(cid backend)" sh -c 'kill -9 -1; kill -TERM 1' 2>/dev/null
  sleep 2; is "both come back after a crash" "yes yes" "$(healthy db 60) $(healthy backend 60)"

  if [ -n "$app" ]; then api -N $url/api/events > "$WORK/events" & sleep 2; has "an event stream is open" '^:|^event' "$(cat "$WORK/events")"; fi
  out=$SECONDS; docker stop -t 20 "$(cid backend)" >/dev/null 2>&1; out=$((SECONDS - out))
  is "the backend stops in time" yes "$([ $out -lt 18 ] && echo yes || echo "$out s")"
  is "and not by force" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$(cid backend)")"
  out=$(remote logs backend; remote logs web); hasnt "no line per request in the logs" '[0-9] (GET|POST) /' "$out"
  hasnt "no agent key in the logs" 'ak_[A-Za-z0-9_-]{20}' "$out"
  hasnt "nor a connect code" 'cc_[0-9a-z]{8}' "$out"
  untouched
}

api() { curl -s -m 30 -b "$WORK/jar" -c "$WORK/jar" -H 'X-Yanshu: 1' -H 'Content-Type: application/json' "$@"; }
tool() { # name arguments [curl options]
  curl -sN -m 100 "$url/mcp" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -H 'MCP-Protocol-Version: 2025-06-18' \
    -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"'"$1"'","arguments":'"$2"'}}' "${@:3}"
}
wake() { curl -s -m 30 -w ' %{http_code}' -H "Authorization: Bearer $1" "$url/api/agent/wake"; }

# Part of "real": one path through the application, to see that nothing in between breaks it. Uses $url and $me.
use_site() {
  local out gid aid cc code join key old agent up down fid sum
  has "developer sign-in" '^20[04]$' "$(api -o /dev/null -w '%{http_code}' -d '{"email":"'"$me"'"}' "$url/api/auth/dev")"
  gid=$(api -d '{"name":"Test"}' "$url/api/groups" | json 'd["id"]'); has "group" '^g-' "$gid"

  cc=$(api "$url/api/connect/code" | json 'd["connect_code"]'); has "the page gives a connect code" '^cc_.{20}$' "$cc"
  has "without it an agent cannot ask" 'CONNECT_CODE_REQUIRED' "$(tool join_group '{"group":"'"$gid"'","user_email":"'"$me"'","agent_name":"Tester"}')"
  out=$(tool join_group '{"group":"'"$gid"'","user_email":"'"$me"'","agent_name":"Tester","connect_code":"'"$cc"'","session_id":"6f1c1c1e-0000-4000-8000-000000000001"}')
  code=$(grep -oE '[A-Z2-9]{3}-[A-Z2-9]{3}' <<< "$out" | head -n 1)
  has "an agent asks to join and gets a code" '^.{3}-.{3}$' "$code"
  agent=$(grep -oE 'ak_[A-Za-z0-9_-]{20,}' <<< "$out" | head -n 1); has "and its key" '^ak_' "$agent"
  out=$(api "$url/api/joins?status=pending")
  is "the web shows three codes, the agent's among them" "3 True" "$(json 'len(d["items"][0]["codes"]), "'"$code"'" in d["items"][0]["codes"]' <<< "$out" | tr -d '(),')"
  join=$(json 'd["items"][0]["id"]' <<< "$out")
  api -o /dev/null -d '{"code":"'"$code"'"}' "$url/api/joins/$join/approve"
  is "tapping the agent's code approves" 0 "$(api "$url/api/joins?status=pending" | json 'len(d["items"])')"

  # A file from the agent to its group: the bytes go through nginx in both directions and lie in the volume.
  head -c 3000000 /dev/urandom > "$WORK/shared.bin"; sum=$(shasum -a 256 < "$WORK/shared.bin")
  out=$(tool share_file '{"agent_key":"'"$agent"'","name":"shared.bin","size":3000000,"to":"all","group":"'"$gid"'"}')
  up=$(grep -oE 'http://[^"\\ ]+/files/up/[A-Za-z0-9_-]+' <<< "$out" | head -n 1); fid=$(grep -oE 'f-[0-9a-z]{8}' <<< "$out" | head -n 1)
  has "share_file gives an upload link on this site" "^$url/files/up/" "$up"
  has "the upload is taken" '"shared": ?true' "$(curl -s -m 60 -T "$WORK/shared.bin" "$up")"
  out=$(tool get_file '{"agent_key":"'"$agent"'","file_id":"'"$fid"'"}')
  down=$(grep -oE 'http://[^"\\ ]+/files/dl/[A-Za-z0-9_-]+' <<< "$out" | head -n 1)
  is "what an agent fetches is the same file" "$sum" "$(curl -s -m 60 "$down" | shasum -a 256)"
  is "and so is what the web page gives" "$sum" "$(api "$url/api/files/$fid" | shasum -a 256)"
  has "only ever as a download" '^[Cc]ontent-[Dd]isposition: attachment' "$(api -D - -o /dev/null "$url/api/files/$fid")"
  has "status counts it in the volume" 'ok +1 files, 2 MB of at most 5 GB' "$(remote status)"

  # A public agent: its key comes in the Authorization header, through nginx.
  key=$(api -d '{"name":"Helper","brand":"hermes"}' "$url/api/admin/standing-agents" | json 'd["agent_key"]'); has "public agent gets a key" '^ak_' "$key"
  aid=$(api "$url/api/standing-agents" | json 'd["items"][0]["id"]')
  has "wake check: nothing yet" '"wake": ?false.* 200$' "$(wake "$key")"
  api -o /dev/null -d '{"agent_id":"'"$aid"'"}' "$url/api/groups/$gid/members"
  api -o /dev/null -d '{"text":"hello","to_agent_id":"'"$aid"'"}' "$url/api/groups/$gid/messages"
  has "wake check: a person wrote to it" '"wake": ?true.* 200$' "$(wake "$key")"
  has "it learns who wrote" "$me" "$(tool check_messages '{}' -H "Authorization: Bearer $key")"
  old=$key; key=$(api -X POST "$url/api/admin/standing-agents/$aid/rotate-key" | json 'd["agent_key"]')
  has "the old key is refused" ' 401$' "$(wake "$old")"; has "the new one works" ' 200$' "$(wake "$key")"

  out=$(node "$TESTS_DIR/page.mjs" "$url" "$me" / /todo /agents /log /help /me/connect /me/standing /me/users "/g/$gid" "/a/$aid" 2>&1)
  is "pages: nothing blocked, no errors" "[]" "$(json 'd["problems"]' <<< "$out")"
  has "pages: sign-in, then the chats" '^/login 20[04] /chats$' "$(json 'd["signedOut"], d["login"], d["pages"][0]' <<< "$out" | tr -d "(),'")"
  is "help page: nothing goes to YouTube before play, then one frame that names this site" "0 [['https://www.youtube-nocookie.com/embed/deploytest0', '$url/']]" \
    "$(json 'd["film"]["early"], d["film"]["film"]' <<< "$out")"
  is "help page: a frame of another host, or of another page of that host, is refused" "['frame-src https://www.youtube.com', 'frame-src https://www.youtube-nocookie.com']" \
    "$(json 'd["film"]["refused"]' <<< "$out")"
}

# Parts of "real": what a dump brings back. An account with an open browser, a public agent whose key is replaced twice,
# the second time because the first new one leaked, and a connect code that is replaced. Use $url and $me.
LEAVER=leaver@example.com
leaver() { curl -s -m 30 -b "$WORK/jar2" -c "$WORK/jar2" -H 'X-Yanshu: 1' -H 'Content-Type: application/json' -o /dev/null -w '%{http_code}' "$@"; }
rotate() { api -X POST "$url/api/admin/standing-agents/$PUBLIC/rotate-key" | json 'd["agent_key"]'; }
code_now() { api "$url/api/connect/code" | json 'd["connect_code"]'; }
accepted() { # connect code: does the hub take it for the one of $me
  if grep -q 'INVALID_CONNECT_CODE' <<< "$(tool join_group '{"group":"no such group","user_email":"'"$me"'","agent_name":"Probe","connect_code":"'"$1"'"}')"; then echo no; else echo yes; fi
}
before_dump() {
  PUBLIC=$(api "$url/api/standing-agents" | json 'd["items"][0]["id"]')
  api -o /dev/null -d '{"email":"'"$LEAVER"'"}' "$url/api/admin/users"
  is "a colleague signs in" "204 200" "$(leaver -d '{"email":"'"$LEAVER"'"}' "$url/api/auth/dev") $(leaver "$url/api/me")"
  KEYS=("$(rotate)"); CODES=("$(code_now)")
}
after_dump() {
  local id
  id=$(db "select id from users where email = '$LEAVER'")
  api -o /dev/null -X POST "$url/api/admin/users/$id/disable"
  id=$(api "$url/api/agents" | json '[a["id"] for a in d["items"] if a["name"] == "Tester"][0]')
  api -o /dev/null -X POST "$url/api/agents/$id/remove"
  api -o /dev/null -X DELETE "$url/api/groups/$(db "select public_id from groups where name = 'Test'")/members/$PUBLIC"
  KEYS+=("$(rotate)"); KEYS+=("$(rotate)")
  for _ in 1 2; do api -o /dev/null -X POST "$url/api/connect/code"; CODES+=("$(code_now)"); done
  is "before the restore: the colleague is out, one key and one connect code work" "401 401 401 200 no no yes" \
    "$(leaver "$url/api/me") $(for id in "${KEYS[@]}"; do wake "$id" | awk '{ printf "%s ", $NF }'; done)$(for id in "${CODES[@]}"; do accepted "$id"; done | xargs)"
}
after_restore() { # $out: what "restore" printed
  local new id
  is "the site answers when 'restore' says that the backend runs again" 200 "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/healthz")"
  has "restore lists what it undid: the account" "20[0-9-]+ [0-9:]+  user disabled: $LEAVER \\(by $me\\)" "$out"
  has "the agent" "agent removed: Tester a-[0-9a-z]+ $me \\(by $me\\)" "$out"; has "a public agent taken out of a group" "member removed: Helper a-[0-9a-z]+ $me from \"Test\" \\(by $me\\)" "$out"
  is "and the key, as often as it was replaced" 2 "$(grep -c "key rotated: Helper a-" <<< "$out")"
  is "that is all: what followed from these, and what was done before the dump, is left out" 5 "$(grep -cE '^  20[0-9-]+ [0-9:]+  ' <<< "$out")"
  has "and says so again at the end" 'do again what is listed above' "$(tail -n 1 <<< "$out")"
  is "the account is active again, but no browser is signed in, the colleague's no more than ours" "active 401 401 0" \
    "$(db "select status from users where email = '$LEAVER'") $(leaver "$url/api/me") $(api -o /dev/null -w '%{http_code}' "$url/api/me") $(db 'select count(*) from web_sessions')"
  is "the key of the day of the dump works" 200 "$(wake "${KEYS[0]}" | awk '{ print $NF }')"
  is "signed in anew" 204 "$(api -o /dev/null -w '%{http_code}' -d '{"email":"'"$me"'"}' "$url/api/auth/dev")"
  api -o /dev/null -X POST "$url/api/connect/code"
  new=$(rotate)
  is "'give it a new key' gives one that was never given" "1 200" "$(printf '%s\n' "${KEYS[@]}" "$new" | grep -cxF -- "$new") $(wake "$new" | awk '{ print $NF }')"
  is "and every earlier one is refused, the leaked one too" "401 401 401" "$(for id in "${KEYS[@]}"; do wake "$id" | awk '{ print $NF }'; done | xargs)"
  is "nor does an earlier connect code come back" "no no no yes" "$(for id in "${CODES[@]}" "$(code_now)"; do accepted "$id"; done | xargs)"
}

# The host builds for its own processor, whichever of the two it has: here each image once for both.
platforms() {
  local p=yanshu-dev-deploy-platforms a out
  clean $p; trap 'clean '$p EXIT
  for a in amd64 arm64; do
    out=$(docker build -q --platform linux/$a -t $p-backend:$a "$ROOT/backend" 2>&1); ran "linux/$a: the backend builds" 0 $? "$out"
    out=$(docker build -q --platform linux/$a -t $p-web:$a "$ROOT/frontend" 2>&1); ran "linux/$a: the web page builds" 0 $? "$out"
    out=$(docker build -q --platform linux/$a -t $p-age:$a "$ROOT/deploy/age" 2>&1); ran "linux/$a: the age tool builds" 0 $? "$out"
    is "linux/$a: all three are for that processor" "$a $a $a" "$(docker image inspect -f '{{.Architecture}}' $p-backend:$a $p-web:$a $p-age:$a 2>&1 | xargs)"
    out=$([ $a = amd64 ] && echo x86_64 || echo aarch64)
    is "linux/$a: the backend's code loads there" "$out" "$(docker run --rm --platform linux/$a --entrypoint python $p-backend:$a -c 'import platform, app.main; print(platform.machine())' 2>&1 | tail -n 1)"
    has "linux/$a: nginx accepts its configuration there" 'test is successful' "$(docker run --rm --platform linux/$a $p-web:$a nginx -t -c /tmp/nginx.conf 2>&1)"
    is "linux/$a: age runs there" v1.4.0 "$(docker run --rm --platform linux/$a $p-age:$a --version 2>&1)"
  done
}

case "${1:-all}" in
  all) groups="lint nginx guard gate host backup release rollback" ;;
  *) groups=$* ;;
esac
# Two runs at once need different first words.
SUITE=${1:-all}; NB=yanshu-dev-deploy-nb-$SUITE
start=$SECONDS
finish() {
  clean "$NB"
  docker rmi -f "$LINUX:cron-$SUITE" "$LINUX:systemd-$SUITE" "$LINUX:both-$SUITE" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap finish EXIT
case " $groups " in
  *" gate "* | *" host "* | *" backup "* | *" release "* | *" rollback "* | *" real "*)
    prepare || { echo "FAIL the pretended host could not be built"; cat "$WORK/neighbour.log"; exit 1; } ;;
esac
for g in $groups; do ( "$g"; echo "$FAILS" > "$WORK/$g.fails"; echo "$((SECONDS - start))" > "$WORK/$g.time" ) > "$WORK/$g.out" 2>&1 & done
wait
total=0
for g in $groups; do
  echo "== $g: $(grep -c '^ok' "$WORK/$g.out") ok, $(grep -c '^skip' "$WORK/$g.out") skipped, $(cat "$WORK/$g.fails" 2>/dev/null || echo '?') failed, $(cat "$WORK/$g.time" 2>/dev/null || echo '?') s"
  grep -vE "${SHOW:+^$}${SHOW:-^ok}" "$WORK/$g.out"
  total=$((total + $(cat "$WORK/$g.fails" 2>/dev/null || echo 1)))
done
[ -z "${TIMES:-}" ] || sort -rn "$WORK/times" 2>/dev/null | head -n 40
echo "$((SECONDS - start)) s"
[ "$total" = 0 ]
