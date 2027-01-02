#!/bin/bash
# Tests of the packaging files, on this machine only: nothing here reaches a real host, Cloudflare, or this user's own
# SSH, cron and Docker settings.
#   run.sh               every group but those with a line "run.sh <group>" below, JOBS (4) at a time: about ten minutes
#   run.sh backups       of these the ones about the regular backups:
#     parts              their scripts by themselves, on Ubuntu, BusyBox and beside a database
#     target faults      when one is due and what is kept; killed at each step, spoiled copies, no room, a trial that fails
#     later              a copy that waits, some that are missing, a lost mark, a clock that leapt, a journal that cannot be written
#     back               locks, every way of a restore, a restore by hand
#     sealed             encrypted to a key that never is on the host; pull
#     machines           another machine over SSH, and what the limited key must not do there
#     elsewhere          the host is lost: a new one, in the order of OPERATIONS.md
#     mount silent       a folder of another machine, mounted by root with sshfs; that machine hangs or is reset
#     moving moving_systemd    from the nightly dump of an earlier version (BEFORE) to these backups, and back
#   run.sh moving_real   the same with the real images of both versions
#   run.sh private       from the last version without private groups (OPEN) to this one, with the real backends: the list, a first
#                        start that fails, restore, rollback; three minutes, the first time some more
#   run.sh keeps         the way back that loses no message, with the real backends (from KEPT_FROM): a step that fails, one that is cut off; some minutes
#   run.sh together      all parts: a hub of that version with people in it, the update, the page in Chromium, cron, the mount, ten days, a new hub
#   run.sh real          the real images: build, an agent's join, a public agent, a file, pages and CSP in Chromium, restore, crash
#   run.sh heic          the web image without and with the decoder for HEIC pictures (some minutes, the first time)
#   run.sh platforms     our three images, built and started once for linux/amd64 and once for linux/arm64
#   run.sh images        the images and the Compose file that a release publishes: what is in them, what is refused, an older database
#   run.sh <group>...    any of them
#   SHOW=1 run.sh ...    also the checks that passed
#   TIMES=1 run.sh ...   also how long each remote.sh command took
#   UBUNTU=24.04 run.sh ...   on the release that your host runs, not on the newest: "private" and "gate" before an update there
# host.sh never runs with this machine's own tools: tests/host/ is a Linux container that plays the host (GNU tools,
# bash, sshd, cron or systemd, the Docker CLI on this machine's Docker socket), and remote.sh reaches it from here with
# the real ssh and rsync. A second container is the other machine. "backup" plays a host with systemd and without cron (a user timer), "gate" one with both, as
# most servers are, the others one with cron alone.
# Beside every pretended host stands another project's container, volume, network and images: no command may touch them.
# Needs Docker, git, Git LFS, jq, ssh, rsync, for "guard" gitleaks; "real" and "together" also need frontend/node_modules with Playwright's Chromium. Uses the
# projects $NAMES-* (anser-dev-deploy-*), removed at the end. "code" is tested from repositories of its own in a temporary
# folder: this repository is only read.
# What the host shall run stands in single quotes, and no name of ours has a space.
# shellcheck disable=SC2015,SC2016,SC2086
set -uo pipefail
cd "$(dirname "$0")" || exit 1
TESTS_DIR=$PWD; ROOT=$(cd ../.. && pwd)
NAMES=${NAMES:-anser-dev-deploy}
WORK=$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd -P)/anser-deploy.XXXXXX") || exit 1
# No git command of a test looks for a repository above its own folder.
export GIT_CEILING_DIRECTORIES=$WORK
# Nor for this machine's own private/ folder and host: a test that wants one makes it.
export ANSER_PRIVATE_DIR='' ANSER_DEPLOY_HOST=pretended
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
  export ANSER_PRIVATE_DIR=$1/private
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

backup_lint() { # what the scripts of the backup must never do, by their text
  local out f
  names_of() { sed -n 's/^\([a-z_][a-z_0-9]*\)() .*/\1/p' "$@" | sort -u; }
  is "backup.sh, which reads host.sh, takes none of its names" "" "$(comm -12 <(cd "$ROOT/deploy" && names_of backup.sh backup_due.sh backup_mount.sh backup_stage.sh) <(names_of "$ROOT/deploy/host.sh") | xargs)"
  # PostgreSQL is process 1 there: whatever outlives its "docker exec" becomes its child, and its end restarts the server.
  out=$(grep -nE 'in_db (timeout|sh|bash|setsid|nohup) |in_db[^|;"]*[^&>]& *$|exec -i "\$DB" (timeout|sh|bash)' "$ROOT/deploy/backup.sh" "$ROOT/deploy/backup_stage.sh")
  is "one program for each 'docker exec' in the database's container: no shell, no timeout, nothing in the background" "" "$out"
  # A silent mount holds every program that touches it, for ever: only on_mount does, which can let go.
  out=$(grep -nE '(\[ -[a-z] |\b(cd|df|find|ls|stat|du|mkdir|cat|rm|cp|mv|touch) )[^|;&]*"?\$\{?T_(PLACE|FOLDER)' "$ROOT/deploy/backup.sh" "$ROOT/deploy/backup_mount.sh" "$ROOT/deploy/host.sh" | grep -vE 'on_mount |\[ -z "\$T_MOUNT" \]')
  is "the place of a destination is touched through on_mount only" "" "$out"
  out=$(grep -nE '^[^#]*\b(df|findmnt)\b' "$ROOT/deploy/backup.sh" "$ROOT/deploy/backup_mount.sh" | grep -vE 'df -kP ("\$BACKUPS"|/var/lib/postgresql)|findmnt -nro SOURCE -T "\$1"')
  is "df and findmnt are asked about one path, never about every mount" "" "$out"
  is "on_mount is in no \$( ) and before no pipe: both would wait for what hangs" "" "$(grep -nE '\$\(on_mount|on_mount [^;"]*[^|]\|[^|]' "$ROOT/deploy/backup.sh" "$ROOT/deploy/backup_mount.sh")"
  f=$(pins | grep '^alpine:' | head -n 1)
  is "backup_target.sh is plain sh: BusyBox reads it" "" "$(docker run -q --rm -i "$f" sh -n 2>&1 < "$ROOT/deploy/backup_target.sh")"
  f=$(pins | grep '^postgres:')
  is "and dash" "" "$(docker run -q --rm -i --entrypoint dash "$f" -n 2>&1 < "$ROOT/deploy/backup_target.sh")"
  is "the database's image has what cuts and joins the dump" yes "$(docker run -q --rm --network none --entrypoint perl "$f" -MDigest::SHA=hmac_sha256_hex -MCompress::Zlib -e 'print "yes"' 2>&1)"
  unset -f names_of
}
lint() {
  local out f d=$WORK/lint cache
  out=$(docker run -q --rm -v "$ROOT/deploy:/mnt:ro" koalaman/shellcheck:v0.12.0 -x remote.sh host.sh snapshot.sh private.sh images.sh backup.sh backup_due.sh backup_mount.sh backup_stage.sh \
    backup_target.sh backup_trial.sh tests/run.sh tests/host/start.sh tests/host/docker.sh 2>&1); is "shellcheck" "" "$out"
  out=$(docker run -q --rm -v "$ROOT/.agents/skills/deploy/scripts:/mnt:ro" koalaman/shellcheck:v0.12.0 preflight.sh settings.sh zone_rules.sh 2>&1); is "shellcheck of the deploy skill" "" "$out"
  # shellcheck disable=SC2046
  out=$(docker run -q --rm -v "$ROOT/deploy:/mnt:ro" koalaman/shellcheck:v0.12.0 -s bash -S error $(cd "$ROOT/deploy" && ls tests/backup/*.sh) 2>&1); is "shellcheck: no error in the tests of the backup's scripts" "" "$out"
  out=$(docker run -q --rm -v "$ROOT/.githooks:/mnt:ro" koalaman/shellcheck:v0.12.0 guard setup 2>&1); is "shellcheck .githooks" "" "$out"
  out=$(docker run -q --rm -i koalaman/shellcheck:v0.12.0 - < "$ROOT/backend/docker-entrypoint.sh" 2>&1); is "shellcheck entrypoint" "" "$out"
  for f in backend frontend deploy/age; do
    out=$(docker run -q --rm -i hadolint/hadolint:v2.17.0 < "$ROOT/$f/Dockerfile" 2>&1); is "hadolint $f" "" "$out"
  done
  # The stand-in for the host takes Ubuntu's packages as they come.
  out=$(docker run -q --rm -i hadolint/hadolint:v2.17.0 hadolint --ignore DL3008 --ignore SC2016 - < "$TESTS_DIR/host/Dockerfile" 2>&1); is "hadolint tests/host" "" "$out"
  # Without .dockerignore the build of the page would get the whole folder of a release, its logo too, and say nothing.
  for f in LICENSE launcher/pack.sh launcher/node_modules/x launcher/test/x brand/brand.json backend/x frontend/x private/x secrets/x .env .git/x; do mkdir -p "$d.top/$(dirname "$f")"; echo x > "$d.top/$f"; done
  cp "$ROOT/.dockerignore" "$d.top/"; out=$(printf 'FROM scratch\nCOPY --from=repository . /\n' | docker build -q --build-context "repository=$d.top" -o "$d.got" - 2>&1)
  is "of the top folder a build gets the launcher and the license, and nothing else" "LICENSE launcher/pack.sh" "$(cd "$d.got" && find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs)"
  out=$(grep -hE '^FROM |^ +image: ' "$ROOT/backend/Dockerfile" "$ROOT/frontend/Dockerfile" "$ROOT/deploy/age/Dockerfile" "$ROOT/docker-compose.yml" |
    grep -vE '@sha256:[0-9a-f]{64}( AS [a-z]+)?$|^FROM (scratch|node|heic-\$\{HEIC_DECODER:-0\}) AS |image: \$\{COMPOSE_PROJECT_NAME\}-')
  is "every image from elsewhere is named by digest" "" "$out"
  # The host builds for its own processor: a pin must name the list of all platforms, not the image of one. What a
  # registry holds under a digest never changes, so each answer is asked for once and kept.
  cache=$(cd "${TMPDIR:-/tmp}" && pwd -P)/anser-deploy-pins; mkdir -p "$cache"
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
  is "and there are eight of them" 8 "$(pins | wc -l | tr -d ' ')"
  # The first start after an update or a restore may have much to do. Docker calls it unhealthy no sooner than host.sh stops waiting.
  is "a backend that is still starting has as long as host.sh waits for it, and a quick one is seen at once" "180 --start-interval=1s" \
    "$( (grep -oE -- '--start-period=[0-9]+' "$ROOT/backend/Dockerfile"; grep -oE -- '--wait-timeout [0-9]+|wait_healthy "\$service" [0-9]+' "$ROOT/deploy/host.sh") | grep -oE '[0-9]+$' | sort -u | xargs) $(grep -oE -- '--start-interval=[^ ]+' "$ROOT/backend/Dockerfile")"
  is "modes in the Dockerfiles are numbers: Docker before 28.1 refuses letters, or drops every x" "" "$(git -C "$ROOT" grep -nE -- '--chmod=[^0-7]' -- '*Dockerfile')"
  has "the default timeout of ordinary routes is 60 s" 'ANSER_API_TIMEOUT=60s' "$(cat "$ROOT/frontend/Dockerfile")"
  is "nginx gives up connecting to a backend that is gone after 5 s" 1 "$(grep -c '^ *proxy_connect_timeout 5s;' "$ROOT/frontend/nginx.conf")"

  # host.sh is for the Linux host only; there is no second way through it for another system.
  out=$(/bin/bash "$ROOT/deploy/host.sh" check 2>&1); f=$?
  if [ "$(uname -s)" != Linux ] || [ "${BASH_VERSINFO[0]}" -lt 4 ]; then
    is "host.sh refuses to run on this machine" 1 $f; has "and names remote.sh" 'host.sh is the side of the Linux host.*remote.sh' "$out"
  fi
  backup_lint
  # A shared host: nothing is removed or cleaned that is not named as ours.
  # shellcheck disable=SC2016
  out=$(grep -nE 'prune|docker (system|builder|container) |compose[^|;&]* down\b|--rmi|--volumes|docker (rm|kill|stop|restart|update) ' "$ROOT/deploy/host.sh" "$ROOT/deploy/remote.sh" "$ROOT"/deploy/backup*.sh |
    grep -vE 'docker image prune -f --filter "\$OURS"|:[0-9]+:prune\(\) \{|:[0-9]+: +prune$|:[0-9]+:#|there 1800 prune |backup_target\.sh:[0-9]+: +prune\)')
  is "the scripts prune only images with the project's label, and remove no container, network or cache by hand" "" "$out"
  out=$(git -C "$ROOT" grep -n -i -E --untracked 'launchd([^i]|$)|launchctl|filevault|pmset|sysadminctl|docker desktop|\.plist' -- . \
    ':!doc/protocol_survey.md' ':!deploy/tests/run.sh' ':!*.lock' ':!*package-lock.json' ':!launcher/' | cut -c1-160)
  is "the host is a Linux machine: nothing but the launcher, which runs on its users' own, speaks of a mechanism of macOS" "" "$out"

  # The runbooks: what section 11 asks of them.
  has "DEPLOY.md: a look at the host first, the administrator's part, the reboot test before acceptance" \
    '## 1\. A look at the host.*## 2\. What the administrator of the host confirms.*## 6\. Reboot test, or its stand-in.*## 6b\. Where the backups go.*## 7\. Acceptance' "$(grep '^## ' "$ROOT/deploy/DEPLOY.md" | tr '\n' ' ')"
  for f in 'Bot Fight Mode: off' '"/api/agent/"' '"/files/"' 'Bypass cache' 'Rate limiting rule' 'Tunnel Health Alert' 'A restart while agents wait' \
           'ANSER_RESTART_GAP_SECONDS' 'hold the Docker socket' 'run_api_tests.py' 'A file from one agent to another' 'ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE' \
           'systemctl is-enabled docker' 'passphrase' 'power cut' 'sudo loginctl enable-linger' 'sudo systemctl restart docker' 'Which of the two was done' \
           'outbound address' 'COMPOSE_PROJECT_NAME' 'usermod -aG docker' 'ProxyJump' 'max_parallel_jobs' 'cron/output' 'approved domains' 'INSTALLED'; do
    has "DEPLOY.md: $f" "$f" "$(cat "$ROOT/deploy/DEPLOY.md")"
  done
  for f in 'The update to private groups' 'Tests before a release' 'Files that agents and people share' 'A shared host' 'Moving to another machine' 'The database does not start' \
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
  printf '%s=x\n' POSTGRES_PASSWORD ANSER_KEY_SECRET ANSER_PUBLIC_URL ANSER_ADMIN_EMAIL TUNNEL_TOKEN > "$d/full.env"
  cfg full.env --profile tunnel --profile tools config --format json > "$d/production.json" 2>/dev/null; is "compose config is valid" 0 $?
  cfg full.env -f deploy/compose.local.yml config --format json > "$d/local.json" 2>/dev/null; is "and with the local port" 0 $?
  echo COMPOSE_PROJECT_NAME=other-name >> "$d/full.env"
  cfg full.env --profile tunnel --profile tools config --format json > "$d/renamed.json" 2>/dev/null; is "and under another project name" 0 $?
  echo ANSER_DEV_LOGIN=true >> "$d/full.env"
  out=$(cfg full.env config -q 2>&1); is "compose refuses the developer sign-in together with a tunnel token" 1 $?
  has "and says which two" 'ANSER_DEV_LOGIN and TUNNEL_TOKEN are both set' "$out"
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
folders = {"backend": ["/run/anser"], "web": ["/usr/share/nginx/html/brand"]}
for name, s in c.items():
    if s.get("ports"): bad.append(f"{name}: publishes a host port in production")
    if "container_name" in s: bad.append(f"{name}: a fixed container name")
    if s.get("network_mode") == "host" or s.get("pid") or s.get("ipc") or s.get("privileged") or s.get("devices"): bad.append(f"{name}: shares the host")
    binds = [(v["source"], v["target"], v.get("read_only", False)) for v in s.get("volumes", []) if v["type"] == "bind"]
    if [t for _, t, _ in binds] != folders.get(name, []) or not all(r for _, _, r in binds): bad.append(f"{name}: host folders {binds}")
for doc, project in ((whole, "anser"), (renamed, "other-name")):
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
if c["web"]["environment"].get("ANSER_FILE_MAX_MB") != "50": bad.append("web: file limit")
# The decoder for HEIC pictures comes only where .env asks for it.
if c["web"]["build"]["args"].get("HEIC_DECODER") != "0": bad.append("web: the decoder for HEIC is not off by default")
# The backend reads the folder of secrets as a member of a group that host.sh names; without one, its own.
if c["backend"].get("group_add") != ["10001"]: bad.append(f"backend: group_add {c['backend'].get('group_add')}")
# Names in our files are settings somebody reads.
fields = re.findall(r"^    ([a-z_]+): [^=\n]+(?:= (?:Field\()?([^,\s)]+))?", (root / "backend/app/settings.py").read_text(), re.M)
known = {"ANSER_" + name.upper(): {"False": "0", "None": ""}.get(default, default) for name, default in fields}
known["ANSER_DUMP_ACCESS"] = "0"  # read by nginx.conf
example = (root / ".env.example").read_text()
ours = (root / "docker-compose.yml").read_text() + (root / "deploy/compose.local.yml").read_text() + (root / "deploy/host.sh").read_text()
names = set(re.findall(r"^#?([A-Z][A-Z0-9_]+)=", example, re.M))
used = {n for n in names if n.startswith("ANSER_")} | {k for k in c["backend"]["environment"] if k.startswith("ANSER_")}
bad += [f"unknown setting {k}" for k in used - set(known)]
bad += [f"{n} is read by nothing" for n in names if not n.startswith("ANSER_") and n not in ours]
for k, v in re.findall(r"^#([A-Z][A-Z0-9_]+)=(.*)$", example, re.M):
    default = known.get(k) if k.startswith("ANSER_") else (re.findall(r"\$\{%s:-([^}]*)\}" % k, ours) or [None])[0]
    if default != v: bad.append(f"{k}: the default is {default}, not {v}")
print("; ".join(sorted(bad)))
PY
  ); is "compose: restart policy, labels, networks, volume for files, settings; of the host only the folders of secrets and of the logo; every name inside the project" "" "$out"
  has "the folder for files belongs to the backend's user" 'install -d -o anser -g anser -m 700 /data/files' "$(cat "$ROOT/backend/Dockerfile")"
}

nginx() {
  local p=$NAMES-nginx env=$WORK/nginx.env net=10.213.81 url=http://127.0.0.1:18181 out t i pids
  mkdir -p "$WORK/nginx-secrets"
  stubbed() { ANSER_SECRETS_DIR=$WORK/nginx-secrets docker compose -p $p --project-directory "$ROOT" --env-file "$env" -f "$ROOT/docker-compose.yml" -f "$TESTS_DIR/compose.stub.yml" -f "$ROOT/deploy/compose.local.yml" "$@"; }
  printf '%s\n' POSTGRES_PASSWORD=x ANSER_KEY_SECRET=x ANSER_PUBLIC_URL=http://anser.example.com ANSER_ADMIN_EMAIL=admin@example.com \
    NET_PREFIX=$net WEB_PORT=18181 MCP_CONNECTIONS_PER_ADDRESS=2 EVENT_CONNECTIONS_PER_ADDRESS=3 ANSER_FILE_MAX_MB=2 > "$env"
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
  out=$(tun -i -H 'CF-Connecting-IP: 203.0.113.9' -H 'X-Forwarded-For: 198.51.100.1' -H 'Host: anser.example.com' http://web:8080/api/x)
  has "tunnel: client address" '"X-Forwarded-For": "203\.0\.113\.9"' "$out"
  hasnt "tunnel: no other address gets through" '198\.51\.100\.1|Connecting' "$out"
  has "tunnel: https" '"X-Forwarded-Proto": "https"' "$out"
  has "tunnel: host name" '"Host": "anser.example.com"' "$out"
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
  # Without the decoder for HEIC no file has a policy of its own; with it one has: its worker's, which may run WebAssembly.
  local page worker=$url/assets/heic.worker-abc123.js
  policy() { grep -i '^content-security-policy:' <<< "$1" | tr -d '\r' | sed 's/^[^:]*: //'; }
  page=$(policy "$(curl -s -I $url/)")
  is "HEIC_DECODER not set: its worker has the page's policy" "$page" "$(policy "$(curl -s -I "$worker")")"
  hasnt "and nothing in nginx allows WebAssembly" 'unsafe-eval' "$(stubbed exec -T web nginx -T -c /tmp/nginx.conf 2>&1)"
  echo HEIC_DECODER=1 >> "$env"
  stubbed up -d --build --no-deps web >>"$WORK/nginx.log" 2>&1; reachable
  out=$(curl -s -D - -o /dev/null "$worker")
  is "HEIC_DECODER=1: its worker may run WebAssembly, and has no network" "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'" "$(policy "$out")"
  is "each header once" "" "$(tr -d '\r' <<< "$out" | sed -n 's/^\([A-Za-z-]*\): .*/\1/p' | tr '[:upper:]' '[:lower:]' | sort | uniq -d)"
  is "every other file has the page's policy, as before" "$page|$page|$page" \
    "$(for f in / /assets/index-abc123.js /assets/libheif-abc123.wasm; do policy "$(curl -s -I "$url$f")"; done | paste -sd '|' -)"
  out=$(curl -s -D - -o /dev/null -H 'Accept-Encoding: gzip' $url/assets/libheif-abc123.wasm)
  has "WebAssembly: its type" '^Content-Type: application/wasm' "$out"; has "compressed" '^Content-Encoding: gzip' "$out"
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
  for f in /files/dl/t8 /api/files/f-abc /api/groups/g-abc/pictures/0a1b /api/files/f-abc/play; do
    out=$(curl -s -D - -o /dev/null "$url$f?mb=1")
    is "$f: each security header once" "1 1" "$(grep -ci '^content-security-policy:' <<< "$out") $(grep -ci '^x-content-type-options:' <<< "$out")"
    has "$f: the policy is the one for file bytes" "^Content-Security-Policy: default-src 'none'; sandbox" "$out"
  done
  has "a video keeps its type" '^Content-Type: video/mp4' "$out"

  # A group's picture: a small limit of its own on the way in; kept by the browser, which asks each time whether it may show it.
  head -c 327680 "$WORK/2mb" > "$WORK/320k"; head -c 327681 "$WORK/2mb" > "$WORK/320k+1"
  has "a picture of exactly the limit arrives" '"bytes": 327680' "$(curl -s -T "$WORK/320k" "$url/api/groups/g-abc/picture")"
  for f in 320k+1 2mb; do
    out=$(curl -s -i -m 20 -T "$WORK/$f" "$url/api/groups/g-abc/picture")
    has "a picture of $f is refused" '^HTTP/1.1 413' "$out"; has "as JSON, with the backend's code" '"code":"PICTURE_TOO_LARGE"' "$out"
  done
  out=$(curl -s -D - -o /dev/null $url/api/groups/g-abc/pictures/0a1b)
  is "a picture keeps the backend's own caching" 'Cache-Control: private, no-cache|ETag: "0a1b"' "$(grep -iE '^(cache-control|etag):' <<< "$out" | tr -d '\r' | paste -sd '|' -)"
  is "and nothing is sent again to a browser that has it" "304 0" "$(curl -s -o /dev/null -w '%{http_code} %{size_download}' -H 'If-None-Match: "0a1b"' $url/api/groups/g-abc/pictures/0a1b)"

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
  echo ANSER_DUMP_ACCESS=1 >> "$env"
  stubbed up -d --no-deps --wait web >>"$WORK/nginx.log" 2>&1
  curl -s -o /dev/null -H 'Authorization: Bearer ak_test' "$url/api/auth/microsoft/callback?code=one-time-code"
  curl -s -o /dev/null $url/groups/g-abc
  curl -s -o /dev/null -T "$TESTS_DIR/compose.stub.yml" $url/files/up/secret-link-one; curl -s -o /dev/null $url/files/dl/secret-link-two
  out=$(stubbed logs web 2>&1)
  has "ANSER_DUMP_ACCESS=1 logs requests" ' GET /api/auth/microsoft/callback 200 ' "$out"; has "and pages" ' GET /groups/g-abc 200 ' "$out"
  hasnt "but no query string and no key" 'one-time-code|ak_test' "$out"
  has "a file link is logged without its secret part" ' PUT /files/up/- 200 .* GET /files/dl/- 200 ' "$(tr '\n' ' ' <<< "$out")"; hasnt "which appears nowhere" 'secret-link' "$out"
}

# .githooks/guard, called by git itself: a repository with a private/ folder of a made-up company, and a remote beside it.
# shellcheck disable=SC2016,SC2329
guard() {
  local src=$WORK/guard-src hub=$WORK/guard-hub.git private=$WORK/guard-src/private out base old
  command -v gitleaks >/dev/null || { echo "skip guard: gitleaks is not installed"; return; }
  unset ANSER_PRIVATE_DIR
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
  mkdir -p "$private/brand"; echo 'ANSER_DEPLOY_HOST=somewhere' > "$private/deploy.env"; echo '{}' > "$private/brand/brand.json"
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
  git -C "$private" config anser.backup git@git.examplecorp.example:x; (cd "$private" && .git/hooks/pre-push origin git@git.examplecorp.example:x); is "but to the one place that was named" 0 $?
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
  is "it finds the folder" "$private" "$(env -u ANSER_PRIVATE_DIR "$WORK/guard-second/deploy/private.sh")"
  out=$("$src/.githooks/setup" 2>&1); ran "setup where the folder is" 0 $? "$out"; has "goes on as before" 'Internal words' "$out"

  out=$(g push origin :main 2>&1); hasnt "taking a branch away asks nothing" 'STOPPED' "$out"
}

# --- the pretended host: a Linux container; and beside it somebody else's project, on the same Docker ---

LINUX=$NAMES-linux
UBUNTU_24=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
host_image() { # target: builds it on the Ubuntu of its Dockerfile, or on the one that UBUNTU asks for
  local from other=()
  from=$(grep -oE 'ubuntu:[^ ]+' "$TESTS_DIR/host/Dockerfile")
  case ${UBUNTU:-newest} in
    newest) ;;
    24.04) other=(--build-context "$from=docker-image://$UBUNTU_24") ;;
    *) echo "UBUNTU is 24.04 or not set"; return 1 ;;
  esac
  docker build -q --target "$1" ${other[@]+"${other[@]}"} -t "$LINUX:$1-$SUITE" "$TESTS_DIR/host"
}

# Before the groups start: the key of this run, the two kinds of host, and the neighbour.
prepare() {
  local kind
  ssh-keygen -q -t ed25519 -N '' -C anser-deploy-test -f "$WORK/id" || return 1
  for kind in cron systemd both; do
    host_image $kind > "$WORK/linux-$kind.log" 2>&1 &
  done
  neighbour > "$WORK/neighbour.log" 2>&1
  wait
  docker image inspect "$LINUX:cron-$SUITE" "$LINUX:systemd-$SUITE" "$LINUX:both-$SUITE" >/dev/null 2>&1 || { cat "$WORK"/linux-*.log; return 1; }
  echo "The pretended host: Ubuntu $(docker run --rm --entrypoint sh "$LINUX:cron-$SUITE" -c '. /etc/os-release; echo "$VERSION"')"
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
  P=$NAMES-$1; KIND=$2; FILES=$3; SRC=$4; H=$P-linux; FAKE=$WORK/$1; SHIMS=$FAKE/bin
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
  echo "$((SECONDS - from)) s  ${P#"$NAMES"-}: remote.sh $*" >> "$WORK/times"
  return $result
}
# Lines for .env on the host; and a line out of it.
henv() { local line; for line in "$@"; do h "sed -i '/^${line%%=*}=/d' anser/.env; echo '$line' >> anser/.env"; done; } # over the line that is there
hdel() { h "sed -i '/^$1=/d' anser/.env"; }
# The backup job, started as the host's scheduler starts it: by cron with its bare environment and none of the SSH
# session's, or by systemd as the service of the user's timer. What it says goes into its log; prints what is new there.
# SHIM: a folder on the host with a tool of the test's in front of the real one.
tick() {
  local line said
  said=$(h 'cat anser/backups/backup.log 2>/dev/null | wc -l')
  if [ "$KIND" = systemd ]; then h 'systemctl --user start anser-backup.service'
  else
    line=$(h 'crontab -l' | sed -n 's/^[^ ]* [^ ]* [^ ]* [^ ]* [^ ]* \(.*# anser: \(nightly \)\{0,1\}backup\)$/\1/p')
    [ -n "$line" ] || { echo "no line of ours in the crontab"; return 1; }
    docker exec -u deploy -w "$HHOME" "$H" env -i HOME="$HHOME" LOGNAME=deploy SHELL=/bin/sh PATH="${SHIM:+$SHIM:}/usr/bin:/bin" /bin/sh -c "$line"
  fi
  h "tail -n +$((said + 1)) anser/backups/backup.log 2>/dev/null"
}
# The clock of backup.sh, on the host's own time zone: "2027-03-01 03:30". Nothing: the real one.
clock() {
  root "sed -i '/^now=/d' /etc/anser-test${1:+; echo now=\$(date -d '$1' +%s) >> /etc/anser-test}"
}
# The job as the scheduler would have started it at that time.
tick_at() { clock "$1"; tick; }

# Everything on the pretended host that is not ours: the user's other files with size, time and rights, the other lines
# of the crontab, and what changed in the rest of the machine since it started. Left out: what the system itself
# writes (/run, /tmp, logs, systemd's own state; ~/.cache/motd.legal-displayed, which Ubuntu makes at the first login) and
# what a test does as the administrator.
outside() {
  h 'find . -mindepth 1 \( -path ./anser -o -path ./.cache \) -prune -o -type f -printf "%p %s %T@ %m\n" -o -printf "%p %y %m\n" | sort
     crontab -l 2>/dev/null | grep -vE "# anser: (nightly )?backup$"'
  docker diff "$H" | grep -vE '^. /(run|tmp|var/tmp|var/log|var/cache|var/spool|var/lib/systemd|etc/systemd)(/|$)' | sort
}
# Every docker command the host's user gave, as tests/host/docker.sh noted it. Prints those that could have touched
# something outside the project: all but reading, Compose under the project's name, "exec" in a container of the
# project, and the few that name a thing of ours.
strangers() {
  docker exec "$H" cat /var/log/docker-commands.log | awk -v p="$P" '
    { project = $1; into = $2; $1 = $2 = ""; sub(/^ +/, "") }
    /^(version|info|ps|inspect|events|logs|wait)( |$)/ || /^(image|volume|network) (ls|inspect)( |$)/ || /^buildx version$/ { next }
    /^compose / { if (project != p) print "compose for " project ": " $0; next }
    /^exec / { if (into != p) print "into a container of " into ": " $0; next }
    $0 == "image prune -f --filter label=com.docker.compose.project=" p { next }
    /^image rm / { for (i = 3; i <= NF; i++) if ($i !~ "^" p "-(backend|web):") print "removes " $i; next }
    /^tag / { if ($2 !~ "^" p "-(backend|web):" || $3 !~ "^" p "-(backend|web):") print; next }
    $1 " " $2 " " $3 " " $4 == "volume create --label com.docker.compose.project=" p && $5 ~ "^" p "_db_damaged_" && NF == 5 { next }
    /^volume rm / { if (NF != 3 || $3 !~ "^" p "_db(_damaged_[0-9_]+)?$") print; next }
    $1 " " $2 " " $3 " " $4 == "run --rm --label com.docker.compose.project=" p && $0 ~ " --network none -v " p "_db:/from:ro -v " p "_db_damaged_[0-9_]+:/to " { next }
    # An image belongs to no project: this one is only brought here, as Compose would.
    /^pull / { if (NF != 3 || $2 != "-q" || $3 !~ /(^|\/)postgres:[^ ]+$/) print "not expected: " $0; next }
    # The seal, where no database runs yet: the same without files or network, and it reads only what comes in.
    index($0, "run --rm -i --network none --label com.docker.compose.project=" p " --label com.docker.compose.project.working_dir=") == 1 &&
      substr($0, 1, index($0, " --entrypoint perl ")) !~ / (-v|--volume|--mount|--privileged)[ =]/ { next }
    # The trial restore: a container of its own, thrown away, that sees nothing of the host and has no network.
    index($0, "run --rm --init -i --network none --memory 1g --cpus 2 --user postgres --label com.docker.compose.project=" p " --label com.docker.compose.project.working_dir=") == 1 &&
      substr($0, 1, index($0, " --entrypoint timeout ")) !~ / (-v|--volume|--mount|--privileged)[ =]/ { next }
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

# --- where backups go: a second machine, and what the backup knows of the database ---

# machine2 has the folder, and root mounts it on the host with sshfs. The user of the host is in the
# group of the files' owner; another account of the host is not. t: a command there, as root; o: as that other account.
machine2() { # also: THERE, its address, and LINE, how every address of that network begins
  T=$P-there
  local far=''; [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$H")" != host ] || far=1
  docker network create "${P}_line" >/dev/null; [ -n "$far" ] || docker network connect "${P}_line" "$H"
  docker run -d --init --name "$T" --hostname machine2 --network "${P}_line" --network-alias machine2 --cap-add NET_ADMIN --cap-add SYS_PTRACE \
    --tmpfs /small:size=60m,mode=777 --entrypoint /usr/sbin/sshd "$LINUX:cron-$SUITE" -D -e >/dev/null
  t 'groupadd -g 2001 data; useradd -m -u 2001 -g 2001 -s /bin/bash user; useradd -m -s /bin/bash keeper; install -d -o 2001 -g 2001 /home/user/data
     sed -i "s|^AuthorizedKeysFile.*|AuthorizedKeysFile .ssh/authorized_keys|" /etc/ssh/sshd_config.d/anser-test.conf; mkdir -p /run/sshd; kill -HUP $(pgrep -o -x sshd)'
  THERE=$(docker inspect -f "{{(index .NetworkSettings.Networks \"${P}_line\").IPAddress}}" "$T"); LINE=${THERE%.*}.
  # In the network of the machine itself it is reached by its address. Never "iptables" or "tc" there: they are that machine's.
  [ -z "$far" ] || root "printf '\\n%s machine2\\n' $THERE >> /etc/hosts" # the last line has no end there
}
t() { docker exec -i "$T" bash -c "$1"; }
o() { docker exec -i -u other "$H" bash -c "$1"; }
mount_it() { # [folder there [place here]]
  root "sshfs user@machine2:${1:-/home/user/data} ${2:-/srv/nas} -o allow_other,reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,kernel_cache,cache=yes"
}
mounts() { # what the host's administrator has done: their key there, the mount, the groups
  root 'groupadd -g 2001 data; usermod -aG data deploy; useradd -m -u 2002 -s /bin/bash other; mkdir -p /srv/nas /root/.ssh
    ssh-keygen -q -t ed25519 -N "" -f /root/.ssh/id_ed25519; for i in $(seq 50); do ssh-keyscan -t ed25519 machine2 2>/dev/null > /root/.ssh/known_hosts; [ -s /root/.ssh/known_hosts ] && break; sleep 0.2; done'
  root 'cat /root/.ssh/id_ed25519.pub' | t 'install -d -m 700 -o user -g data /home/user/.ssh; cat >> /home/user/.ssh/authorized_keys; chmod 600 /home/user/.ssh/authorized_keys; chown user /home/user/.ssh/authorized_keys'
  mount_it
}
# What docker run needs for that mount.
MOUNTS=(--cap-add SYS_ADMIN --cap-add NET_ADMIN --device /dev/fuse --security-opt apparmor=unconfined)
# The tables that the backup reads and writes, as migration 0009 makes them, and rows to dump. The stub backend has no database.
tables() { # [messages]
  docker exec -i "$(cid db)" psql -qX -v ON_ERROR_STOP=1 -U anser -d anser < "$TESTS_DIR/backup/tables.sql"
  sed "s/use_it(60000)/use_it(${1:-8000})/" "$TESTS_DIR/backup/seed.sql" | docker exec -i "$(cid db)" psql -qX -U anser -d anser >/dev/null
}
use() { db "select use_it(${1:-50})" >/dev/null; } # people write messages
setting() { db "insert into backup_settings (id) values (1) on conflict do nothing; update backup_settings set ${1}, changed_at = now()" >/dev/null; }
runs() { h 'cat anser/backups/runs.tsv' | cut -f "$1"; }
last_run() { h "tail -n ${2:-1} anser/backups/runs.tsv" | cut -f "$1" | xargs; } # fields of the journal
# In front of a tool: the first time its words fit, it stops there until "go_on" (before, or after it has done its work).
stop_at() { # tool, pattern of its words, before | after
  SHIM=/tmp/shim
  h "rm -rf /tmp/shim /tmp/stopped /tmp/go; mkdir /tmp/shim; cat > /tmp/shim/$1; chmod +x /tmp/shim/$1" << END
#!/bin/bash
stop() { mkdir /tmp/stopped 2>/dev/null || return 0; while [ ! -e /tmp/go ]; do sleep 0.05; done; }
words='$2'
real=\$(PATH=\${PATH#/tmp/shim:} type -P $1)
[[ "\$*" =~ \$words ]] || exec "\$real" "\$@"
$([ "$3" = after ] || echo 'stop')
"\$real" "\$@"; c=\$?
$([ "$3" != after ] || echo 'stop')
exit \$c
END
}
# In front of a tool: words that fit end in this way, always.
always() { # tool, pattern of its words, shell commands
  SHIM=/tmp/shim
  h "mkdir -p /tmp/shim; cat > /tmp/shim/$1; chmod +x /tmp/shim/$1" << END
#!/bin/bash
words='$2'
real=\$(PATH=\${PATH#/tmp/shim:} type -P $1)
[[ "\$*" =~ \$words ]] || exec "\$real" "\$@"
$3
END
}
never() { SHIM=; h 'rm -rf /tmp/shim'; }
stopped() { local i; for i in $(seq 300); do h '[ -e /tmp/stopped ]' && return; sleep 0.2; done; echo "FAIL it never came to the place of the test"; FAILS=$((FAILS + 1)); }
go_on() { h 'touch /tmp/go'; }
generations() { h 'ls anser/backups/here' | grep '^0' | xargs; }

# A host with the stub's site on it, and in its database what a backup needs.
site() { # group, third number of its network [options of docker run]
  local g=$1 net=$2 said; shift 2
  # Another project of this machine may have these addresses: 130 further on, which no group asks for.
  if grep -qF "10.213.$net." <<< "$(docker network ls -q | xargs docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null)"; then net=$((net + 130)); fi
  linux_host "$g" cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/$g-src" "$@" || return 1
  stub_source "$SRC" && remote setup http://anser.example.com admin@example.com > /dev/null || return 1
  henv "NET_PREFIX=10.213.$net" "COMPOSE_PROJECT_NAME=$P"
  said=$(remote code && remote up) || { ran "$g: a site to back up" 0 1 "$said"; return 1; }
  tables
}

stub_files() { # folder: what "code" takes, with the stub in place of the application
  mkdir -p "$1/backend" "$1/frontend/public"
  cp -R "$ROOT/deploy" "$ROOT/docker-compose.yml" "$ROOT/.env.example" "$ROOT/.gitignore" "$ROOT/.gitattributes" "$ROOT/LICENSE" "$ROOT/.dockerignore" "$1/"; mkdir -p "$1/launcher"; cp "$ROOT/launcher/pack.sh" "$1/launcher/"
  cp "$ROOT/backend/Dockerfile" "$ROOT/backend/docker-entrypoint.sh" "$1/backend/"
  cp "$ROOT/frontend/Dockerfile" "$ROOT/frontend/nginx.conf" "$ROOT/frontend/.dockerignore" "$1/frontend/"; cp -R "$ROOT/frontend/public/brand" "$1/frontend/public/"
  mkdir -p "$1/frontend/vendor/libheif"; cp "$ROOT/frontend/vendor/libheif/nginx.map" "$1/frontend/vendor/libheif/"
}
# The same from an earlier commit: a version before backup.sh. A copy of the repository that
# does not have it skips what needs it.
BEFORE=${BEFORE:-6d9373d}
# Such a release plays one that always had today's name.
renamed() { LC_ALL=C find "$1" -type f -not -path '*/.git/*' -print0 | LC_ALL=C xargs -0 grep -lIi --null yanshu | xargs -0 perl -pi -e 's/Yanshu/Anser/g; s/yanshu/anser/g; s/YANSHU/ANSER/g'; find "$1" -depth -name '*yanshu*' -not -path '*/.git/*' | while read -r f; do mv "$f" "${f%/*}/$(basename "$f" | sed s/yanshu/anser/g)"; done; }
# Of a whole commit what a host builds from; not every version has all of it.
whole_before() { local f all=(); while IFS= read -r f; do all+=("$f"); done < <(git -C "$ROOT" ls-tree --name-only "$1" | grep -xE 'backend|frontend|launcher|deploy|docker-compose\.yml|LICENSE|\.(env\.example|gitignore|gitattributes|dockerignore)'); git -C "$ROOT" archive "$1" "${all[@]}"; }
before_files() { # folder
  local files=(deploy docker-compose.yml .env.example .gitignore .gitattributes backend/Dockerfile backend/docker-entrypoint.sh frontend/Dockerfile frontend/nginx.conf frontend/.dockerignore)
  mkdir -p "$1" && git -C "$ROOT" cat-file -e "$BEFORE^{commit}" 2>/dev/null && git -C "$ROOT" archive "$BEFORE" "${files[@]}" | tar -xf - -C "$1" && renamed "$1"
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
db() { docker exec -i "$(cid db)" psql -qtAX -U anser -d anser -c "$1" < /dev/null; }
inside() { docker exec "$(cid web)" curl -s -m 10 "$@"; }
db_is() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$(cid db)"; } # another one after it was made anew or started again
status_of() { docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$(cid "$1")" 2>/dev/null; }
releases() { # in the order "code" brought them
  # shellcheck disable=SC2016
  h 'for f in anser/releases/*/ARRIVED; do [ -f "$f" ] && echo "$(cat "$f") $(basename "$(dirname "$f")")"; done | sort -n | cut -d " " -f 2'
}
newest() { releases | tail -n 1; }
label() { docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$1" 2>/dev/null; }

# A folder of another machine that root mounted here with sshfs holds the backups. What is there is
# counted and spoiled over there: what the mount says is no evidence.
R=/home/user/data/backup
truth() { # every generation over there, read from its disk, and what lies beside them
  t "cd $R; for g in 0*; do find \$g -type f -exec sh -c 'for f; do dd if=\"\$f\" iflag=nocache count=0 2>/dev/null; done' sh {} +
    [ \"\$(cd \$g; sha256sum -c SHA256SUMS 2>/dev/null | grep -c ': OK')\" = \"\$(wc -l < \$g/SHA256SUMS)\" ] || echo \"\$g is not whole\"; done; ls -A | grep -vE '^(0|\.anser-backup$)'"
}
over_there() { t "ls $R | grep ^0" | xargs; }
night() { use; tick_at "$1 03:30"; } # day
# shellcheck disable=SC2120
speed() { # [rate]: of the line to the other machine
  local c
  for c in "$H" "$T"; do docker exec "$c" bash -c "tc qdisc del dev \$(ip -o -4 addr show | grep -F '$LINE' | awk '{ print \$2 }') root 2>/dev/null; tc qdisc add dev \$(ip -o -4 addr show | grep -F '$LINE' | awk '{ print \$2 }') root netem delay 100us ${1:+rate $1}"; done
}
cut_line() { root "iptables -A INPUT -s $THERE -j DROP; iptables -A OUTPUT -d $THERE -j DROP"; }
join_line() { root 'iptables -F'; }
answers() { local i; for i in $(seq 90); do root 'timeout -k 1 3 stat /srv/nas > /dev/null 2>&1' && return; sleep 1; done; }
left() { h "pgrep -u deploy -x rsync; pgrep -u deploy -f '[n]obody|[a]nser-backup . /opt|backup[.]sh tick'" | wc -l | tr -d ' '; } # processes of a run
spoil() { t "f=\$(ls -d $1); m=\$(stat -c %y \$f); printf '\\000\\377\\000\\377' | dd of=\$f bs=1 seek=300 conv=notrunc status=none; touch -d \"\$m\" \$f"; } # same size, same time
pieces() { t "find $R/.incoming/db -name '*.gz' -size +2k"; } # large enough that a spoiled one keeps its size
mount_setup() {
  local out
  machine2
  root 'mkdir -p /srv/nas; echo "user@machine2:/home/user/data /srv/nas fuse.sshfs noauto 0 0" >> /etc/fstab'
  out=$(remote backup target nas /srv/nas/backup --yes); ran "a folder on a mount that is not there: refused" 1 $? "$out"
  has "it names the mount" '/srv/nas is not mounted now\. Nothing was made' "$out"
  is "and made nothing on the disk below" "" "$(root 'ls -A /srv/nas')"
  mounts
  outside > "$FAKE/outside.before"
  clock '2027-03-01 03:29'; tick > /dev/null
  out=$(remote backup target nas /srv/nas/backup --yes); ran "the same with the mount: set up, and the first one is there" 0 $? "$out"
  has "it is seen as a network mount" '/srv/nas is a network mount \(fuse\.sshfs\) of user@machine2:/home/user/data' "$out"
  has "hard links work" 'ok +hard links' "$out"
  has "another machine" 'ok +another machine than this one' "$out"
  has "a check reads there" 'ok +a check reads again from there' "$out"
  has "who can read it is said" 'every account of this host can read, change and delete what lies there' "$out"
  is "the mount as it was found is noted" "/srv/nas fuse.sshfs user@machine2:/home/user/data" "$(h "grep ^nas anser/backups/targets | cut -f 11-" | xargs)"
  is "folder and mark lie over there" ".anser-backup" "$(t "ls -A $R | grep -v ^0")"
  has "one backup" '^000001_[0-9-]*_manual$' "$(over_there)"
  is "the site's settings name it" nas "$(db 'select target from backup_settings')"
  has "another account of this host can read a message in it: what the pages say of private chats rests on that" '[0-9a-f]{32}' "$(o "cat /srv/nas/backup/0*/db/*.gz | zcat | grep -aoE '[0-9a-f]{32}' | head -n 1")"
}
mount_links() {
  local out d
  for d in 02 03 04; do night 2027-03-$d > "$FAKE/said"; done
  has "a night: good" 'good: 000004_20270304-0330.. at nas' "$(cat "$FAKE/said")"
  is "every file that did not change has a second name over there, and takes no room" yes \
    "$(t "cd $R; g=\$(ls -d 0* | tail -1) b=\$(ls -d 0* | tail -2 | head -1); n=\$(sort \$b/SHA256SUMS \$g/SHA256SUMS | uniq -d | wc -l); [ \$n -gt 2 ] && [ \$(find \$g -type f -links +1 | wc -l) = \$n ] && echo yes")"
  is "the journal's count of new bytes is right" "$(t "cd $R; find \$(ls -d 0* | tail -1) -type f -links 1 ! -name SHA256SUMS ! -name SEAL -printf '%s\n' | awk '{ b += \$1 } END { print b }'")" "$(last_run 9)"
  has "status says that they are linked" 'nas: /srv/nas/backup, mounted now from user@machine2:/home/user/data; at the last run: hard links' "$(remote status)"
  is "all of them whole over there" "" "$(truth)"
}
mount_checks() {
  local out f
  # Between the copy and the check.
  use; stop_at rsync ' -ii --link-dest' after; clock '2027-03-05 03:30'; tick > "$FAKE/said" & stopped
  for f in $(pieces); do spoil "$f"; done; go_on; wait $!; SHIM=
  is "files that went bad over there after the copy: seen" "failed not_whole" "$(last_run 3) $(last_run 11)"
  hasnt "and it got no name" '20270305' "$(over_there)"
  out=$(tick_at '2027-03-05 04:01'); has "the next look makes a new one, and that is good" 'good: 0000[0-9]*_20270305-0401' "$out"
  # A file that all of them share.
  f=$(t "cd $R; find \$(ls -d 0* | tail -1)/db -name '*.gz' -links +3 -size +2k | sort | head -n 1 | xargs basename")
  spoil "$R/000002_*/db/$f"
  has "a file that several share goes bad over there" 'is not whole' "$(truth)"
  out=$(night 2027-03-06); has "the next run is good, without anybody emptying a memory" 'good: 0000[0-9]*_20270306-0330.*damaged in 00000._[0-9-]*, repaired' "$out"
  is "and every older one is whole again" "" "$(truth)"
  is "the journal counts them" yes "$([ "$(newest_field 10)" -ge 3 ] && echo yes)"
  # The line is away while the check forgets what this machine remembers.
  use; stop_at dd 'if=.*/.incoming/db/' before; clock '2027-03-07 03:30'; tick > "$FAKE/said" & stopped
  for f in $(pieces); do spoil "$f"; done; cut_line; go_on; sleep 55; join_line; wait $!; SHIM=
  is "the line away for 55 s in the check: no good run" failed "$(last_run 3)"
  hasnt "and no name was given" '20270307' "$(over_there)"
  answers
  out=$(tick_at '2027-03-07 04:01'); has "afterwards the same copy is stored" 'good: 0000[0-9]*_20270307-0330' "$out"; is "whole" "" "$(truth)"
}
mount_away() {
  local out from
  # Not there: nothing is asked of the mount, and nothing lands on the disk below.
  root 'umount /srv/nas'
  use; from=$(dumps); out=$(tick_at '2027-03-08 03:30')
  has "not mounted: the run says so" 'failed: target_away: /srv/nas is not mounted; a copy of 2027-03-08 03:30 lies on this host' "$out"
  has "status says it, and what follows" 'FAIL +nas: /srv/nas is not mounted\. The backup of 2027-03-08 03:30 lies on this host only; it is copied as soon as the folder is back' "$(remote status)"
  has "the site knows that one waits" '"waiting": "2027-03-08T03:30:0' "$(db "select detail from ops_status where name = 'backup_host'")"
  is "nothing on the disk below" "" "$(root 'ls -A /srv/nas')"
  root "mkdir -p /srv/nas/backup; cp $HHOME/anser/backups/hub-id /srv/nas/backup/.anser-backup; chown -R deploy /srv/nas/backup"
  use; tick_at '2027-03-08 03:41' > /dev/null
  is "a copy of our mark on the disk below does not fool it" "failed target_away .anser-backup" "$(last_run 3) $(last_run 11) $(root 'ls -A /srv/nas/backup')"
  root 'rm -r /srv/nas/backup'; t 'install -d -o user -g data /home/user/strange'
  mount_it /home/user/strange
  out=$(tick_at '2027-03-08 03:52'); has "another folder is mounted there" 'is mounted from user@machine2:/home/user/strange, not from user@machine2:/home/user/data' "$out"
  is "and gets nothing" "" "$(t 'ls -A /home/user/strange')"
  root 'umount /srv/nas'
  # Asked for on the page meanwhile: the copy of the planned time stays.
  use; setting "asked_at = to_timestamp($(root "date -d '2027-03-08 05:00' +%s"))"; tick_at '2027-03-08 05:00:20' > /dev/null
  for d in '06:00' '09:00' '14:50'; do tick_at "2027-03-08 $d" > /dev/null; done
  is "away for half a day, and asked for on the page: one line in the journal" 1 "$(h "awk -F '\t' -v at=$(root "date -d '2027-03-08 03:00' +%s") '\$6 >= at' anser/backups/runs.tsv | wc -l")"
  is "and one dump for all of it" $((from + 1)) "$(dumps)"; is "the request is answered" "" "$(db 'select asked_at from backup_settings')"
  out=$(remote backup); ran "by hand: that one first" 1 $? "$out"; has "" 'The backup of 2027-03-08 03:30 is not stored yet: that one first' "$out"; has "and no other takes its place" 'so no new one was made' "$out"
  has "restore offers that copy with its time" 'On this host, not stored there yet: the copy of 2027-03-08 03:30' "$(remote backup list)"
  mount_it
  out=$(tick_at '2027-03-08 15:01'); has "back again: the copy of the planned time is stored" 'good: 0000[0-9]*_20270308-0330' "$out"
  is "whole" "" "$(truth)"
  # Away over two planned times: the later one takes its place.
  root 'umount /srv/nas'; night 2027-03-09 > /dev/null; night 2027-03-10 > /dev/null; mount_it
  out=$(tick_at '2027-03-10 03:41'); has "away over two planned times: the later one is stored" 'good: 0000[0-9]*_20270310-0330' "$out"
  hasnt "and only that" '20270309' "$(over_there)"
}
dumps() { docker exec "$H" grep -c '^[^ ]* [^ ]* exec .* pg_dump .* -Fd ' /var/log/docker-commands.log; } # how many a run has made
# The other machine freezes: nothing answers, and nothing ends by itself. What a run started there may stay for hours; the
# run itself ends, and nobody else waits.
SILENT=${SILENT:-20} # seconds without an answer that the run takes for silence. The real value: SILENT=120 run.sh silent
frozen() { docker pause "$T" > /dev/null; }
thawed() { docker unpause "$T" > /dev/null; }
mount_hangs() {
  local out from word n=11
  root "echo silent=$SILENT >> /etc/anser-test"
  # shellcheck disable=SC2043
  for word in hello 'rsync' commit prune; do
    n=$((n + 1)); use; clock "2027-03-$n 03:30"
    case "$word" in
      hello) frozen; from=$SECONDS; tick > "$FAKE/said" ;;
      rsync) stop_at rsync ' -ii --link-dest' before ;;
      commit) stop_at mv '.incoming ./0' before ;;
      prune) stop_at mv '.deleting-0' before; t "cd $R; for i in 1 2 3 4 5 6; do cp -al \$(ls -d 0* | tail -1) 00000\$i\_2020010\$i-033000 2>/dev/null; touch -d 2020-01-0\$i 00000\$i\_2020010\$i-033000; done" ;;
    esac
    if [ "$word" != hello ]; then
      tick > "$FAKE/said" & stopped; frozen; from=$SECONDS; go_on; wait $!; SHIM=
    fi
    is "frozen at $word: the run ends" yes "$([ $((SECONDS - from)) -le $((SILENT + 40)) ] && echo yes || echo "$((SECONDS - from)) s")"
    if [ "$word" = prune ]; then is "it was good" 'done' "$(newest_field 3)"; else is "the reason is told" "failed target_away" "$(newest_field 3) $(newest_field 11)"; fi
    from=$SECONDS
    clock "2027-03-$n 03:45"; tick > /dev/null; clock "2027-03-$n 04:20"; tick > /dev/null
    is "two looks after it do not wait" yes "$([ $((SECONDS - from)) -le 12 ] && echo yes || echo "$((SECONDS - from)) s")"
    is "one run's processes are left at most" yes "$([ "$(left)" -le 4 ] && echo yes || left)"
    if [ "$word" = commit ]; then
      out=$(remote status); has "status answers, and names the mount" "FAIL +nas: /srv/nas has not answered since 2" "$out"
      out=$(remote restore newest --from here --yes); ran "a restore from this host works meanwhile" 0 $? "$out"
      out=$(remote up); has "and 'up'" 'web: running \(healthy\)' "$out"; hasnt "without a word of a lock" 'ERROR' "$out"
    fi
    thawed; answers; sleep 3
    is "the machine is back: nothing is left" 0 "$(left)"
    out=$(tick_at "2027-03-$n 05:00"); is "the next look stores it" 'done' "$(newest_field 3)"
    is "all whole" "" "$(truth)"
  done
  root "sed -i '/^silent=/d' /etc/anser-test"
}
# Frozen, then reset without a goodbye: sshfs with these options never finds back by itself.
mount_reset() {
  local out old from=$SECONDS
  root "echo silent=$SILENT >> /etc/anser-test"
  # The first look waits that long, and only then comes the dump: its minute is a later one when SILENT is the real value.
  use; frozen; tick_at '2027-04-01 03:30' > /dev/null
  root "iptables -A INPUT -s $THERE -j DROP"; docker kill "$T" > /dev/null; sleep 1; root 'iptables -F'; docker start "$T" > /dev/null; sleep 1
  clock '2027-04-01 03:45'; from=$SECONDS; tick > /dev/null; is "reset: the next look does not wait" yes "$([ $((SECONDS - from)) -le 6 ] && echo yes)"
  out=$(remote status); has "status says that the mount has to be made again" 'has not answered since .*If that machine is back and this stays, the mount has to be made again: unmount and mount it again\. The backup of 2027-04-01 03:3[0-3] lies on this host only' "$out"
  old=$(root 'pgrep -x sshfs'); root 'umount -l /srv/nas'; mount_it
  out=$(tick_at '2027-04-01 04:00'); has "mounted anew: the next look stores it, whatever still hangs on the old mount" 'good: 0000[0-9]*_20270401-033[0-3]' "$out"
  is "whole" "" "$(truth)"
  root "kill -9 $old 2>/dev/null"; sleep 3; is "the old mount's process ended: nothing is left" 0 "$(left)"
  # Taken away in the middle of the copy.
  use; stop_at rsync ' -ii --link-dest' before; clock '2027-04-02 03:30'; tick > "$FAKE/said" & stopped
  frozen; root 'umount -l /srv/nas'; from=$SECONDS; go_on; wait $!; SHIM=
  is "taken away in the copy: given up at once" "yes failed target_away" "$([ $((SECONDS - from)) -le 20 ] && echo yes) $(newest_field 3) $(newest_field 11)"
  is "nothing on the disk below" "" "$(root 'ls -A /srv/nas')"
  thawed; root 'pkill -9 -x sshfs'; mount_it
  # The line is cut in the copy; and once it only brings no answers back.
  use; stop_at rsync ' -ii --link-dest' before; clock '2027-04-03 03:30'; tick > "$FAKE/said" & stopped
  cut_line; go_on; wait $!; SHIM=
  is "the line cut in the copy: ends" "failed target_away" "$(newest_field 3) $(newest_field 11)"
  join_line; answers; is "the older ones are whole" "" "$(truth | grep whole)"
  use; stop_at mv '.incoming ./0' before; clock '2027-04-04 03:30'; tick > "$FAKE/said" & stopped
  speed; docker exec "$T" bash -c "tc qdisc change dev \$(ip -o -4 addr show | grep -F '$LINE' | awk '{ print \$2 }') root netem delay 3s"; go_on
  t "for i in \$(seq 400); do ls $R | grep -q 20270404 && exit; sleep 0.05; done"; root "iptables -A INPUT -s $THERE -j DROP"; speed; wait $!; SHIM=
  has "the new name was given, and its answer got lost: it is there" '20270404-0330' "$(over_there)"
  is "the journal says that it failed" "failed" "$(newest_field 3)"
  join_line; answers
  out=$(tick_at '2027-04-04 04:01'); has "the next one takes the next number" 'good: ' "$out"; is "all whole" "" "$(truth)"
  root "sed -i '/^silent=/d' /etc/anser-test"
}
mount_others() {
  local out g f
  # Another account of this host can write there as well.
  h 'mkdir -p precious && echo keep > precious/me'
  o "rm -rf /srv/nas/backup/.incoming; ln -s $HHOME/precious /srv/nas/backup/.incoming"
  out=$(night 2027-05-01); has "a link in the place of .incoming: the run is good" 'good: ' "$out"; is "and the folder it led to is as it was" me "$(h 'ls -A precious')"
  use; stop_at rsync ' -ii --link-dest' before; clock '2027-05-02 03:30'; tick > "$FAKE/said" & stopped
  o "rm -rf /srv/nas/backup/.incoming; ln -s $HHOME/precious /srv/nas/backup/.incoming"; go_on; wait $!; SHIM=
  is "a link put there after the look: nothing goes that way" "failed me" "$(newest_field 3) $(h 'ls -A precious')"
  h 'rm -r precious'; tick_at '2027-05-02 04:01' > /dev/null
  g=$(over_there | xargs -n 1 | tail -n 1)
  # Changed, with sums that fit.
  o "cd /srv/nas/backup/$g && f=\$(ls db/*.gz | head -n 1) && cp \$f /tmp/x && printf x >> /tmp/x && rm \$f && cp /tmp/x \$f && find . -type f ! -name SHA256SUMS ! -name SEAL | sed 's|^\./||' | sort | xargs sha256sum > /tmp/s && rm SHA256SUMS && cp /tmp/s SHA256SUMS"
  out=$(remote restore "$g" --yes); ran "one that somebody changed, with new sums: refused" 1 $? "$out"; has "and why" "$g was changed since this hub stored it" "$out"
  is "the site runs on" "running healthy" "$(status_of backend)"
  h 'mv anser/backups/runs.tsv anser/backups/runs.kept'
  has "a host that did not make it says that it cannot be told whose it is" 'NOTE: it cannot be told whether your hub made it' "$(remote -n restore x > /dev/null; h "/bin/bash anser/current/deploy/backup.sh fetch $g")"
  h 'mv anser/backups/runs.kept anser/backups/runs.tsv'
  o "cd /srv/nas/backup/$g && cp db/LIST /tmp/l && echo 'toc.dat ../../../etc/passwd' >> /tmp/l && rm db/LIST && cp /tmp/l db/LIST && find . -type f ! -name SHA256SUMS ! -name SEAL | sed 's|^\./||' | sort | xargs sha256sum > /tmp/s && rm SHA256SUMS && cp /tmp/s SHA256SUMS"
  h 'mv anser/backups/runs.tsv anser/backups/runs.kept'; out=$(remote restore "$g" --yes); ran "a list that names a path outside: refused, also where nobody knows it" 1 $? "$out"
  h 'mv anser/backups/runs.kept anser/backups/runs.tsv'; has "and why" 'its lists name what is no part of a backup' "$out"
  o "rm -rf /srv/nas/backup/$g"
  out=$(night 2027-05-03); has "one that is gone: said, and its number is not used again" "$g is not there any more" "$out"
  has "status names it" 'missing at nas, and nobody dropped them: 1 backup,' "$(remote status)"
}
mount_full() {
  local out
  root 'mkdir -p /mnt/small'; mount_it /small /mnt/small; root 'chmod 755 /mnt'
  t 'head -c 50000000 /dev/zero > /small/other; chmod 777 /small'
  out=$(remote backup target small /mnt/small/backup --yes); has "no room there: said before anything is copied" 'failed: no_room: .* are needed and 100 MB to spare, .* are free' "$out"
  is "and nothing was copied" "" "$(t 'ls -A /small/backup/.incoming')"
  setting "target = 'nas'"; tick_at '2027-05-04 03:30' > /dev/null
  out=$(remote backup target small --remove); ran "a destination can be forgotten" 0 $? "$out"; root 'umount /mnt/small; rmdir /mnt/small'
}
mount() {
  site mount 90 "${MOUNTS[@]}" || return
  mount_setup; mount_links; mount_checks; mount_away; mount_others; mount_full
  untouched
  clean "$P"
}
silent() {
  site silent 104 "${MOUNTS[@]}" || return
  mount_setup; mount_hangs; mount_reset
  untouched
  clean "$P"
}
target() {
  site target 94 || return
  target_first; target_due; target_stays; target_names; target_links
  untouched
  clean "$P"
}
faults() {
  site faults 95 || return
  target_killed; target_stage; target_spoiled; target_trial; target_room
  untouched
  clean "$P"
}
later() {
  site later 105 || return
  tick_at '2027-03-01 03:30' > /dev/null
  target_held; target_raised; target_missing; target_mark; target_clock; target_journal
  untouched
  clean "$P"
}
back() {
  site back 96 || return
  tick_at "$(day_of 99) 03:30" > /dev/null
  target_locks; target_restore; target_by_hand
  untouched
  clean "$P"
}
# Encrypted: what lies at the destination opens with a key that never was on the host. "pull" brings it to this machine.
sealed() {
  local out key g had folder
  site sealed 97 || return
  # The age of this machine is the image's.
  docker build -q -t "$LINUX:age-$SUITE" "$ROOT/deploy/age" > /dev/null; mkdir -p "$WORK/sealed.tmp"; local TMPDIR=$WORK/sealed.tmp; export TMPDIR
  printf '#!/bin/sh\nexec docker run --rm -i -u "$(id -u)" -v "%s:%s" --entrypoint age %s "$@"\n' "$WORK" "$WORK" "$LINUX:age-$SUITE" > "$SHIMS/age"; chmod +x "$SHIMS/age"
  new_key() { docker run --rm --entrypoint age-keygen "$LINUX:age-$SUITE" > "$1" 2>/dev/null; sed -n 's/^# public key: //p' "$1"; }
  key=$(new_key "$WORK/sealed.key")
  h 'mkdir -p /tmp/disk; echo "a certificate" > anser/secrets/ms.pem; mkdir anser/secrets/more; echo two > "anser/secrets/more/a b.txt"'; outside > "$FAKE/outside.before"
  tick_at '2027-03-01 03:30' > /dev/null
  hasnt "plain: neither .env nor secrets/ is in it" 'host' "$(h "ls $HERE_DIR/0*")"
  henv "BACKUP_AGE_RECIPIENT=$key"
  out=$(remote backup target there /tmp/disk/b --yes); ran "a destination for encrypted ones" 0 $? "$out"; has "said" "ok +encrypted to ${key:0:12}\.\.\.${key: -6}, with .env and secrets/ in it" "$out"
  g=$(h 'ls /tmp/disk/b | grep ^0')
  is "every file that could tell something is encrypted" "MANIFEST RESTORE.txt SEAL SHA256SUMS" "$(h "cd /tmp/disk/b/$g; find . -type f ! -name '*.age' -printf '%P\n' | sort" | xargs)"
  is ".env and secrets/ are in it" "host/env.age host/secrets/more/a b.txt.age host/secrets/ms.pem.age" "$(h "cd /tmp/disk/b/$g; find host -type f | LC_ALL=C sort" | paste -sd ' ' -)"
  is "no word of a table, of a message or of .env is readable in it" "" "$(h "cd /tmp/disk/b; grep -raoE 'messages|deliveries|ANSER_KEY_SECRET|certificate|[0-9a-f]{32} ' --include='*.age' . | head -n 1")"
  use; tick_at '2027-03-02 03:30' > /dev/null
  # Not as a share: the last piece of a table is new every night, and with so few messages that is up to a third. Two grow (messages,
  # deliveries), and the contents, agents, backup_runs and ops_status are one piece each.
  is "the second night: each piece that both have is one file, encrypted once; no more is new than two of each table that grows, and the four small ones" "yes yes" "$(h "cd /tmp/disk/b; set -- 0*; same=0 new=0 two=0; for f in \$2/db/[0-9a-f]*.age; do o=\$1/db/\${f##*/}; if [ ! -e \$o ]; then new=\$((new + 1)); elif [ \$o -ef \$f ]; then same=\$((same + 1)); else two=\$((two + 1)); fi; done; [ \$two = 0 ] && [ \$same -ge 3 ] && echo yes || echo \$two twice, \$same linked; [ \$new -le 8 ] && echo yes || echo \$new new" | xargs)"
  h "sed -i '/	test	/d' anser/backups/runs.tsv"; use; has "with a trial restore too" 'trial restore of .*passed' "$(tick_at '2027-03-03 03:30')"
  g=$(h 'ls /tmp/disk/b | grep ^0 | tail -n 1'); had=$(messages)
  # Encryption is lost.
  hdel BACKUP_AGE_RECIPIENT; henv 'BACKUP_AGE_RECIPIENT='
  out=$(dumps); use; has "the key was taken out of .env: no backup goes there" 'failed: not_encrypted' "$(tick_at '2027-03-04 03:30')"; is "and no dump was made" "$out" "$(dumps)"; is "nothing new lies there" "$g" "$(h 'ls /tmp/disk/b | grep ^0 | tail -n 1')"
  has "status says it" 'FAIL +there was set up for encrypted backups, and BACKUP_AGE_RECIPIENT is empty: it takes none' "$(remote status)"
  henv "BACKUP_AGE_RECIPIENT=age1nothing"; has "an impossible key" 'failed: not_encrypted' "$(tick_at '2027-03-05 03:30')"
  hdel BACKUP_AGE_RECIPIENT; henv "BACKUP_AGE_RECIPIENT=$(new_key "$WORK/other.key")"
  has "another key: it runs" 'good: ' "$(tick_at '2027-03-06 03:30')"; has "and status asks" 'FAIL +there is encrypted to another key than the one confirmed: remote.sh backup target there' "$(remote status)"
  out=$(remote backup target there --yes); hasnt "until somebody says that it is meant" 'another key than' "$(remote status)"
  hdel BACKUP_AGE_RECIPIENT; henv "BACKUP_AGE_RECIPIENT=$key"; remote backup target there --yes > /dev/null; use; tick_at '2027-03-07 03:30' > /dev/null; had=$(messages); g=$(h 'ls /tmp/disk/b | grep ^0 | tail -n 1')
  # Opened on this machine only.
  has "a trial restore of it needs the private key" 'is encrypted: remote.sh backup test .* --identity' "$(remote backup test)"
  out=$(remote backup test --identity "$WORK/sealed.key"); ran "with the key" 0 $? "$out"; has "it comes back" 'every table came back' "$out"
  has "restore asks for the key" 'It is encrypted\. Give the private key' "$(remote restore newest --yes)"
  has "the wrong key" 'does not open with this key' "$(remote restore newest --yes --identity "$WORK/other.key")"
  use; out=$(remote restore newest --yes --identity "$WORK/sealed.key"); ran "with the right one" 0 $? "$out"; is "its messages" "$had" "$(messages)"
  is "nothing readable stays on the host" "" "$(h 'ls -d anser/backups/restore* 2>/dev/null; grep -rl "a certificate" anser/backups /tmp/disk 2>/dev/null')"
  hasnt "the private key was never there" "$(grep AGE-SECRET "$WORK/sealed.key")" "$(h 'grep -rh AGE-SECRET . 2>/dev/null')"
  # To this machine.
  mkdir -p "$WORK/sealed/Dropbox/x" "$WORK/sealed/plain"; folder=$WORK/sealed
  out=$(remote pull "$folder/Dropbox/x"); ran "pull of an encrypted one into a synced folder" 0 $? "$out"; is "whole" "" "$(cd "$folder/Dropbox/x/$g" && shasum -a 256 -c SHA256SUMS 2>/dev/null | grep -v ': OK$')"
  has "opened it does not go there" 'an opened backup does not go there' "$(remote pull "$folder/Dropbox/x" --identity "$WORK/sealed.key")"
  out=$(remote pull "$folder/plain" --identity "$WORK/sealed.key"); ran "pull with the key" 0 $? "$out"; is "the settings are readable in it" "$(h 'cat anser/.env')" "$(cat "$folder/plain/$g/host/env")"
  use; out=$(remote restore "$folder/plain/$g" --yes); ran "an opened one is restored from this machine" 0 $? "$out"; is "its messages" "$had" "$(messages)"; has "and it is known as ours" 'Its seal is right' "$out"
  use; out=$(remote restore "$folder/Dropbox/x/$g" --yes --identity "$WORK/sealed.key"); ran "one that was not opened too" 0 $? "$out"; is "its messages" "$had" "$(messages)"
  printf x >> "$(find "$folder/plain/$g/db" -name '*.gz' | head -n 1)"; has "a damaged one is refused here" 'is not whole' "$(remote restore "$folder/plain/$g" --yes)"
  has "a plain one does not go into a synced folder" 'is not encrypted: anybody who can read that folder' "$(remote pull "$folder/Dropbox/x" "$(generations | cut -d ' ' -f 1)" 2>&1; setting "target = 'here'"; remote pull "$folder/Dropbox/x")"
  untouched
  clean "$P"
}
# Another machine over SSH. "keeper" is an account there; from this machine one reaches it with one's own key.
machines() {
  local out print there=keeper@machine2:/home/keeper/b g i key
  site machines 98 || return
  machine2; outside > "$FAKE/outside.before"
  printf '%s\n' 'Host machine2' "  ProxyCommand $(command -v docker) exec -i $T /usr/sbin/sshd -i" "  UserKnownHostsFile $FAKE/known_there" | cat - "$FAKE/ssh_config" > "$FAKE/ssh_config.new"; mv "$FAKE/ssh_config.new" "$FAKE/ssh_config"
  t 'install -d -m 700 -o keeper -g keeper /home/keeper/.ssh; cat > /home/keeper/.ssh/authorized_keys; chown keeper /home/keeper/.ssh/authorized_keys; chmod 600 /home/keeper/.ssh/authorized_keys' < "$WORK/id.pub" 2>/dev/null
  docker exec -i "$T" sh -c 'cat > /home/keeper/.ssh/authorized_keys' < "$WORK/id.pub"
  clock '2027-03-01 03:30'; tick > /dev/null
  kept() { h 'cd anser/backups; ls -A keys known_hosts* targets.new 2>/dev/null; cut -f 1 targets' | grep -v ':$' | xargs; }
  asked() { local said=$1 result; shift; printf '%b' "$said" > "$FAKE/answers"; PATH="$SHIMS:$PATH" /bin/bash "$SRC/deploy/remote.sh" "$@" 2>&1 < "$FAKE/answers"; result=$?; return $result; }
  print=$(t 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub' | awk '{ print $2 }')
  out=$(asked 'no\n' backup target nas $there); has "the machine's fingerprint is shown, to compare" "${print//+/[+]}" "$out"; is "not the right one: nothing is kept" here "$(kept)"
  has "with --yes it has to be given" 'fingerprint has to be given' "$(remote backup target nas $there --yes)"
  has "another one than given" 'shows another host key: SHA256' "$(remote backup target nas $there --yes --fingerprint SHA256:AAAA)"
  remote backup target nas $there --remove > /dev/null; is "nothing of these is left at the destination" "" "$(t 'ls /home/keeper')"
  out=$(remote backup target nas $there --yes --fingerprint "$print"); ran "a key pair made on the host, put there with one's own access" 0 $? "$out"
  has "the key can do nothing else" 'ok +the key can do nothing else there' "$out"; has "the first one is there" 'good: 000001_[0-9-]*_manual at nas' "$out"
  has "the line in authorized_keys is limited" '^restrict,command="sh .HOME/\.anser-backup/backup_target\.sh /home/keeper/b" ssh-ed25519 ' "$(t 'tail -n 1 /home/keeper/.ssh/authorized_keys')"
  is "one's own key is still there" 2 "$(t 'grep -c . /home/keeper/.ssh/authorized_keys')"
  is "the private half is readable for this account only" "600" "$(h 'stat -c %a anser/backups/keys/nas')"
  key=$(h 'sed -n 3p anser/backups/keys/nas'); is "and stands nowhere else" "anser/backups/keys/nas" "$(h "grep -rlF '$key' anser 2>/dev/null")"; hasnt "not in the site either" "$key" "$(db "select detail from ops_status" ; echo "$out")"
  has "the site shows the public half" "$(h 'cut -d " " -f 2 anser/backups/keys/nas.pub' | sed 's/+/[+]/g')" "$(db "select detail from ops_status where name = 'backup_host'")"
  aged_there() { t "cd /home/keeper/b; g=\$(ls -d 0* | tail -n 1); touch -d '@$(clock_now)' \$g/SEAL \$g"; } # its day is the one of that machine's clock
  aged_there; for i in 02 03 04; do use; tick_at "2027-03-$i 03:30" > "$FAKE/said"; aged_there; done; has "a night" 'good: 000004_20270304-0330.. at nas' "$(cat "$FAKE/said")"
  # Where a table is cut depends on its rows, which are random: rarely are as few as three pieces the same for four nights.
  has "with links" '^[1-4]*x([3-9]|[1-9][0-9]+)$' "$(t "cd /home/keeper/b; cd \$(ls -d 0* | tail -n 1); stat -c %h db/*.gz | tr -d '\\n'; echo x\$(find . -links +3 -name '*.gz' | wc -l)")"
  has "it comes back from there" 'every table came back' "$(remote backup test)"
  out=$(remote restore newest --yes); ran "a restore from there" 0 $? "$out"
  # The limited key in the wrong hands.
  h "mkdir -p /tmp/wrong; cp anser/backups/keys/nas ~/key; cp anser/backups/known_hosts ~/known"; h "bash -s keeper@machine2" < "$TESTS_DIR/backup/hostile.sh" > "$FAKE/hostile"; h 'rm key known'
  is "everything else the key could be asked for is refused" "48 0 got through on keeper@machine2" "$(grep -c '^refused' "$FAKE/hostile") $(tail -n 1 "$FAKE/hostile")"; grep 'GOT THROUGH' "$FAKE/hostile"
  g=$(t 'ls /home/keeper/b | grep ^0' | head -n 1)
  has "drop with that key: refused for one of the last five days" 'may not drop the last backup of one of the 5 most recent days' "$(remote backup drop "$g" --yes)"
  out=$(asked 'yes\nyes\n' backup drop "$g"); hasnt "with one's own access it goes" "$g" "$(t 'ls /home/keeper/b')"; has "" "dropped by hand: $g at nas" "$(h 'cat anser/backups/backup.log')"
  # Straight from there, as when the host is lost.
  mkdir -p "$WORK/machines/x" "$WORK/machines/Dropbox"; out=$(remote pull "$WORK/machines/x" --from $there); ran "pull --from: without the hub" 0 $? "$out"
  is "whole" 1 "$(find "$WORK/machines/x" -name SHA256SUMS | wc -l | tr -d ' ')"; has "a plain one does not go into a synced folder" 'is not encrypted: anybody' "$(remote pull "$WORK/machines/Dropbox" --from $there)"
  # What can go wrong over there.
  t 'cp /home/keeper/.anser-backup/backup_target.sh /tmp/kept; sed -i s/^VERSION=.*/VERSION=1/ /home/keeper/.anser-backup/backup_target.sh'
  has "another version of the script there" 'failed: tool_missing: the script there is another version' "$(tick_at '2027-03-05 03:30')"
  out=$(asked 'yes\n' backup target nas); ran "'backup target nas' puts this one there" 0 $? "$out"; has "then it goes on" 'good: ' "$(tick_at '2027-03-05 03:41')"
  t 'cp /home/keeper/.ssh/authorized_keys /tmp/keys; head -n 1 /tmp/keys > /home/keeper/.ssh/authorized_keys'; has "the key was taken out there" 'failed: key_refused' "$(tick_at '2027-03-06 03:30')"
  asked 'yes\n' backup target nas > /dev/null; is "'backup target nas' puts it back, once" 1 "$(t 'grep -c "^restrict" /home/keeper/.ssh/authorized_keys')"
  # The listener of newer versions hands its keys on: it has to read them again.
  t 'mkdir /tmp/hk; mv /etc/ssh/ssh_host_*_key* /tmp/hk/; ssh-keygen -q -A; kill -HUP $(pgrep -o -x sshd)'; sleep 1
  has "it shows another host key" 'failed: host_changed' "$(tick_at '2027-03-06 03:41')"; t 'rm /etc/ssh/ssh_host_*_key*; mv /tmp/hk/* /etc/ssh/'
  docker stop -t 1 "$T" > /dev/null; has "it is switched off" 'failed: target_away' "$(tick_at '2027-03-06 03:52')"; docker start "$T" > /dev/null; t 'mkdir -p /run/sshd'; sleep 1
  has "it is back: the copy of that night" 'good: 0000[0-9]*_20270306-0330' "$(tick_at '2027-03-06 04:03')"
  t 'cat /etc/ssh/ssh_host_ed25519_key.pub' | docker exec -i "$H" sh -c 'cat > /etc/ssh/ssh_host_twin_key.pub'; remote backup target nas > "$FAKE/said"; has "a machine with this one's host key is this one" '- +on the disk of the database' "$(cat "$FAKE/said")"; root 'rm /etc/ssh/ssh_host_twin_key.pub'; remote backup target nas > /dev/null
  # Keys that were given.
  ssh-keygen -q -t ed25519 -N '' -C given -f "$WORK/machines/given"; ssh-keygen -q -t ed25519 -N secret -C locked -f "$WORK/machines/locked"; echo nonsense > "$WORK/machines/junk"
  has "a key with a passphrase: refused" 'has a passphrase, or is damaged' "$(remote backup target two keeper@machine2:/home/keeper/c --yes --fingerprint "$print" --key "$WORK/machines/locked")"
  has "the public half: refused" 'is no private key' "$(remote backup target two keeper@machine2:/home/keeper/c --yes --fingerprint "$print" --key "$WORK/machines/given.pub")"; has "nonsense" 'is no private key' "$(remote backup target two keeper@machine2:/home/keeper/c --yes --fingerprint "$print" --key "$WORK/machines/junk")"
  is "nothing is kept of them" "known_hosts nas nas.pub here nas" "$(kept)"
  out=$(remote backup target two keeper@machine2:/home/keeper/c --yes --fingerprint "$print" --key "$WORK/machines/given"); ran "a given one" 0 $? "$out"; has "with the first backup" 'good: 000001_[0-9-]*_manual at two' "$out"
  # An ordinary key, without the limit.
  out=$(asked 'yes\nshow\nopen\nyes\nyes\n' backup target three keeper@machine2:/home/keeper/d); has "'show' gives the lines to paste" 'restrict,command="sh .HOME/.anser-backup/backup_target.sh /home/keeper/d" ssh-ed25519' "$out"
  has "an ordinary key: works, and it is said" '- +the key is not limited there: it opens a shell as keeper' "$out"; has "" 'good: 000001_[0-9-]*_manual at three' "$out"
  use; has "a night with it" 'good: 000002_20270307-0330.. at three' "$(tick_at '2027-03-07 03:30')"
  setting "target = 'nas'"; tick > /dev/null; for i in two three; do remote backup target $i --remove > /dev/null; done
  is "forgotten, with their keys; the machine is still known for the other one" "known_hosts nas nas.pub here nas yes" "$(kept) $(h 'grep -q machine2 anser/backups/known_hosts && echo yes')"
  unset -f kept asked aged_there
  untouched
  clean "$P"
}
# The scripts of the backup by themselves, before any host: tests/backup/*.sh, each where it can run.
parts() {
  local i out box=$NAMES-parts-box word db alpine
  db=$(pins | grep '^postgres:'); alpine=$(pins | grep '^alpine:' | head -n 1)
  docker rm -fv "$box" >/dev/null 2>&1
  docker build -q -t "$LINUX:nas-$SUITE" - > /dev/null <<< "FROM $alpine
RUN apk add --no-cache rsync" & docker build -q -t "$LINUX:box-$SUITE" - > /dev/null <<< "FROM $db
RUN apt-get update && apt-get install -y --no-install-recommends rsync procps age" & host_image cron > /dev/null; wait
  each() { grep -E '^(ok|BAD) ' | sed "s/^ok  */ok   $1: /; s/^BAD */FAIL $1: /"; }
  counted() { local bad; bad=$(grep -c '^FAIL' <<< "$1"); FAILS=$((FAILS + bad)); echo "$1"; has "$2: it ran to its end" "$3" "$(grep -c '^ok' <<< "$1") "; }
  out=$(docker run --rm --init -v "$ROOT/deploy:/deploy:ro" --entrypoint bash "$LINUX:cron-$SUITE" /deploy/tests/backup/due.sh 2>&1 | each due); counted "$out" "when a run is due" '^2[0-9] '
  out=$(docker run --rm --init -v "$ROOT/deploy:/deploy:ro" --entrypoint bash "$LINUX:cron-$SUITE" /deploy/tests/backup/guard.sh 2>&1 | each guard); counted "$out" "the guard of a mount" '^1[0-9] '
  out=$(docker run --rm --init --network none -v "$ROOT/deploy:/deploy:ro" --entrypoint bash "$db" /deploy/tests/backup/seal.sh 2>&1 | each 'the seal'); counted "$out" "whether a seal is ours" '^24 '
  out=$(docker run --rm --init -v "$ROOT/deploy:/deploy:ro" --entrypoint sh "$LINUX:cron-$SUITE" -c 'cp /deploy/backup_target.sh /tmp; sh /deploy/tests/backup/target.sh /tmp/backup_target.sh' 2>&1 | each 'target, GNU'); counted "$out" "the destination with GNU tools and dash" '^4[0-9] '
  out=$(docker run --rm --init -v "$ROOT/deploy:/deploy:ro" "$LINUX:nas-$SUITE" sh -c 'cp /deploy/backup_target.sh /tmp; sh /deploy/tests/backup/target.sh /tmp/backup_target.sh' 2>&1 | each 'target, BusyBox'); counted "$out" "the destination with BusyBox" '^4[0-9] '
  # The stage, beside a database. --init: a killed run leaves orphans, and as process 1 PostgreSQL would restart for each.
  docker run -d --init --name "$box" --shm-size 256m -e POSTGRES_USER=anser -e POSTGRES_PASSWORD=x --tmpfs /w:size=600m,mode=777 -v "$ROOT/deploy:/deploy:ro" "$LINUX:box-$SUITE" >/dev/null
  for i in $(seq 100); do docker exec "$box" pg_isready -q -h 127.0.0.1 -U anser && break; sleep 0.3; done
  for word in tables.sql seed.sql; do docker exec -i "$box" psql -qX -U anser -d anser < "$TESTS_DIR/backup/$word" >/dev/null; done
  b() { local name=$1; shift; docker exec "$box" bash "/deploy/tests/backup/$name" "$@" 2>&1; }
  has "the stage is made" 'stage made in [0-9]+ ms: [0-9]+ new of' "$(b night.sh)"; is "it is the dump, byte for byte" "the stage is the dump" "$(b same.sh)"
  out=$(b forms.sh)
  has "the plain form, by its RESTORE.txt" '60000 of 60000 messages' "$out"; has "the encrypted one too" '60300 of 60300 messages' "$out"
  has "the second encrypted night adds a little" 'stage made in [0-9]+ ms: [1-9] new of' "$(sed -n '/encrypted, twice/,/back to plain/p' <<< "$out")"
  has "with .env and every file of secrets/" 'host/env.age host/secrets/microsoft.pem.age host/secrets/more/a b.txt.age 3 two stage stage.made' "$(xargs <<< "$out")"
  has "back to plain: nothing of the host stays" 'db MANIFEST RESTORE.txt SEAL SHA256SUMS 0' "$(sed -n '/back to plain/,/cannot be read/p' <<< "$out" | xargs)"
  has "an .env that cannot be read: no stage" 'exit 1 no sums' "$(xargs <<< "$out")"; is "a spoiled file: no GOOD" "no GOOD" "$(tail -n 1 <<< "$out")"
  out=$(docker exec -u postgres "$box" bash /deploy/tests/backup/trial.sh 2>&1 | each 'trial restore'); counted "$out" "what a trial restore says" '^5 '
  out=$(b kill.sh 16); has "killed at any moment: the next run is exactly the dump" ' of 16 runs were cut off, 0 stages afterwards were wrong' "$out"; hasnt "and it was cut off now and then" '^[0-3] of' "$out"
  docker rm -fv "$box" >/dev/null; unset -f b each counted
}
# The host is lost, and a new one is made in the order of OPERATIONS, "Moving to another machine". Both see machine2.
host_is() { P=$NAMES-$1; H=$P-linux; FAKE=$WORK/$1; SHIMS=$FAKE/bin; SRC=$WORK/$1-src; HHOME=$(docker volume inspect -f '{{.Mountpoint}}' "${H}_home"); }
as_machine2() { # this machine's own way to it
  printf '%s\n' 'Host machine2' '  User user' "  ProxyCommand $(command -v docker) exec -i $T /usr/sbin/sshd -i" "  UserKnownHostsFile $FAKE/known_there" | cat - "$FAKE/ssh_config" > "$FAKE/ssh_config.new"; mv "$FAKE/ssh_config.new" "$FAKE/ssh_config"
}
elsewhere() {
  local out old=elsewhere_old new=elsewhere_new line secret password had folder=$WORK/elsewhere theirs g i count from=user@machine2:/home/user/data/backup
  site $old 99 "${MOUNTS[@]}" || return
  machine2; line=${P}_line; mounts; outside > "$FAKE/outside.before"
  db "create table op_logs (id bigint primary key, created_at timestamptz not null default now()); insert into op_logs values (1)"
  t 'cat >> /home/user/.ssh/authorized_keys' < "$WORK/id.pub"
  HERE_DIR=/srv/nas/backup; clock '2027-03-01 03:30'
  setting "keep = 14"; tick > /dev/null; remote backup target data /srv/nas/backup --yes > /dev/null; aged
  for i in 02 03 04 05 06 07 08 09 10 11 12 13 14 15; do use 20; tick_at "2027-03-$i 03:30" > /dev/null; aged; done
  is "fourteen there, and the one by hand" "14 1" "$(t 'cd /home/user/data/backup; echo $(ls -d 0* | grep -vc manual) $(ls -d 0*_manual | wc -l)')"
  theirs=$(t 'cat /home/user/data/backup/.anser-backup')
  had=$(messages); secret=$(h 'grep ^ANSER_KEY_SECRET= anser/.env'); password=$(h 'grep ^POSTGRES_PASSWORD= anser/.env')
  # 1: no hub needed. This machine fetches it from the other one.
  as_machine2; mkdir -p "$folder"
  out=$(remote pull "$folder" --from $from); ran "1 pull --from the machine behind the mount" 0 $? "$out"; g=$(ls "$folder")
  is "the newest came" "$(t 'ls /home/user/data/backup | grep ^0 | tail -n 1')" "$g"
  # 2
  linux_host $new cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/$new-src" "${MOUNTS[@]}" || return
  docker network connect "$line" "$H"; mounts; outside > "$FAKE/outside.before"; HERE_DIR='anser/backups/here'; clock '2027-03-16 12:00'
  stub_source "$SRC"; ran "2 setup" 0 $? "$(remote setup http://anser.example.com admin@example.com)"
  henv "NET_PREFIX=10.213.100" "COMPOSE_PROJECT_NAME=$P"; hdel ANSER_KEY_SECRET; henv "$secret"
  out=$(remote code); ran "3 code" 0 $? "$out"
  out=$(remote restore "$folder/$g" --yes); ran "4 the backup, before the first 'up'" 0 $? "$out"
  has "the seal is right with the old secret" 'Its seal is right: a hub with this ANSER_KEY_SECRET made it' "$out"; is "nobody can reach a site yet" "" "$(docker ps -q --filter "label=com.docker.compose.project=$P" --filter label=com.docker.compose.service=web)"
  is "its messages are there" "$had" "$(messages)"; is "and what an administrator had set" "14 day" "$(db 'select keep, every from backup_settings' | tr '|' ' ')"
  has "a new host does not know what was done since: from memory" '(from memory|do again)' "$out"
  out=$(remote up); has "5 up" 'web: running \(healthy\)' "$out"; is "with all messages" "$had" "$(messages)"
  hasnt "check has nothing against the password" 'does not take POSTGRES_PASSWORD' "$(remote check)"
  # The old .env as a whole.
  h 'cp -p anser/.env anser/.env.right'; hdel POSTGRES_PASSWORD; henv "$password"; has "the old .env in its place: check says why not" 'does not take POSTGRES_PASSWORD of .env' "$(remote check)"; h 'mv anser/.env.right anser/.env'
  # 6: for reading only.
  tick_at '2027-03-16 12:05' > /dev/null
  out=$(remote backup target data /srv/nas/backup --yes); has "6 it has another hub's backups" 'has the backups of another hub\. To restore from them: add --adopt' "$out"
  out=$(remote backup target data /srv/nas/backup --adopt --yes); ran "--adopt" 0 $? "$out"; has "its list" "$g" "$(remote backup list data)"
  has "status says for what" '- +data is attached for restoring only: remote.sh backup target data --take-over' "$(remote status)"
  for i in 17 18 19 20; do tick_at "2027-03-$i 03:30" > "$FAKE/said"; done; has "scheduled ones go to 'here'" 'good: .* at here' "$(cat "$FAKE/said")"
  is "all are still there, and no file of ours" "15 0" "$(t 'cd /home/user/data/backup; echo $(ls -d 0* | wc -l) $(ls -A | grep -c incoming)')"
  g=$(t 'ls /home/user/data/backup | grep ^0 | tail -n 4 | head -n 1'); out=$(remote restore "$g" --from data --yes); ran "an older one from there after all" 0 $? "$out"; is "it has fewer messages" "$((had - 60))" "$(messages)"
  setting "keep = 5"
  out=$(remote backup target data --take-over < /dev/null); has "--take-over shows what would go" 'keeps 5 scheduled ones.*After the next good backup the oldest go, up to 9 of them' "$(tr '\n' ' ' <<< "$out")"; has "without a yes nothing changes" 'Nothing changed|attached for restoring only' "$out $(remote status)"
  is "it is still the old hub's" "$theirs" "$(t 'cat /home/user/data/backup/.anser-backup')"
  out=$(remote backup target data --take-over --yes); ran "--take-over" 0 $? "$out"
  setting "target = 'data'"; tick_at '2027-03-21 03:30' > "$FAKE/said"; has "the next one goes there" 'good: 0000[0-9]*_20270321-0330.. at data' "$(cat "$FAKE/said")"
  count=$(cut -d _ -f 1 <<< "$(t 'ls /home/user/data/backup | grep ^0 | tail -n 1')"); is "with a higher number than any there" yes "$([ $((10#$count)) -gt 15 ] && echo yes || echo "$count")"
  untouched; host_is $old
  has "the old host, switched on again: refused there" 'failed: other_hub' "$(tick_at '2027-03-22 03:30')"
  untouched
  clean "$NAMES-$new"; clean "$NAMES-$old"
}
# From the nightly dump of the version before to these backups, and back.
moving() { way_over moving cron 92; }
moving_systemd() { way_over moving_systemd systemd 93; }
way_over() { # group, cron | systemd, third number of its network
  local out before others job old_job
  linux_host "$1" "$2" docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/$1-src" || return
  if ! before_files "$SRC"; then echo "skip the way over from $BEFORE: this copy of the repository does not have it"; clean "$P"; return; fi
  commit "$SRC" >/dev/null; tested "$SRC"
  [ "$KIND" = systemd ] || h 'printf "%s\n" "# jobs of this user" "15 4 * * 1 /usr/bin/true" | crontab -'
  [ "$KIND" = cron ] || { root 'loginctl enable-linger deploy'; h 'mkdir -p -m 700 .config'; }
  others=$(h 'crontab -l 2>/dev/null'); outside > "$FAKE/outside.before"
  job() { if [ "$KIND" = cron ]; then h 'crontab -l' | grep '# anser: '; else h 'cat .config/systemd/user/anser-backup.service .config/systemd/user/anser-backup.timer' | grep -E '^(ExecStart|OnCalendar)='; fi; }
  remote setup http://anser.example.com admin@example.com > /dev/null; henv "NET_PREFIX=10.213.$3" "COMPOSE_PROJECT_NAME=$P" "BACKUP_AGE_RECIPIENT="
  out=$(remote code && remote up); has "$BEFORE runs" 'web: running \(healthy\)' "$out"; before=$(newest)
  sed "s/use_it(60000)/use_it(3000)/" "$TESTS_DIR/backup/seed.sql" | docker exec -i "$(cid db)" psql -qX -U anser -d anser > /dev/null
  old_job=$(job); has "with its nightly dump" 'backup nightly' "$old_job"
  tick > /dev/null; is "which works" 1 "$(h 'ls anser/backups/anser_nightly_*.dump' | wc -l | tr -d ' ')"
  h 'cd anser/backups; for i in 1 2 3; do cp "$(ls anser_nightly_2* | tail -n 1)" anser_nightly_2020010${i}_033000.dump; touch -d "2020-01-0$i" anser_nightly_2020010${i}_033000.dump; done; touch -d 2020-01-01 anser_manual_20200101_120000.dump'

  # The update: this version's files, its own remote.sh.
  stub_files "$SRC"; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); has "the update runs" 'web: running \(healthy\)' "$out"
  hasnt "and does not end badly for the sake of the backup" '^  FAIL' "$out"
  has "it says that the job was changed" 'Backup job \(every minute it looks whether a backup is due\)' "$out"
  job=$(job); has "the job is the new one" 'backup\.sh"? tick' "$job"; hasnt "and only that" 'nightly' "$job"
  [ "$KIND" = systemd ] || is "every other line of the crontab is as it was" "$others" "$(h 'crontab -l' | grep -v '# anser: ')"
  # Before the tables are there, as with a dump of that version that was loaded.
  out=$(tick); has "the first look makes a backup, without the tables of the site too" 'good: 000001_[0-9-]* at here' "$out"
  has "with a trial restore" 'trial restore of 000001_[0-9-]*: passed' "$out"
  has "after it passed the old dumps go that are older than 30 days" 'removed: 4 dumps of the earlier nightly job' "$out"
  is "the younger one stays" 1 "$(h 'ls anser/backups/anser_nightly_* anser/backups/anser_manual_* 2>/dev/null' | wc -l | tr -d ' ')"
  has "restore lists the old dump beside the new backup" 'anser_nightly_2' "$(remote restore | tee "$FAKE/said")"; has "" '000001_' "$(cat "$FAKE/said")"
  has "status says what becomes of it" '1 dump of the earlier nightly job: each goes when it is 30 days old' "$(remote status)"
  docker exec -i "$(cid db)" psql -qX -v ON_ERROR_STOP=1 -U anser -d anser < "$TESTS_DIR/backup/tables.sql"
  is "a minute later nothing is due" "" "$(tick)"
  is "the site has heard of the run it could not hear of before" "scheduled done|test done" "$(db "select kind || ' ' || state from backup_runs order by started_at" | paste -sd '|' -)"

  # Back.
  out=$(remote rollback --yes); has "rollback: the version before runs" "ok +$before" "$out"
  is "and has its own job again" "$old_job" "$(job)"
  tick > /dev/null; is "which works" 2 "$(h 'ls anser/backups/anser_nightly_*.dump' | wc -l | tr -d ' ')"
  has "status speaks of the nightly dump" 'ok +last nightly: anser_nightly_' "$(remote status)"
  has "'backup' makes a dump" 'anser_manual_' "$(remote backup)"
  # And over again.
  stub_files "$SRC"; echo >> "$SRC/README.md"; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); is "up again: the new job" "$job" "$(job)"
  docker exec -i "$(cid db)" psql -qX -U anser -d anser < "$TESTS_DIR/backup/tables.sql" > /dev/null 2>&1
  # The loaded dump knew nothing of this host.
  db "delete from ops_status where name = 'backup_host'" > /dev/null; tick > /dev/null
  is "the first look tells the site again what is there" here "$(db "select detail -> 'targets' -> 0 ->> 'name' from ops_status where name = 'backup_host'")"
  out=$(remote backup); has "the backups go on where they were" 'good: 000002_[0-9-]*_manual at here' "$out"
  # Taken out by a person: stays out.
  remote setup --remove-job > /dev/null; is "the job is out" "" "$(job 2>/dev/null)"
  remote rollback --yes > /dev/null; is "a rollback does not put it back" "" "$(job 2>/dev/null)"
  echo >> "$SRC/README.md"; commit "$SRC" >/dev/null; tested "$SRC"; remote code > /dev/null; remote up > /dev/null; is "nor does an update" "" "$(job 2>/dev/null)"
  unset -f job
  untouched
  clean "$P"
}
# What a run does and what it leaves alone, at the destination that every host has from the start.
HERE_DIR=anser/backups/here
broken() { h "cd $HERE_DIR; for g in 0*; do [ \"\$(cd \$g; sha256sum -c SHA256SUMS 2>/dev/null | grep -c ': OK')\" = \"\$(wc -l < \$g/SHA256SUMS)\" ] || echo \"\$g\"; done" | xargs; } # those that are not whole
aged() { h "cd $HERE_DIR; g=\$(ls | grep ^0 | tail -n 1); touch -d '@$(clock_now)' \$g/SEAL \$g"; } # over there its day is the one of its machine's clock
clock_now() { root "sed -n 's/^now=//p' /etc/anser-test"; }
day_of() { root "date -d '2027-03-01 + $1 days' +%F"; }
target_first() {
  local i out
  root 'pkill -CONT -x cron'
  for i in $(seq 130); do h "grep -q 'good: ' anser/backups/backup.log 2>/dev/null" && break; sleep 1; done
  has "cron itself starts the first one, without any further step" 'good: 000001_[0-9-]* at here' "$(h 'cat anser/backups/backup.log')"
  is "within two minutes" yes "$([ "$i" -le 125 ] && echo yes)"
  sleep 62; is "and a minute later none" 1 "$(h 'grep -c good: anser/backups/backup.log')"
  root 'pkill -STOP -x cron'; sleep 1
  has "the site knows it" 'scheduled\|done\|here\|000001_' "$(db "select kind, state, target, generation from backup_runs")"
  is "the page's settings are obeyed only when somebody set them: these are the defaults" "t day 03:30 5 here" "$(h "awk '{ print \$1, \$2, \$6, \$7, \$8 }' anser/backups/settings")"
}
target_due() {
  local out before
  tick_at '2027-03-01 03:30' > /dev/null
  is "not due before its time" "" "$(tick_at '2027-03-02 03:29')"
  use; has "due at its time" 'good: 00000._20270302-0330' "$(tick_at '2027-03-02 03:30')"
  is "a minute later not" "" "$(tick_at '2027-03-02 03:31')"
  has "one that was missed is made up for once" 'good: ' "$(tick_at '2027-03-04 11:00')"; is "once" "" "$(tick_at '2027-03-04 11:01')"
  setting "every = 'hours', hours = 6, at_time = '05:00'"
  is "every 6 hours counted from 05:00: not at 12:00" "" "$(tick_at '2027-03-04 11:10' > /dev/null; tick_at '2027-03-04 16:59')"
  has "at 17:00" 'good: ' "$(tick_at '2027-03-04 17:00')"
  setting "enabled = false"; is "switched off: none" "" "$(tick_at '2027-03-06 05:00')"; has "status says so" 'FAIL +the backup is switched off since' "$(remote status)"
  setting "enabled = true, every = 'day', at_time = '03:30', asked_at = to_timestamp($(root "date -d '2027-03-06 05:01' +%s"))"
  has "asked for on the page: it runs, and answers the planned one too" 'good: ' "$(tick_at '2027-03-06 05:02')"
  is "once" "" "$(tick_at '2027-03-06 05:03')"
  setting "asked_at = to_timestamp($(root "date -d '2027-03-06 05:10' +%s"))"; has "asked for between two planned ones" 'good: .*_manual at here' "$(tick_at '2027-03-06 05:10:30')"
  setting "asked_at = to_timestamp($(root "date -d '2027-03-06 05:30' +%s"))"; is "asked for two hours ago: not any more" "" "$(tick_at '2027-03-06 07:31')"
  setting "asked_at = to_timestamp($(root "date -d '2028-03-06 05:30' +%s"))"; is "asked for in a year: not" "" "$(tick_at '2027-03-06 07:32')"
  setting 'asked_at = null'
  # Whatever stands in the database: only what the page can set is taken.
  db "alter table backup_settings $(for c in at_time every hours keep monthday target weekday; do printf 'drop constraint ck_backup_settings_%s,' $c; done | sed 's/,$//')"
  before=$(h 'cat anser/backups/settings')
  for out in "target = 'x; touch /tmp/p'" "target = '../..'" "target = 'user@evil:/x'" "target = 'nowhere'" "keep = 0" "keep = 4" "keep = 9999" "at_time = '25:00'" "at_time = '\$(touch /tmp/p)'" "every = 'minute'" "hours = 0"; do
    db "begin; update backup_settings set $out; commit" ; tick_at '2027-03-06 08:00' > /dev/null
    is "in the database $out: not taken" "$before" "$(h 'cat anser/backups/settings')"
    db "update backup_settings set target = 'here', keep = 5, at_time = '03:30', every = 'day', hours = 6"
  done
  is "and nothing was started by it" "" "$(h 'ls /tmp/p 2>/dev/null')"
  has "the log says it, once each" 'settings in the database are not possible' "$(h 'cat anser/backups/backup.log')"
  # A clock that was wrong.
  h "sed -i '\$ s/\t$(root "date -d '2027-03-06 05:10:30' +%s")\t/\t1900000000\t/' anser/backups/runs.tsv"
  has "the clock was once wrong: the next one runs all the same" 'good: ' "$(tick_at '2027-03-07 03:30')"
  # The database is down.
  docker stop -t 5 "$(cid db)" > /dev/null
  out=$(tick_at '2027-03-08 03:30'); has "the database is down: said" 'failed: dump_failed: the database is not running' "$out"
  is "not at every look" "" "$(tick_at '2027-03-08 03:45')"; has "again after 30 minutes" 'dump_failed' "$(tick_at '2027-03-08 04:00:05')"; has "and after 60" 'dump_failed' "$(tick_at '2027-03-08 04:30:10')"; is "then no more" "" "$(tick_at '2027-03-08 08:00')"
  docker start "$(cid db)" > /dev/null; for i in $(seq 40); do [[ $(status_of db) = *healthy ]] && break; sleep 1; done
  tick_at '2027-03-08 08:10' > /dev/null
  is "afterwards the site hears of all three" 3 "$(db "select count(*) from backup_runs where problem = 'dump_failed'")"
}
target_stays() {
  local i out before first
  h "rm -rf $HERE_DIR/0* anser/backups/facts/here* anser/backups/runs.tsv"
  for i in $(seq 10 23); do use 20; tick_at "$(day_of $i) 03:30" > "$FAKE/said"; aged; done
  has "fourteen nights" 'good: ' "$(cat "$FAKE/said")"
  is "five stay" 5 "$(generations | wc -w | tr -d ' ')"
  is "the last five" "$(for i in 19 20 21 22 23; do day_of $i | tr -d -; done | xargs)" "$(generations | xargs -n 1 | sed 's/^[0-9]*_\([0-9]*\)-.*/\1/' | xargs)"
  before=$(h "cd $HERE_DIR; find 0* -type f -exec stat -c '%i %s %n' {} + | sort"; h "cd $HERE_DIR; find 0* -type f -exec sha256sum {} + | sort -k 2")
  setting "keep = 12"; for i in 24 25 26 27 28; do use 20; tick_at "$(day_of $i) 03:30" > /dev/null; aged; done
  is "what is there is never written to: inodes, sizes and sums after five more runs" "" "$(comm -23 <(sort <<< "$before") <( { h "cd $HERE_DIR; find 0* -type f -exec stat -c '%i %s %n' {} +"; h "cd $HERE_DIR; find 0* -type f -exec sha256sum {} +"; } | sort))"
  is "an unchanged file is one file" yes "$(h "cd $HERE_DIR; [ \$(find 0* -name '*.gz' -links +5 | wc -l) -gt 20 ] && echo yes")"
  # Five kept, and the time moved about on one day.
  setting "keep = 5, every = 'hours', hours = 1"; for i in 05 06 07 08 09 10 11; do tick_at "$(day_of 28) $i:30" > /dev/null; aged; done
  first=$(day_of 27 | tr -d -)
  has "many on one day push out no earlier day" "$first" "$(generations)"
  # The one just made counts with the real day here, until "aged".
  is "the last of each of five days stay beside the newest five" 8 "$(generations | wc -w | tr -d ' ')"
  setting "every = 'day'"
  for i in 1 2 3 4 5; do tick_at "$(day_of 28) 12:0$i" > /dev/null; remote backup > /dev/null; aged; done
  is "of those made by hand three stay" 3 "$(generations | xargs -n 1 | grep -c manual)"
  has "the script itself keeps no fewer" 'problem=refused' "$(h "sh anser/current/deploy/backup_target.sh ~/$HERE_DIR prune \$(cat anser/backups/hub-id) 4 3")"
  is "all whole" "" "$(broken)"
  # Dropped by a person.
  first=$(generations | cut -d ' ' -f 1)
  has "drop: refused for the newest" 'is the newest one: it stays' "$(remote backup drop "$(generations | xargs -n 1 | tail -n 1)" --yes)"
  out=$(remote backup drop "$first" --yes); ran "drop: an older one" 0 $? "$out"; has "it is shown first" "$first +2027" "$out"; hasnt "and gone" "$first" "$(generations)"
  hasnt "status does not miss it" 'missing at' "$(remote status)"
}
minute() { root "date -d '@$1' '+%F %H:%M'"; }
on_host() { h 'cut -d " " -f 1 anser/backups/stage.waits 2>/dev/null'; } # the time of the copy that no destination has
lines_since() { h "awk -F '\t' -v at=$(root "date -d '$1' +%s") '\$2 != \"test\" && \$6 >= at' anser/backups/runs.tsv | wc -l"; }
target_held() { # a copy that no destination has yet
  local out from d
  # What was good before goes only when the next one is good.
  h "chmod 500 $HERE_DIR"; use 7; from=$(dumps); d=$(day_of 10); tick_at "$d 03:30" > /dev/null
  always docker 'exec .* pg_dump ' 'echo "pg_dump: error: out of memory" >&2; exit 1'
  has "the next night's dump fails" 'failed: dump_failed: pg_dump: error: out of memory' "$(tick_at "$(day_of 11) 03:30")"; never
  has "the copy of the night before is still offered" "not stored there yet: the copy of $d 03:30" "$(remote backup list)"
  stop_at docker 'exec .* tar -cf - -C /tmp/anser-backup' after; clock "$(day_of 11) 04:01"; tick > /dev/null & stopped
  root "pkill -9 -f 'backup[.]sh tick'; pkill -9 -f /tmp/shi[m]"; wait $!; never
  is "killed while the next one is made: afterwards it is there again, whole" "$(tr -d - <<< "$d")-0330 0" "$(tick_at "$(day_of 11) 04:02" > /dev/null; on_host | cut -c1-13) $(h 'cd anser/backups/stage; sha256sum -c SHA256SUMS 2>/dev/null | grep -vc OK')"
  setting 'enabled = false'; h "chmod 700 $HERE_DIR"
  has "switched off meanwhile: it is stored all the same" "good: .*_$(tr -d - <<< "$d")-0330.. at here" "$(tick_at "$(day_of 11) 09:00"; tick_at "$(day_of 11) 09:31")"
  is "and nothing waits any more" "" "$(on_host)$(tick_at "$(day_of 11) 10:30")"
  setting 'enabled = true'; tick_at "$(day_of 12) 03:30" > /dev/null; aged
  # No room there: it waits like that.
  d=$(day_of 13); from=$(dumps); use 7; always df '^-kP \.$' 'printf "x 1 1 90000 1%% /\n"; exit 0'
  has "no room at the destination" 'failed: no_room: .* are free' "$(tick_at "$d 03:30")"
  is "looked at every ten minutes, and said once" "" "$(for out in 03:41 03:52 06:00 14:00; do tick_at "$d $out"; done)"
  is "one line in the journal, as its time that of the state in it" "1 $d 03:30" "$(lines_since "$d 03:00") $(minute "$(newest_field 6)")"; never
  has "there is room again: stored" "good: .*_$(tr -d - <<< "$d")-0330" "$(tick_at "$d 14:11")"; aged
  is "with the dump of the night" $((from + 1)) "$(dumps)"
  is "in the journal and on the site: the time of what is in it, not of its storing" "$d 03:30 done $d 03:30" "$(minute "$(newest_field 6)") $(newest_field 3) $(minute "$(db "select extract(epoch from max(started_at))::bigint from backup_runs where kind = 'scheduled' and state = 'done'")")"
  has "status says that time" "last good backup $d 03:30" "$(remote status)"
  # One made by hand waits as well.
  h "chmod 500 $HERE_DIR"; clock "$d 15:00"; remote backup > /dev/null; h "chmod 700 $HERE_DIR"
  has "one made by hand waits like the others" "good: .*_$(tr -d - <<< "$d")-1500.._manual" "$(tick_at "$d 15:11")"; aged
  # Not every place says how much is free.
  always df '^-kP \.$' 'exit 1'; use 7; out=$(tick_at "$(day_of 14) 03:30"); never; aged
  has "a destination that does not say how much is free: good" 'good: ' "$out"; hasnt "without a word of the shell" 'syntax error|expression|line [0-9]+:' "$out"
  is "nor is it said that nothing is free" "" "$(h 'grep ^free=0 anser/backups/facts/here')"
}
target_raised() { # more are to be kept, set while a run is on its way
  local i before
  for i in 15 16 17 18 19 20; do tick_at "$(day_of $i) 03:30" > /dev/null; aged; done
  before=$(generations | xargs -n 1 | grep -vc manual)
  stop_at rsync '--stats --link-dest' after; clock "$(day_of 21) 03:30"; tick > /dev/null & stopped; setting 'keep = 9'; go_on; wait $!; never; aged
  is "nothing goes that would have stayed" $((before + 1)) "$(generations | xargs -n 1 | grep -vc manual)"
  setting 'keep = 5'; tick_at "$(day_of 22) 03:30" > /dev/null; aged; is "fewer again: the next run obeys" 5 "$(generations | xargs -n 1 | grep -vc manual)"
}
target_missing() { # somebody deleted some
  local out i seen="select t ->> 'missing' from ops_status, jsonb_array_elements(detail -> 'targets') t where name = 'backup_host' and t ->> 'name' = 'here'"
  is "none is missing" 0 "$(db "$seen")"
  h "cd $HERE_DIR; rm -r \$(ls | grep ^0 | grep -v manual | tail -n 3 | head -n 2)"
  out=$(tick_at "$(day_of 23) 03:30"); aged; has "the run is good" 'good: ' "$out"
  is "the site hears how many of those it would keep are gone" 2 "$(db "$seen")"; has "status too" 'FAIL +missing at here, and nobody dropped them: 2 backups' "$(remote status)"
  for i in 24 25 26 27; do tick_at "$(day_of $i) 03:30" > /dev/null; aged; done
  is "five good ones later it is over" 0 "$(db "$seen")"
  h "cd $HERE_DIR; g=\$(ls | grep ^0 | grep -v manual | head -n 2 | tail -n 1); rm \$g/MANIFEST; echo x > \$(ls | grep ^0 | tail -n 1)/.DS_Store"
  out=$(tick_at "$(day_of 28) 03:30"); aged; has "one without its MANIFEST is damaged; a file manager's file is only named" 'is damaged and does not count.*\.DS_Store in 0[0-9_-]* is not ours and was left alone' "$out"
  out=$(remote backup list); has "it is shown, with the time in its name" '0[0-9_-]+ +2027-[0-9-]+ 03:30 .*DAMAGED' "$out"
  hasnt "nothing else is damaged" 'DAMAGED.*DAMAGED' "$(xargs <<< "$out")"
  for i in 29 30 31 32 33; do tick_at "$(day_of $i) 03:30" > /dev/null; aged; done; is "it went in its turn" "" "$(broken)"
}
target_mark() { # the file by which the folder is known
  local out
  h ": > $HERE_DIR/.anser-backup"; out=$(tick_at "$(day_of 34) 03:30")
  has "its mark is empty: a reason of its own, with the way out" 'failed: no_mark: .* has backups, but its mark .anser-backup is gone or empty: remote\.sh backup target here' "$out"
  is "the site hears it" no_mark "$(db "select problem from backup_runs where problem is not null order by started_at desc limit 1")"
  out=$(remote backup target here --yes); ran "that command writes it again: this host stored the newest one there" 0 $? "$out"; has "and says so" 'its mark was written again' "$out"
  has "then the copy that waited is stored" "good: .*_$(day_of 34 | tr -d -)-0330" "$(tick_at "$(day_of 34) 03:41")"; aged
  h "rm $HERE_DIR/.anser-backup; cd $HERE_DIR; g=\$(ls | tail -n 1); cp \$g/SEAL /tmp/seal; tr 0-9 1-90 < /tmp/seal > \$g/SEAL"
  out=$(remote backup target here --yes); ran "not when the newest one is another than the one stored" 1 $? "$out"
  is "no mark was written" "" "$(h "ls -A $HERE_DIR | grep anser-backup")"
  h "cd $HERE_DIR; cat /tmp/seal > \$(ls | tail -n 1)/SEAL; rm /tmp/seal"; remote backup target here --yes > /dev/null
}
target_clock() { # the clock of the host leaps two years ahead, and is put right
  local out
  h "touch -d '$(day_of 33)' anser/backups/anser_nightly_x.dump; sed -i '/\ttest\t/d' anser/backups/runs.tsv"
  tick_at '2029-06-01 03:30' > /dev/null; is "ahead: yesterday's dump is not half a year old" 1 "$(h 'ls anser/backups/anser_nightly_x.dump | wc -l')"
  has "put right: the next one is made" 'good: ' "$(tick_at "$(day_of 35) 03:30")"; aged
  is "the site knows nothing of a backup in two years" 0 "$(db "select count(*) from backup_runs where started_at > '2029-01-01'")"
  has "status only names it" '^ *- +a run is noted for 2029-06-01 03:30: the clock of this machine was wrong then' "$(remote status)"; hasnt "" 'FAIL +a run is noted' "$(remote status)"
  has "that date comes: a backup is made" 'good: ' "$(tick_at '2029-06-01 03:31')"
  h "sed -i '/\t18[0-9]*\t/d' anser/backups/runs.tsv; rm anser/backups/anser_nightly_x.dump; rm -f anser/backups/.leap"
  db "delete from backup_runs where started_at > '2029-01-01'" > /dev/null
}
target_journal() { # nothing can be written into it, as on a full disk
  local out from
  tick_at "$(day_of 36) 03:30" > /dev/null; from=$(dumps); h 'mkdir anser/backups/runs.tsv.part'
  out=$(tick_at "$(day_of 37) 03:30"); has "said" 'failed: no_room_here: .*runs\.tsv cannot be written' "$out"
  is "the site hears it all the same" "failed no_room_here" "$(db "select state || ' ' || problem from backup_runs order by started_at desc limit 1")"
  is "it is not begun anew every minute" "" "$(tick_at "$(day_of 37) 03:31"; tick_at "$(day_of 37) 03:45")"; is "nor is a dump made" "$from" "$(dumps)"
  has "status says it" 'FAIL +the journal of the backups could not be written at' "$(remote status)"
  h 'rmdir anser/backups/runs.tsv.part'; has "it can be written again: the next one" 'good: ' "$(tick_at "$(day_of 37) 04:01")"; aged
  hasnt "and status is content" 'journal of the backups could not' "$(remote status)"
}
restarts() { docker logs "$(cid db)" 2>&1 | grep -c 'reinitializing'; }
messages() { db 'select count(*) from messages'; }
target_killed() { # at each step. "late": it was stored and noted already
  local at n=0 out before tool words when late
  before=$(restarts); tick_at "$(day_of 40) 03:30" > /dev/null; aged
  for at in 'docker|exec .* pg_dump |before' 'docker|exec .* perl -e |before' 'docker|exec .* perl -e |after' 'rsync|--stats --link-dest|before' 'mv|[.]incoming [.]/0|before' \
    'mv|[.]incoming [.]/0|after' 'docker|run --rm --init|before|late' 'mv|[.]deleting-|after|late'; do
    n=$((n + 1)); use 30
    IFS='|' read -r tool words when late <<< "$at"
    # Only a trial restore that is due reaches that step.
    [[ $words != *--init* ]] || h "sed -i '/\ttest\t/d' anser/backups/runs.tsv"
    stop_at "$tool" "$words" "$when"; clock "$(day_of $((40 + n))) 03:30"
    tick > /dev/null & stopped
    root "pkill -9 -f 'backup[.]sh tick'; pkill -9 -f /tmp/shi[m]; pkill -9 -u deploy -x rsync"; wait $!; never
    is "killed at $tool $words, $when: every older one is whole" "" "$(broken)"
    if [ -n "$late" ]; then is "it is a good one" 'done' "$(newest_field 3)"
    else
      out=$(tick_at "$(day_of $((40 + n))) 03:31"; tick_at "$(day_of $((40 + n))) 04:02"); aged
      has "the next look makes it" 'good: ' "$out"
      has "the journal says what became of the killed one" 'interrupted|was cut off at .* and went on' "$(h 'tail -n 4 anser/backups/runs.tsv')"
    fi
    has "restored it has every message" 'every table came back' "$(remote backup test)"
  done
  use 10; tick_at "$(day_of 50) 03:30" > /dev/null; aged
  is "nothing is left beside them" "" "$(h "ls -A $HERE_DIR | grep -vE '^0|anser-backup$|^.incoming$'")"
  is "PostgreSQL never started anew" "$before" "$(restarts)"
  is "nothing is left in its container" "" "$(docker exec "$(cid db)" sh -c 'ls /tmp')"
}
target_stage() { # the copy on the host is spoiled in between
  local n=0 what f
  for what in 'printf x >> $(ls *.gz | head -n 3 | tail -n 1)' 'head -c 200 /dev/urandom > $(printf "%040d" 1).gz' 'rm $(ls *.gz | head -n 2 | tail -n 1)' 'cd ../..; head -c 300 stage.made > x; cat x > stage.made; rm x' 'rm ../SHA256SUMS'; do
    n=$((n + 1)); use 10; h "cd anser/backups/stage/db; $what"
    has "the copy here was spoiled ($what): the next backup is good" 'good: ' "$(tick_at "$(day_of $((55 + n))) 03:30")"
    aged; has "and comes back" 'every table came back' "$(remote backup test)"
  done
  is "all whole" "" "$(broken)"
}
target_spoiled() {
  local out f g only
  f=$(h "cd $HERE_DIR; find \$(ls -d 0* | tail -n 1)/db -name '*.gz' -links +4 -size +2k | head -n 1 | xargs basename")
  h "cd $HERE_DIR; f=\$(ls 0*/db/$f | head -n 1); printf 'XXXX' | dd of=\$f bs=1 seek=300 conv=notrunc status=none"
  g=$(broken | wc -w | tr -d ' ')
  use 10; out=$(tick_at "$(day_of 61) 03:30"); aged; has "one bad byte that several share: the run is good and says it" "good: .*damaged in 0.*, repaired" "$out"
  is "every older one is whole again" "" "$(broken)"; is "the page has the number" yes "$([ "$(newest_field 10)" -ge $((g - 1)) ] && echo yes)"
  # A piece that only older ones have.
  only=$(h "cd $HERE_DIR; n=\$(ls -d 0* | tail -n 1); for x in \$(ls \$(ls -d 0* | tail -n 3 | head -n 1)/db/*.gz | xargs -n 1 basename); do [ -e \$n/db/\$x ] || echo \$x; done | head -n 1")
  h "cd $HERE_DIR; f=\$(ls 0*/db/$only | head -n 1); printf 'XX' | dd of=\$f bs=1 seek=20 conv=notrunc status=none"
  use 10; out=$(tick_at "$(day_of 62) 03:30"); aged; has "a piece that only an older one has: named" "is damaged and does not count" "$out"
  has "the site is told" '"damaged": true' "$(db "select detail from ops_status where name = 'backup_host'")"
  has "status too" 'FAIL +0[0-9_-]* at here is damaged and cannot be repaired' "$(remote status)"
  g=$(broken | xargs -n 1 | tail -n 1)
  has "it is not restored" 'is damaged, or could not be read' "$(remote restore "$g" --yes)"
  for f in 63 64 65 66 67; do use 10; tick_at "$(day_of $f) 03:30" > /dev/null; aged; done
  is "it goes in its turn, and five whole ones stay" "5 " "$(generations | xargs -n 1 | grep -vc manual) $(broken)"
}
target_names() { # what somebody put there
  local out
  h "cd $HERE_DIR; mkdir 900000_20270101-000000; cp -r \$(ls -d 0* | tail -n 1) 900001_20270101-000001; ln -s /tmp 900002_20270101-000002; echo hi > notes.txt"
  use 10; out=$(tick_at "$(day_of 68) 03:30"); aged
  has "names that are not ours: the run goes on, and names each" '900000_20270101-000000 is not one of ours.*900001_20270101-000001 is not one of ours.*900002_20270101-000002 is not one of ours' "$out"
  is "none is touched" 4 "$(h "cd $HERE_DIR; ls -d 9* notes.txt | wc -l")"
  has "status names them" '900001_20270101-000001 at here is not one of ours and was left alone' "$(remote status)"
  h "cd $HERE_DIR; rm -r 9* notes.txt"
  # Another one under the newest name.
  h "cd $HERE_DIR; n=\$(ls | tail -n 1); mv \$n /tmp/kept; cp -r \$(ls | tail -n 1) \$n"
  out=$(remote restore "$(generations | xargs -n 1 | tail -n 1)" --yes); ran "an older one under the newest name: refused" 1 $? "$out"; has "and why" 'is not what its name says: .* was made at 2027' "$out"
  has "the trial refuses it too" 'is not what its name says' "$(remote backup test)"
  h "cd $HERE_DIR; n=\$(ls | tail -n 1); rm -r \$n; mv /tmp/kept \$n"
  # Emptied by somebody: on with the next number.
  out=$(generations | xargs -n 1 | tail -n 1); h "rm -r $HERE_DIR/0*"
  use 10; out=$(tick_at "$(day_of 69) 03:30"); aged; has "the folder was emptied: said, and the number goes on" "good: 0000[1-9][0-9]_.*; 0000[0-9]*_[0-9-]* is not there any more" "$out"
  has "status counts what is missing" 'missing at here, and nobody dropped them: [0-9]+ backups' "$(remote status)"
  # Changed between the copy and the check.
  use 10; stop_at rsync '--stats --link-dest' after; clock "$(day_of 70) 03:30"; tick > "$FAKE/said" & stopped; h ": > $HERE_DIR/.incoming/SEAL"; go_on; wait $!; never
  has "its seal was taken away before the check: no name" 'failed: not_whole' "$(cat "$FAKE/said")"
  always sha256sum '^-c' 'exit 137'; clock "$(day_of 70) 04:02"; has "a check that is killed is no check" 'failed: ' "$(tick)"; never
  tick_at "$(day_of 70) 04:33" > /dev/null; is "then a good one" 'done' "$(newest_field 3)"
}
target_trial() { # does it really come back? When not, nothing old goes
  local i out had
  had=$(h "grep -c '	test	' anser/backups/runs.tsv")
  use 5; tick_at "$(day_of 80) 03:30" > /dev/null; aged; use 5; out=$(tick_at "$(day_of 81) 03:30"); aged
  hasnt "no trial restore in the night after one" 'trial restore' "$out"
  out=$(for i in 82 83 84 85 86 87 88; do tick_at "$(day_of $i) 03:30"; aged; done); is "one in a week" 1 "$(grep -c 'trial restore of .*passed' <<< "$out")"
  h "sed -i '/\ttest\t/d' anser/backups/runs.tsv"
  always docker 'run --rm --init' 'cat > /dev/null; echo "messages: 1 rows, 2 expected" >&2; exit 3'
  out=$(tick_at "$(day_of 89) 03:30"); aged; has "one that does not come back: the backup is there, and it is said" 'trial restore of 0.*: test_failed: messages: 1 rows, 2 expected' "$out"; has "" 'good: .*nothing old is dropped until a trial restore passes' "$out"
  has "status says it" 'FAIL +the trial restore of .* did not pass: test_failed: messages: 1 rows, 2 expected\. Nothing old is dropped until one passes' "$(remote status)"
  for i in 90 91 92; do tick_at "$(day_of $i) 03:30" > /dev/null; aged; done; is "and nothing old goes" 9 "$(generations | xargs -n 1 | grep -vc manual)"
  always docker 'run --rm --init' 'cat > /dev/null; echo "could not run: no room" >&2; exit 4'
  has "one that could not run is no failed one" 'test_not_run: could not run: no room' "$(tick_at "$(day_of 93) 03:30")"; aged
  # An administrator changes the software meanwhile.
  never; h "sed -i '/\ttest\t/d' anser/backups/runs.tsv"; stop_at docker 'run --rm --init' after; clock "$(day_of 94) 03:30"; tick > "$FAKE/said" & stopped
  out=$(remote up); has "'up' while a trial restore is at work" 'web: running \(healthy\)' "$out"; go_on; wait $!; never; aged
  has "the run is good" 'good: ' "$(cat "$FAKE/said")"; is "then the old ones go" 5 "$(generations | xargs -n 1 | grep -vc manual)"
  is "no container of it is left" "" "$(docker ps -a --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | grep -v -- '-1$')"
}
target_room() {
  local out before
  before=$(dumps); use 5
  always df 'backups$' 'printf "x 1 1 4000000 1%% /\n"; exit 0'
  out=$(tick_at "$(day_of 95) 03:30"); has "no room on this host: no dump is begun" 'failed: no_room_here: .*free, .*needed' "$out"; is "none was" "$before" "$(dumps)"
  has "status says it" 'FAIL +too little room here for the next backup\. the disk of' "$(h 'PATH=/tmp/shim:$PATH bash anser/current/deploy/backup.sh status')"
  h "sed -i '/\ttest\t/d' anser/backups/runs.tsv"
  always df 'backups$' "printf 'x 1 1 $((5 * 1048576 + $(db 'select pg_database_size(current_database())') / 512)) 1%% /\n'; exit 0"
  out=$(tick_at "$(day_of 95) 04:02"); aged; has "room for the backup and not for a second database: the backup is good" 'good: ' "$out"; has "and the trial could not run" 'test_not_run: no room for a second database' "$out"
  never; tick_at "$(day_of 96) 03:30" > /dev/null; aged
}
target_links() {
  local out i
  h 'mkdir -p other-place'
  out=$(remote backup target beside "$HHOME/other-place/b" --yes); has "a folder beside it: the same disk" '- +on the disk of the database: no help' "$out"
  out=$(remote backup target twice "$HHOME/other-place/b" --yes); ran "the same folder under another name: it is ours" 0 $? "$out"
  setting "target = 'here'"; tick_at "$(day_of 97) 03:30" > /dev/null; aged
  out=$(remote backup target inside "$HHOME/anser/x" --yes); ran "a folder of the hub itself: refused" 1 $? "$out"
  out=$(remote backup target full "$HHOME/other-project" --yes); ran "a folder with somebody's files: refused" 1 $? "$out"; has "and why" 'is not empty and is none of ours' "$out"
  h 'mkdir other-place/theirs; echo another-hub > other-place/theirs/.anser-backup'
  has "another hub's folder: refused" 'has the backups of another hub\. To restore from them: add --adopt' "$(remote backup target theirs "$HHOME/other-place/theirs" --yes)"
  is "nothing was written there" another-hub "$(h 'cat other-place/theirs/.anser-backup; ls -A other-place/theirs | grep -v backup')"
  has "a name that would not do" "small letters, digits and -" "$(remote backup target '../x' /tmp/x --yes)"
  has "a folder's name that would not do" 'letters, digits' "$(remote backup target x '/tmp/a b' --yes)"
  has "in use: not forgotten" 'is in use\. Choose another one' "$(remote backup target here --remove; setting "target = 'twice'"; remote backup target twice --remove)"
  setting "target = 'here'"; for i in beside twice; do remote backup target $i --remove > /dev/null; done
  is "forgotten: its backups stay" ".anser-backup" "$(h 'ls -A other-place/b | grep -v ^0')"
  remote backup target beside "$HHOME/other-place/c" --yes > /dev/null; aged
  is "another folder under a name from before: what lay in the first one is not missing" 0 "$(db "select t ->> 'missing' from ops_status, jsonb_array_elements(detail -> 'targets') t where name = 'backup_host' and t ->> 'name' = 'beside'")"
  setting "target = 'here'"; remote backup target beside --remove > /dev/null; h 'rm -r other-place'
}
target_locks() {
  local out from holder
  h "exec 9>> anser/.lock; flock 9; echo held > /tmp/held; sleep 6" & holder=$!; for i in $(seq 50); do h '[ -e /tmp/held ]' && break; sleep 0.1; done
  is "another command is changing things: no run, and no word" "" "$(tick_at "$(day_of 100) 03:30")"; wait $holder; h 'rm /tmp/held'
  has "the next minute it runs" 'good: ' "$(tick_at "$(day_of 100) 03:31")"; aged
  use 5; stop_at rsync '--stats --link-dest' before; clock "$(day_of 101) 03:30"; tick > "$FAKE/said" & stopped
  has "one by hand beside it: refused, with who is at work" 'A backup is at work on this host: .backup, by the scheduler. of deploy, started' "$(remote backup)"
  db "update ops_status set at = now() - interval '1 hour' where name = 'backup_host'" > /dev/null
  is "another look: silent" "" "$(tick)"
  is "but it tells the site that the host is there" t "$(db "select at > now() - interval '1 minute' and detail ->> 'next' > '$(day_of 102)' from ops_status where name = 'backup_host'")"
  from=$SECONDS; out=$(remote restore newest --from here --yes); ran "a restore while a run hangs" 0 $? "$out"; wait $!; never
  is "it waited for a minute, then ended that run" yes "$([ $((SECONDS - from)) -ge 58 ] && [ $((SECONDS - from)) -le 110 ] && echo yes || echo $((SECONDS - from)))"
  has "the journal says so" "scheduled	interrupted" "$(h 'tail -n 3 anser/backups/runs.tsv')"
  tick_at "$(day_of 101) 04:01" > /dev/null; aged; is "the older ones are whole" "" "$(broken)"
}
target_restore() {
  local out g had count said
  setting "keep = 9, every = 'week', weekday = 3"; use 40; tick_at "$(day_of 102) 03:30" > /dev/null; remote backup > /dev/null; aged; g=$(generations | xargs -n 1 | tail -n 1); had=$(messages)
  use 40; setting "keep = 7, asked_at = now()"
  out=$(remote restore "$g" --yes); ran "restore of a backup" 0 $? "$out"
  has "what it is stands there first" "$g at here: made $(day_of 102)" "$(head -n 1 <<< "$out")"; has "and that it is ours" 'It is as this hub stored it' "$out"
  is "the messages of that moment are back" "$had" "$(messages)"
  has "the settings of this host stay, a request is gone" '7\|week\|' "$(db 'select keep, every, asked_at from backup_settings')"; has "said" 'The backup settings of this host stay as they were' "$out"
  is "the site has this host's runs" "$(h 'wc -l < anser/backups/runs.tsv')" "$(db 'select count(*) from backup_runs')"
  is "a copy of before is kept" 1 "$(h 'ls anser/backups/anser_restore_*.dump' | tail -n 1 | wc -l | tr -d ' ')"
  is "nothing of it stays on the host" "" "$(h 'ls -d anser/backups/restore anser/backups/restore.name 2>/dev/null'; docker exec "$(cid db)" sh -c 'ls /tmp')"
  use 40; count=$(messages); remote restore newest --yes > /dev/null; is "'newest'" "$had" "$(messages)"
  # A folder of the time when the hub was called Yanshu: the mark has that name, and the seal is one over it.
  g=$(generations | cut -d ' ' -f 1); h "mkdir old-place; cp -a $HERE_DIR/$g old-place/; cp $HERE_DIR/.anser-backup old-place/.yanshu-backup; chmod u+w old-place/$g old-place/$g/SEAL"
  h "{ echo yanshu backup 1; cat old-place/$g/SHA256SUMS; } | openssl dgst -sha256 -hmac \"\$(sed -n 's/^ANSER_KEY_SECRET=//p' anser/.env)\" | sed 's/.* //' > old-place/$g/SEAL"; i=$(h 'ls -lR old-place | cksum')
  out=$(remote backup target old "$HHOME/old-place" --adopt --yes); ran "a folder of the old name is attached for restoring" 0 $? "$out"; has "known as ours" "this hub's own, of the time before its new name" "$out"
  out=$(remote restore "$g" --from old --yes); ran "a backup out of it is restored" 0 $? "$out"; has "its seal is right" 'Its seal is right' "$out"
  is "nothing was changed in the old folder" "$i" "$(h 'ls -lR old-place | cksum')"; remote backup target old --remove > /dev/null; h 'rm -r old-place'
  # The copy that waits on the host.
  use 40; count=$(messages); h "chmod 500 $HERE_DIR"; remote backup > /dev/null; h "chmod 700 $HERE_DIR"; use 40
  out=$(remote restore stage --yes); ran "'stage': the copy on this host that is not stored yet" 0 $? "$out"; is "with its messages" "$count" "$(messages)"
  setting "keep = 5, every = 'day'"
  # A dump of the version before: no such tables in it.
  docker exec "$(cid db)" sh -c 'createdb -U anser -T template0 bare; pg_dump -U anser -Fc -T "backup_*" -T ops_status anser | pg_restore -U anser -d bare --no-owner; pg_dump -U anser -Fc bare; dropdb -U anser bare' > "$FAKE/bare.dump"
  out=$(remote restore "$FAKE/bare.dump" --yes); ran "a dump from before these backups, on this machine" 0 $? "$out"; is "loaded" "$count" "$(messages)"
  tables_only; tick > /dev/null
  is "the tables come with the site's next start, and then the settings of this host" "5 day here" "$(db 'select keep, every, target from backup_settings' | tr '|' ' ')"
  is "and its runs" "$(h 'wc -l < anser/backups/runs.tsv')" "$(db 'select count(*) from backup_runs')"
  # The database is lost: its container starts again and again.
  mkdir -p "$WORK/back-copy"; remote pull "$WORK/back-copy" > /dev/null
  docker stop "$(cid db)" >/dev/null; docker run --rm -u 0 -v "${P}_db:/v" --entrypoint sh "$P-web:$(newest)" -c ': > /v/18/docker/global/pg_control'; docker start "$(cid db)" >/dev/null
  out=$(remote restore "$WORK/back-copy"/0* --yes); is "restore cannot use a database that does not start" 1 $?; has "and names the way out" 'restore --fresh' "$out"
  out=$(remote restore "$WORK/back-copy"/0* --fresh --yes); ran "--fresh, with a backup from this machine" 0 $? "$out"; has "the seal is known without a database" 'Its seal is right' "$out"
  out=$(remote restore newest --fresh --yes); ran "and with one from the host" 0 $? "$out"; is "with the messages of the newest: that copy was stored meanwhile" "$count" "$(messages)"
  has "the settings of this host" '^5\|day' "$(db 'select keep, every from backup_settings')"
  tick_at "$(day_of 104) 03:30" > /dev/null; aged; has "the backups go on" 'done' "$(newest_field 3)"
  out=$(remote restore 000999_20200101-000000 --yes); ran "one that is not there" 1 $? "$out"; has "says so" 'there is no 000999_20200101-000000 at here' "$out"
  is "the site runs all the while" "running healthy" "$(status_of backend)"
}
tables_only() { sed '/^CREATE TABLE users/d' "$TESTS_DIR/backup/tables.sql" | docker exec -i "$(cid db)" psql -qX -v ON_ERROR_STOP=1 -U anser -d anser; } # as a migration does
target_by_hand() { # RESTORE.txt, its lines as they stand, without anything of ours
  local old new out
  use 30; tick_at "$(day_of 105) 03:30" > /dev/null; aged; use 30; tick_at "$(day_of 106) 03:30" > /dev/null; aged
  new=$(generations | xargs -n 1 | tail -n 1) old=$(generations | xargs -n 1 | tail -n 2 | head -n 1)
  h "tar -cf - -C $HERE_DIR $old $new" | docker exec -i -u postgres "$(cid db)" sh -c 'mkdir /tmp/hand; tar -xf - -C /tmp/hand; mkdir /tmp/dump; echo wrong > /tmp/dump/toc.dat'
  paste_it() { docker exec -u postgres -e PGUSER=anser "$(cid db)" sh -c "cd /tmp/hand/$1; sed -n '/^(\$/,/^)\$/p' RESTORE.txt > /tmp/lines; $2 /tmp/lines 2>&1"; }
  hand_count() { docker exec "$(cid db)" psql -U anser -Atc 'select count(*) from messages' anser_restored; }
  docker exec "$(cid db)" createdb -U anser -T template0 anser_restored
  has "the name is taken: it stops" 'already exists' "$(paste_it "$old" bash | tee "$FAKE/said")"; hasnt "without RESTORED" RESTORED "$(cat "$FAKE/said")"
  docker exec "$(cid db)" dropdb -U anser anser_restored
  has "then the newest: RESTORED" "RESTORED: $(messages) messages, the newest of 20" "$(paste_it "$new" bash)"; is "it is the newest one" "$(messages)" "$(hand_count)"
  docker exec "$(cid db)" dropdb -U anser anser_restored
  has "the older one with sh" "RESTORED: $(($(messages) - 30)) messages" "$(paste_it "$old" sh)"; docker exec "$(cid db)" dropdb -U anser anser_restored
  docker exec -u postgres "$(cid db)" sh -c "printf x >> \$(ls /tmp/hand/$new/db/*.gz | head -n 1)"
  out=$(paste_it "$new" bash); hasnt "a spoiled file: no GOOD, and nothing after it" 'GOOD|RESTORED' "$out"
  docker exec "$(cid db)" rm -rf /tmp/hand /tmp/dump /tmp/lines
  # On a machine that never had a hub: PostgreSQL as it comes, no account anser.
  docker run -d --init --name "$P-fresh" --network none -e POSTGRES_PASSWORD=x "$(pins | grep '^postgres:')" > /dev/null
  for _ in $(seq 100); do docker exec "$P-fresh" pg_isready -q -h 127.0.0.1 && break; sleep 0.3; done
  h "tar -cf - -C $HERE_DIR $new" | docker exec -i -u postgres "$P-fresh" sh -c 'mkdir /tmp/hand; tar -xf - -C /tmp/hand'
  has "a new PostgreSQL 18, as its own account" "RESTORED: $(messages) messages" "$(docker exec -u postgres -w "/tmp/hand/$new" "$P-fresh" sh -c "sed -n '/^(\$/,/^)\$/p' RESTORE.txt | bash 2>&1")"
  docker rm -fv "$P-fresh" > /dev/null
}
newest_field() { h 'grep -v "	test	" anser/backups/runs.tsv | tail -n 1' | cut -f "$1"; } # of the newest run that is no trial

# "code" and its gate (doc/architecture.md, section 14). Needs no container but the host.
gate() {
  local out id id2 tree dirty before brand sum png=frontend/src/assets/picture.png pointer='version https://git-lfs.github.com/spec/v1' rel=anser/releases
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
  has "check: the backup job will be cron's, and nothing is asked of the administrator" "- +the backup job comes with 'setup' \\(cron\\)" "$out"
  hasnt "check: no word about lingering" 'linger' "$out"
  # A user whom the administrator has not let use Docker yet; and a host that lacks a tool.
  root 'gpasswd -d deploy docker >/dev/null; mv /usr/bin/rsync /usr/bin/rsync.away'
  out=$(remote check); is "check fails on a host that lacks a tool" 1 $?; has "and names it" 'FAIL +missing on this host: rsync' "$out"
  root 'mv /usr/bin/rsync.away /usr/bin/rsync'
  out=$(remote check); is "check fails for a user who may not use Docker" 1 $?
  has "with the command for the administrator" 'FAIL +deploy may not use Docker\. The administrator, once: sudo usermod -aG docker deploy' "$out"
  has "and says what it could not look at" '\? +Docker could not be asked' "$out"
  out=$(remote setup http://anser.example.com admin@example.com); is "setup stops there too" 1 $?; has "and says why" 'Docker does not answer deploy' "$out"
  root 'usermod -aG docker deploy'; h 'rm -r anser'; outside > "$FAKE/outside.before"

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
  is "none of this reached the host" "" "$(h 'ls -d anser 2>/dev/null')"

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
  has "dry run lists the files" "^  $png\$" "$out"; has "and the place they go to" 'anser/releases/.incoming/' "$out"
  is "dry run connected to nothing" "" "$(h 'ls -d anser 2>/dev/null')"
  # A folder with our name that is something else: left alone.
  h 'mkdir anser && echo "another project" > anser/README.md'
  out=$(remote code); is "a folder ~/anser that is not ours: refused" 1 $?; has "it says so" 'anser exists and is something else' "$out"
  out=$(remote setup http://anser.example.com admin@example.com); is "by setup too" 1 $?
  is "and it is as it was" "another project 755" "$(h 'cat anser/README.md; stat -c %a anser; ls -A anser | wc -l' | xargs | sed 's/ 1$//')"
  h 'rm -r anser'
  out=$(remote code); ran "4. a passed result of exactly these files: code" 0 $? "$out"
  has "it names the test" "Commit $id; its backend API test: api_test/20260105T000000Z_$id\$" "$out"
  is "the release is named by its commit" "$id" "$(releases | xargs)"
  is "and knows it, and its test" "$id api_test/20260105T000000Z_$id" "$(h "cat $rel/$id/VERSION $rel/$id/API_TEST" | xargs)"
  is "the folder is closed to the other users of the host" 700 "$(h 'stat -c %a anser')"

  # Git LFS: the commit holds a pointer, the release the picture.
  is "the commit holds Git LFS's pointer" "$pointer" "$(git -C "$SRC" cat-file -p "HEAD:$png" | head -n 1)"
  is "the release holds the picture itself" "$sum" "$(h "sha256sum < $rel/$id/$png")"
  is "which is a PNG" PNG "$(h "head -c 4 $rel/$id/$png | tail -c 3")"
  is "only what is committed, without docs and test evidence" "" "$(h "cd $rel/$id && find . \\( -name .env -o -name node_modules -o -name .venv -o -name '*.pem' -o -name doc -o -name api_test -o -name .git -o -name '.git?*' \\) -print" | tr '\n' ' ')"
  is "what the host builds from is there" "yes yes yes yes yes yes yes" "$(h "cd $rel/$id && for f in docker-compose.yml .env.example deploy/host.sh backend/Dockerfile launcher/pack.sh LICENSE .dockerignore; do [ -f \$f ] && echo yes || echo no; done" | xargs)"

  # The logo of the installation: not in git, part of what was tested, and in the release beside what images are built from.
  own_logo "$SRC"; brand=$(snap brand)
  is "a logo of its own leaves version and snapshot as they are, and has an id" "version=$id snapshot=$tree head=$tree brand=$brand" "$(snap | xargs)"
  has "which is one" '^[0-9a-f]{40}$' "$brand"
  is "found without being named, also from a worktree" "$SRC/private/brand $SRC/private/brand" "$(env -u ANSER_PRIVATE_DIR "$SRC/deploy/private.sh" brand) $(
    git -C "$SRC" worktree add -q "$WORK/gate-tree" 2>/dev/null; env -u ANSER_PRIVATE_DIR "$WORK/gate-tree/deploy/private.sh" brand; git -C "$SRC" worktree remove "$WORK/gate-tree")"
  git -C "$SRC" config anser.private "$SRC/moved"
  out=$(env -u ANSER_PRIVATE_DIR "$SRC/deploy/snapshot.sh" 2>&1); is "a folder that has to be there and is not: an error, not the product's mark" 1 $?; has "it says so" 'moved is not there, but git config anser.private names it' "$out"
  git -C "$SRC" config --unset anser.private
  out=$(remote code); is "tested with another logo: refused" 1 $?; has "it says so" 'ran with another logo than the one in private/brand' "$out"
  runner_result "$SRC" 20260105T010000Z 0
  is "the runner's result names the logo" "$brand" "$(jq -r .brand "$SRC/api_test/20260105T010000Z_$id/result.json")"
  out=$(remote code); ran "tested with this one: code" 0 $? "$out"
  is "the same commit with this logo is a release of its own" "$id $id-${brand:0:7}" "$(releases | xargs)"
  is "which holds the logo beside what images are built from, for nginx to read" "./brand.json 644 ./logo.png 644" "$(h "cd $rel/$id-${brand:0:7}/brand && find . -type f -exec stat -c '%n %a' {} + | sort" | xargs)"
  is "and nowhere else" "$(shasum -a 256 < "$SRC/private/brand/logo.png")" "$(h "find $rel/$id-${brand:0:7} -type f -exec sha256sum {} + | sort | uniq -w 64 -d; sha256sum < $rel/$id-${brand:0:7}/brand/logo.png")"
  # An installation that has to show its logo gets no version without one.
  echo 'ANSER_LOGO=required' > "$SRC/private/deploy.env"; is "a logo that has to be there and is: as before" "$brand" "$(snap brand)"
  mv "$SRC/private/brand" "$SRC/private/away"; out=$(remote code); is "one that has to be there and is not: refused" 1 $?; has "it says who wants it" 'says ANSER_LOGO=required' "$out"
  mkdir "$SRC/private/brand"; echo '{}' > "$SRC/private/brand/brand.json"; out=$(remote code); is "a folder that names none: refused as well" 1 $?
  rm -r "$SRC/private/brand"; mv "$SRC/private/away" "$SRC/private/brand"; sed 's/logo.png/Logo.png/' "$SRC/private/brand/brand.json" > "$WORK/gate-brand"
  cp "$SRC/private/brand/brand.json" "$WORK/gate-brand-right"; cp "$WORK/gate-brand" "$SRC/private/brand/brand.json"
  out=$(remote code); is "a name in other letters than the file's: refused, also on a Mac" 1 $?; has "it names it" 'names Logo.png, which is not beside it' "$out"
  cp "$WORK/gate-brand-right" "$SRC/private/brand/brand.json"
  # The host's name out of that file, as it stands there.
  echo 'ANSER_DEPLOY_HOST="some-host" # ours' > "$SRC/private/deploy.env"
  out=$(env -u ANSER_DEPLOY_HOST "$SRC/deploy/remote.sh" -n status 2>&1); is "a host's name with quotes around it: refused" 1 $?; has "it says how to write it" 'nothing around or behind it' "$out"
  echo 'ANSER_DEPLOY_HOST=me@some-host' > "$SRC/private/deploy.env"; out=$(env -u ANSER_DEPLOY_HOST "$SRC/deploy/remote.sh" -n status 2>&1); has "a plain one is taken" ' me@some-host ' "$out"; rm "$SRC/private/deploy.env"
  picture "$SRC/private/brand/logo.png"
  out=$(remote code); is "the logo changed since the test: refused" 1 $?
  h "rm -r $rel/$id-${brand:0:7}"; rm -r "$SRC/private" "$SRC/api_test/20260105T010000Z_$id"; ANSER_PRIVATE_DIR=''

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
    is "brings the same files" "$(cd "$SRC" && git ls-files backend frontend launcher deploy docker-compose.yml .env.example LICENSE .dockerignore ':(exclude,glob)*/doc/**' | wc -l | tr -d ' ')" "$(h "find $rel/$id2 -type f ! -name VERSION ! -name API_TEST ! -name ARRIVED | wc -l")"
    rm "$SHIMS/rsync"
  fi

  # Another name for the project, when anser is taken on the host: one more word for setup.
  out=$(remote setup http://anser.example.com admin@example.com "$P"); ran "setup with a project name" 0 $? "$out"
  is "writes it into .env" "COMPOSE_PROJECT_NAME=$P" "$(h 'grep "^COMPOSE_PROJECT_NAME=" anser/.env')"
  has "check: the line is in the crontab, and cron runs as a service of the system" 'ok +the backup job: a line in the crontab of deploy, every minute' "$(remote check)"
  out=$(remote setup --remove-job); is "a crontab that held our line only is gone again" "no crontab for deploy" "$(h 'crontab -l 2>&1')"
  untouched quiet
}

host() {
  # shellcheck disable=SC2016
  local out before sum env=anser/.env id i cron arch other ours=
  # This account has settings of Compose for another project, as a line "export COMPOSE_FILE=..." in ~/.bashrc gives
  # every command over SSH: that project's file (it has a service "db" too), its name, a profile, another processor.
  # With them obeyed, "up" replaced our database container with that project's service. The whole group runs so.
  ACCOUNT_ENV='COMPOSE_FILE=@HOME@/other-project/compose.yml COMPOSE_PROJECT_NAME=other-project COMPOSE_PROFILES=tunnel DOCKER_DEFAULT_PLATFORM=linux/s390x DOCKER_HOST=unix:///run/docker.sock' \
    linux_host host cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/host-src" || return
  arch=$(docker version --format '{{.Server.Arch}}'); if [ "$arch" = arm64 ]; then other=amd64; else other=arm64; fi
  stub_source "$SRC"
  trap 'clean $P' EXIT
  # Jobs of this user that are none of ours; one of them even has our name in it.
  h 'printf "%s\n" "# jobs of this user" "MAILTO=\"\"" "15 4 * * 1 /usr/bin/true # anser-old: weekly" | crontab -'
  cron=$(h 'crontab -l'); outside > "$FAKE/outside.before"

  out=$(remote); is "without a command: the list of them" 2 $?
  for i in check setup code people up rollback restart stop status logs backup restore pull; do has "usage: $i" "^  $i" "$out"; done
  out=$(remote -n up); has "dry run prints, with the host of ANSER_DEPLOY_HOST" '^\+ ssh .* pretended .bash -s -- up' "$out"
  has "a silent stretch does not look idle to a jump host" '^\+ ssh .*ServerAliveInterval=15 .* pretended ' "$out"
  mkdir "$SRC/private"; echo 'ANSER_DEPLOY_HOST=elsewhere' > "$SRC/private/deploy.env"
  out=$(ANSER_DEPLOY_HOST='' ANSER_PRIVATE_DIR=$SRC/private remote -n up); has "without it, with the host of private/deploy.env" '^\+ ssh .* elsewhere .bash -s -- up' "$out"
  rm -r "$SRC/private"
  out=$(ANSER_DEPLOY_HOST='' remote up); is "without either: refused" 1 $?; has "and says where to name it" 'Which host\? .*private/deploy\.env' "$out"
  out=$(ANSER_DEPLOY_HOST='' remote -n up); has "but a dry run shows a place for it" '^\+ ssh .* <host> .bash -s -- up' "$out"
  out=$(remote -n restore some.dump); has "dry run of restore does not ask" 'restore some.dump' "$out"
  out=$(remote -n rollback); has "dry run of rollback does not ask" 'rollback --yes' "$out"
  out=$(remote -n code); has "dry run lists files" 'frontend/nginx.conf' "$out"; has "and the place they go to" 'anser/releases/.incoming/' "$out"
  is "dry run connected to nothing" "" "$(root 'cat /var/log/docker-commands.log'; h 'ls -d anser 2>/dev/null')"

  # A host on which nothing of ours exists yet.
  out=$(remote check); ran "check passes on a good host" 0 $? "$out"
  has "check: the system" 'ok +Linux on (aarch64|x86_64), Ubuntu 2[46]\.04.*, bash 5' "$out"; has "check: its tools" 'ok +the GNU tools the scripts use are here' "$out"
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
  has "check: the backup job is still to come, by cron" "- +the backup job comes with 'setup' \\(cron\\)" "$out"
  has "check: what a shell cannot see: a passphrase when the machine starts" '\? +not visible from a shell: whether the machine asks for a passphrase when it starts' "$out"
  has "check: and its return after a power cut" '\? +not visible from a shell: whether the machine switches itself on again after a power cut' "$out"
  has "check: since when the machine runs" '- +the machine runs since 20[0-9-]+ [0-9:]+$' "$out"
  has "check: no containers yet" "- +no containers yet: run 'up'" "$out"; has "check: no settings yet" "- +no .env yet: run 'setup'" "$out"
  for i in COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES DOCKER_DEFAULT_PLATFORM; do
    has "check: $i of the account's environment is named, and not obeyed" "- +$i is set in the environment of deploy \\(for another project\\?\\): our commands do not obey it" "$out"
  done
  has "check: which Docker is asked stays the account's choice, and the backup job's difference is named" '\? +DOCKER_HOST is set in the environment of deploy: these commands ask the Docker it names\. The backup job is started without it' "$out"
  is "check writes nothing, in the home folder or elsewhere" "" "$(outside | diff "$FAKE/outside.before" -; h 'ls -d anser 2>/dev/null')"

  # Things on the shared host that have our names and are not ours: found before anything is made.
  docker volume create "${P}_db" >/dev/null
  docker run -d --name "$P-web-1" alpine:3.25.1 sleep 600 >/dev/null
  docker run -d --name "$NB-same-host" --label "com.docker.compose.project=$P" --label com.docker.compose.service=worker \
    --label com.docker.compose.project.working_dir=/srv/other alpine:3.25.1 sleep 600 >/dev/null
  printf 'FROM alpine:3.25.1\nRUN echo theirs > /made\n' | docker build -q -t "$P-backend:theirs" - >/dev/null
  theirs() { docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}' "$P-web-1" "$NB-same-host" 2>&1; docker image inspect -f '{{.Id}}' "$P-backend:theirs" 2>&1; }
  before=$(theirs)
  out=$(remote setup http://anser.example.com admin@example.com); is "setup makes no settings beside a volume that has the database's name" 1 $?
  has "and offers another name for the project" 'Then give another project name: setup http://anser.example.com admin@example.com <name>' "$out"
  out=$(remote check); is "check fails when names of ours are taken" 1 $?
  has "check: a volume with the database's name" "the volume ${P}_db exists and was not made by a Compose project $P" "$out"
  has "check: a container with a name ours would get" "the container $P-web-1 is not of this project, and has a name that ours would get" "$out"
  has "check: another Compose project of the same name" "the container $NB-same-host belongs to another Compose project that is also named $P \\(started from /srv/other\\)" "$out"
  has "check: an image under our name" "the image $P-backend:theirs was not built by a Compose project $P" "$out"
  has "check: and what follows" "FAIL +these have names or addresses of the project $P. 'up' refuses" "$out"
  docker volume rm "${P}_db" >/dev/null

  out=$(remote setup); is "setup needs address and admin" 1 $?
  out=$(remote setup "https://anser.example.com/" admin@example.com); is "setup refuses a trailing slash" 1 $?
  out=$(remote setup http://anser.example.com admin@example.com); ran "setup" 0 $? "$out"
  is ".env, the folder and the dumps are closed to other users; secrets open to the user's group only" "600 700 700 750" "$(h "stat -c %a $env anser anser/backups anser/secrets" | xargs)"
  is "random secrets" 2 "$(h "grep -cE '^(POSTGRES_PASSWORD|ANSER_KEY_SECRET)=[0-9a-f]{48,64}\$' $env")"
  hasnt "secrets are not shown" "$(h "sed -n 's/^ANSER_KEY_SECRET=//p' $env")" "$out"
  has "setup says how the backup is started" 'Backup job \(every minute it looks whether a backup is due\): one line in the crontab of deploy' "$out"
  ours=$(h 'crontab -l' | tail -n 1); has "every minute it looks" '^\* \* \* \* \* .*backup\.sh"? tick .*# anser: backup$' "$ours"
  has "and that names are taken" "NOTE: these on this host have names or addresses of the project $P" "$out"
  is "the crontab has our line, and every other line as it was" "$cron
$ours" "$(h 'crontab -l')"
  sum=$(h "sha256sum $env"); out=$(remote setup https://other.example.com x@example.com)
  is "setup keeps an existing .env" "$sum" "$(h "sha256sum $env")"
  is "and our line is there once" 1 "$(h 'crontab -l' | grep -c '# anser: backup$')"
  out=$(remote setup --remove-job); ran "setup --remove-job" 0 $? "$out"
  is "takes our line out and leaves every other" "$cron" "$(h 'crontab -l')"
  henv NET_PREFIX=10.213.82 "COMPOSE_PROJECT_NAME=$P" ANSER_AUTH_MICROSOFT_TENANT_ID=00000000-0000-4000-8000-000000000002 \
    ANSER_AUTH_MICROSOFT_CLIENT_ID=00000000-0000-4000-8000-000000000001 ANSER_AUTH_MICROSOFT_CLIENT_SECRET=not-a-secret
  # Addresses that another network has.
  docker network create --subnet 10.213.82.64/26 "${NB}_overlap-host" >/dev/null
  out=$(remote check); is "check fails without the job and when another network has our addresses" 1 $?
  has "check: the job is missing" "FAIL +the backup job is not installed: run 'setup'" "$out"
  has "check: it names the network and the setting" "the Docker network ${NB}_overlap-host has the addresses 10\\.213\\.82\\.64/26; ours would be 10\\.213\\.82\\.0/24\\. Put three other numbers into NET_PREFIX" "$out"
  out=$(remote setup); is "setup puts it back" "$cron
$ours" "$(h 'crontab -l')"

  out=$(remote code); ran "code" 0 $? "$out"
  id=$(newest); is "a release is named by its commit" "$(git -C "$SRC" rev-parse --short HEAD)" "$id"
  has "code says what is next" "Release $id is on the host" "$out"
  is "the release knows its id" "$id" "$(h "cat anser/releases/$id/VERSION")"
  out=$(remote code); has "the same commit makes no second release" 'Nothing new' "$out"; is "still one" "$id" "$(releases | xargs)"

  # "up" beside those things: nothing is built, started or removed.
  out=$(remote up); is "up refuses while names or addresses of ours are taken" 1 $?
  has "it lists them" "the container $NB-same-host belongs to another Compose project" "$out"; has "the network too" "the Docker network ${NB}_overlap-host" "$out"
  has "and says the way out" 'COMPOSE_PROJECT_NAME=<name>' "$out"; hasnt "nothing was built" 'Building|Built' "$out"
  out=$(remote status); is "and so does status, which would read the wrong containers" 1 $?
  is "nothing of ours was made: no container, network, volume or image" "" "$(docker ps -aq --filter "label=com.docker.compose.project.working_dir=$HHOME/anser/releases/$id"
    docker network ls --format '{{.Name}}' | grep "^${P}_"; docker volume ls -q | grep "^${P}_"; docker images -q "$P-web")"
  is "and theirs are as they were" "$before" "$(theirs)"
  docker rm -f "$P-web-1" "$NB-same-host" >/dev/null; docker rmi "$P-backend:theirs" >/dev/null; docker network rm "${NB}_overlap-host" >/dev/null

  out=$(remote up); ran "up" 0 $? "$out"
  has "up: version" "ok +$id\$" "$out"; has "up: healthy, and since when" 'ok +backend: running \(healthy\), since 20' "$out"; has "up: MCP" 'ok +MCP endpoint' "$out"
  has "up: public agents" 'ok +wake check' "$out"; has "up: file links" 'ok +file links' "$out"; has "up: no tunnel yet" 'tunnel: no TUNNEL_TOKEN' "$out"
  has "up: sign-in" 'ok +sign-in with Microsoft' "$out"; hasnt "nothing about Google, which is not set" 'Google' "$out"; has "up: no backup yet" "- +no backup yet; the first one comes within two minutes after 'up'" "$out"
  has "status asks from inside Docker" '^Inside Docker' "$out"; has "status: room for Docker's data" 'ok +[0-9]+ GB free for Docker.s data' "$out"
  has "status: age of the images that come from elsewhere" 'ok +db image: [0-9]+ days old' "$out"
  has "status: the secret's end date is not known" '- +the end date of the sign-in secret is unknown' "$out"
  has "status: the backup job" 'ok +the backup job: a line in the crontab of deploy, every minute' "$out"
  has "status: the test that let this release through" "- +its backend API test: api_test/[0-9TZ]+_$id\$" "$out"
  has "status: room for files" 'ok +0 files, 0 MB of at most 5 GB; one file at most 50 MB' "$out"
  is "files lie in a volume of their own" "${P}_files" "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/files"}}{{.Name}}{{end}}{{end}}' "$(cid backend)")"
  has "nginx takes the file limit from the settings" 'client_max_body_size 50m;' "$(docker exec "$(cid web)" cat /tmp/nginx.conf)"
  is "no port is published on the host" "" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Ports}}' | grep -E '(0\.0\.0\.0|127\.0\.0\.1|\[::\]):')"
  is "every container has the name Compose gives it, inside the project" "$P-backend-1 $P-db-1 $P-web-1" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs)"
  # The account's Compose settings were for another project: none of them reached ours.
  is "the database is the release's own, not the service of that name in the account's COMPOSE_FILE" postgres "$(docker inspect -f '{{.Config.Image}}' "$(cid db)" | cut -d: -f1)"
  is "every container was started from the release's own file" "$HHOME/anser/releases/$id/docker-compose.yml,$HHOME/anser/releases/$id/deploy/tests/compose.stub.yml" \
    "$(for i in db backend web; do docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$(cid $i)"; done | sort -u)"
  is "the images are built for this host, not for the account's DOCKER_DEFAULT_PLATFORM" "$arch $arch" "$(docker image inspect -f '{{.Architecture}}' "$P-backend:$id" "$P-web:$id" | xargs)"
  is "no profile of the account's environment was started, and nothing under that project's name" "" "$(cid tunnel)$(docker ps -aq --filter label=com.docker.compose.project=other-project)"
  is "the running release" "releases/$id" "$(h 'readlink anser/current')"
  is "the images carry the release id" "$id $id" "$(label "$P-backend:$id") $(label "$P-web:$id")"
  is "image updaters are told to keep off" "false false false" "$(for i in db backend web; do docker inspect -f '{{index .Config.Labels "com.centurylinklabs.watchtower.enable"}}' "$(cid $i)"; done | xargs)"
  is "buildx keeps its notes in our folder, not in the user's" "yes no" "$(h '[ -d anser/.buildx ] && echo yes; [ -e .docker/buildx ] && echo yes || echo no' | xargs)"
  is "database locale" "b|C.UTF-8" "$(db "select datlocprovider, datlocale from pg_database where datname='anser'")"
  is "data is in the named volume" "${P}_db /var/lib/postgresql" "$(docker inspect -f '{{range .Mounts}}{{.Name}} {{.Destination}}{{end}}' "$(cid db)")"

  # The backup job, started the way cron starts it: /usr/bin:/bin, no login, nothing of an SSH session.
  tables 500
  out=$(tick); ran "the line in the crontab makes a backup" 0 $? "$out"; has "the log says so" 'good: 000001_[0-9-]+ at here' "$out"
  is "it is closed to other users" "" "$(h 'find anser/backups -mindepth 1 -perm /077 ! -name backup.log')" # that one the crontab's shell makes, in a closed folder
  has "status knows it" 'ok +last good backup .*: 000001_[0-9-]+ at here' "$(remote status)"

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
  h 'flock anser/.lock sleep 6' & i=$!
  sleep 1; before=$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}')
  out=$(remote restart); is "restart waits its turn like the others" 1 $?; has "for the same reason" 'Another command is changing things' "$out"
  out=$(remote stop); is "stop too" 1 $?; has "for the same reason" 'Another command is changing things' "$out"
  is "and every container runs on" "$before" "$(docker ps --filter "label=com.docker.compose.project=$P" --format '{{.Names}}' | sort | xargs docker inspect -f '{{.Id}} {{.State.Status}} {{.State.StartedAt}}')"
  wait "$i"
  is "two backups now, and nothing half-written" "2 0" "$(h 'ls anser/backups/here | wc -l; ls -A anser/backups anser/backups/here | grep -cE "[.]part$|incoming"' | xargs)"
  clock "$(date -u -v+2d '+%F %H:%M' 2>/dev/null || date -u -d '+2 days' '+%F %H:%M')"
  henv "ANSER_AUTH_MICROSOFT_SECRET_EXPIRES=$(date -v+12d +%F 2>/dev/null || date -d '+12 days' +%F)"
  # One file of 3 MB, one upload on its way, and room for less than that.
  docker exec "$(cid backend)" sh -c 'head -c 3145728 /dev/zero > /data/files/0123abcd; head -c 1048576 /dev/zero > /data/files/4567cdef.89ab.part'
  henv ANSER_FILE_STORE_MAX_GB=0.003
  root 'pkill -KILL -x cron'
  out=$(remote status); is "status fails when the backup stopped" 1 $?; has "and says so" 'FAIL +no good backup since 20' "$out"
  has "status: a crontab that nothing reads" 'FAIL +the backup job is in the crontab, but no cron runs on this host' "$out"; clock 
  has "status: more files than the limit allows" 'FAIL +1 files, 4 MB: more than the 0.003 GB' "$out"
  has "status: the sign-in secret ends soon" 'FAIL +the sign-in secret or certificate ends in 1[12] days' "$out"
  root 'cron; pkill -STOP -x cron'; hdel ANSER_FILE_STORE_MAX_GB # It runs, and starts nothing by itself: "tick" does.

  # A certificate tells its own end date. The backend is another user than the one who put the file there.
  h 'cd anser/secrets && umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 400 -subj /CN=test -keyout key.pem -out crt.pem 2>/dev/null && cat key.pem crt.pem > entra.pem && rm key.pem crt.pem'
  henv ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/anser/entra.pem
  out=$(remote status); has "a certificate that only its owner may read is closed to the backend, and status says so" 'FAIL +the backend cannot read /run/anser/entra.pem' "$out"

  h 'touch /tmp/before-check'; sleep 1
  out=$(remote check); ran "check with everything running" 0 $? "$out"
  is "restart policy of every service" 3 "$(grep -cE 'ok +(db|backend|web): restart policy unless-stopped' <<< "$out")"
  has "tunnel is known to be off" '- +tunnel: no TUNNEL_TOKEN' "$out"
  has "check: the backup job" 'ok +the backup job: a line in the crontab of deploy' "$out"
  has "check: the names are ours now" "ok +nothing else has a name of the project $P" "$out"
  has "check: the folder is closed" 'ok +/.*/anser is closed to every other user of this host' "$out"
  is "check changed no file" "" "$(h 'find . -newer /tmp/before-check -not -path "./.cache*"')"
  h 'cp -p anser/.env /tmp/one.env; echo ANSER_HELP_X=1 >> anser/.env; echo ANSER_HELP_X=2 >> anser/.env'; has "a setting that stands twice is named" 'FAIL +ANSER_HELP_X stands twice in \.env, and only the last line counts' "$(remote check)"; h 'cat /tmp/one.env > anser/.env; rm /tmp/one.env'
  # Docker starts an image it has, for whatever processor: here one stands in the place of the tunnel.
  printf 'FROM scratch\nLABEL made=for-another-processor\n' | docker build -q --platform "linux/$other" -t "$P-foreign:1" - >/dev/null
  docker create --name "$P-tunnel-1" --label "com.docker.compose.project=$P" --label com.docker.compose.service=tunnel --label com.docker.compose.oneoff=False \
    --label "com.docker.compose.project.working_dir=$HHOME/anser/releases/$id" "$P-foreign:1" true >/dev/null 2>&1
  out=$(remote check); is "check fails when a container's image is for another processor" 1 $?
  has "and says which, and how to get the right one" "FAIL +tunnel: its image is built for $other, and this host is $arch: it runs under emulation, or not at all\\. .*docker pull --platform linux/$arch" "$out"
  hasnt "the others are for this host" "FAIL +(db|backend|web): its image is built for" "$out"
  # That container was made and never started: it is still seen, with the three that run.
  has "a container that never started is not left out of the answer" 'FAIL +tunnel: restart policy no' "$out"
  is "and the running ones are still all there" 3 "$(grep -cE 'ok +(db|backend|web): restart policy unless-stopped' <<< "$out")"
  has "status says it too" "FAIL +tunnel: its image is built for $other, and this host is $arch" "$(remote status)"
  docker rm "$P-tunnel-1" >/dev/null; docker rmi "$P-foreign:1" >/dev/null
  henv ANSER_DEV_LOGIN=true ANSER_FILE_MAX_MB=96 HEIC_DECODER=yes; h 'chmod 755 anser'
  docker stop "$(cid backend)" >/dev/null; docker rm -f "$(cid web)" >/dev/null; docker update --restart no "$(cid db)" >/dev/null
  out=$(remote check); is "check fails when a service would not come back" 1 $?
  has "a stopped service" 'FAIL +backend: exited' "$out"; has "a missing service" 'FAIL +web: no container' "$out"; has "a wrong policy" 'FAIL +db: restart policy no' "$out"
  has "the developer sign-in is reported" 'FAIL +ANSER_DEV_LOGIN is set' "$out"
  has "and a file limit that Cloudflare would not let through" 'FAIL +ANSER_FILE_MAX_MB must be a number from 1 to 95' "$out"
  has "and a folder that other users of the host can read" 'FAIL +/.*/anser has mode 755, not 700' "$out"
  docker update --restart unless-stopped "$(cid db)" >/dev/null
  henv TUNNEL_TOKEN=not-a-token
  out=$(remote up); is "up refuses the developer sign-in together with the tunnel" 1 $?; has "and says which two" 'ANSER_DEV_LOGIN and TUNNEL_TOKEN are both set' "$out"
  hdel ANSER_DEV_LOGIN
  out=$(remote up); is "up refuses a file limit that Cloudflare would not let through" 1 $?; has "and says so" 'ANSER_FILE_MAX_MB in .env must be a number from 1 to 95' "$out"
  hdel ANSER_FILE_MAX_MB
  has "check: the decoder for HEIC is on or off" 'FAIL +HEIC_DECODER must be 1 or 0' "$(remote check)"
  out=$(remote up); is "up refuses another value" 1 $?; has "and says which there are" 'HEIC_DECODER in .env must be 1 .* or 0' "$out"
  hdel HEIC_DECODER

  # Half a set of a way to sign in: a page without its button, and nobody knows why.
  henv ANSER_AUTH_GOOGLE_CLIENT_ID=1-a.apps.googleusercontent.com
  has "check: Google without its secret, by the name of what is missing" 'FAIL +ANSER_AUTH_GOOGLE_\* is not complete.*Empty: ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE$' "$(remote check)"
  out=$(remote up); is "up refuses it" 1 $?; has "and names it" 'ANSER_AUTH_GOOGLE_\* in .env is not complete.*Empty: ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE\. DEPLOY' "$out"
  hdel ANSER_AUTH_GOOGLE_CLIENT_ID; henv ANSER_AUTH_GOOGLE_WORKSPACE=example.com
  has "check: only its organization" 'Empty: ANSER_AUTH_GOOGLE_CLIENT_ID ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE$' "$(remote check)"
  hdel ANSER_AUTH_GOOGLE_WORKSPACE; hdel ANSER_AUTH_MICROSOFT_TENANT_ID
  out=$(remote up); is "up refuses Microsoft without its tenant" 1 $?; has "and names it" 'Empty: ANSER_AUTH_MICROSOFT_TENANT_ID\. ' "$out"
  henv ANSER_AUTH_MICROSOFT_TENANT_ID=00000000-0000-4000-8000-000000000002

  out=$(remote stop); is "stop" "0 " "$? $(docker ps -q --filter "label=com.docker.compose.project=$P")"
  out=$(remote up); is "a wrong tunnel token is reported" 1 $?; has "with the reason" 'token is not valid' "$out"
  # The version is the one that ran: an earlier one reads the same .env, so no way back is named.
  has "and what to do: the version did not change" "The version did not change: $id was installed already\\. What changed is \\.env or the host: correct it and run 'up' again" "$out"
  hasnt "going back is not offered as the cure" 'remote\.sh rollback' "$out"
  hdel TUNNEL_TOKEN
  h 'umask 077; echo GOCSPX-not-one > anser/secrets/google.txt'
  henv ANSER_AUTH_GOOGLE_CLIENT_ID=1-a.apps.googleusercontent.com ANSER_AUTH_GOOGLE_CLIENT_SECRET_FILE=/run/anser/google.txt
  out=$(remote up); ran "up without the tunnel again" 0 $? "$out"; is "tunnel container is gone" "" "$(cid tunnel)"
  has "status: Google beside Microsoft" 'ok +sign-in with Google is configured' "$out"
  is "up closes the folder again, and opens the secrets to the user's group and to nobody else" "700 750 640" "$(h 'stat -c %a anser anser/secrets anser/secrets/entra.pem' | xargs)"
  is "through that group the backend, an ordinary user of its own, reads the certificate" "10001 yes" "$(docker exec "$(cid backend)" sh -c 'id -u; test -r /run/anser/entra.pem && echo yes' | xargs)"
  hasnt "status has no complaint about it any more" 'cannot read' "$out"
  has "status: the certificate's end date" 'ok +the sign-in secret or certificate is good for 399 more days' "$out"
  has "status counts the files, not an unfinished upload" 'ok +1 files, 4 MB of at most 5 GB' "$out"

  before=$(docker inspect -f '{{.State.StartedAt}}' "$(cid backend)")
  out=$(remote restart); ran "restart" 0 $? "$out"; has "restart waits until it is healthy" 'backend was restarted and is healthy' "$out"
  has "and says how long the backend was away" 'The backend was away for [0-9]+ s' "$out"
  is "restart: the same container, started anew" no "$([ "$before" = "$(docker inspect -f '{{.State.StartedAt}}' "$(cid backend)")" ] && echo yes || echo no)"
  out=$(remote restart everything); is "restart takes one known service" 1 $?
  has "logs" 'database system is ready' "$(remote logs db)"
  is "no file of ours is left half-written in the folder" "" "$(h 'ls -A anser | grep -E "^\.(gap|env\.new)"')"

  h "mv $env /tmp/saved.env"
  out=$(remote setup http://anser.example.com admin@example.com); is "no new .env beside an existing database" 1 $?
  h "mv /tmp/saved.env $env"
  untouched
}

backup() {
  local out i env=anser/.env b=anser/backups first name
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
  has "check: the job is still to come, by systemd" "- +the backup job comes with 'setup' \\(systemd\\)" "$out"
  is "that is its only complaint" 1 "$(grep -c FAIL <<< "$out")"
  root 'systemctl disable -q docker'
  has "check: a Docker that does not start with the machine, with the command for the administrator" \
    'FAIL +Docker does not start when the machine starts \(docker\.service is disabled\)\. The administrator, once: sudo systemctl enable docker\.service' "$(remote check)"
  root 'systemctl enable -q docker; loginctl enable-linger deploy'
  out=$(remote check); ran "check passes after that" 0 $? "$out"

  out=$(remote setup http://anser.example.com admin@example.com); ran "setup" 0 $? "$out"
  has "setup says that it is a timer" 'Backup job \(every minute it looks whether a backup is due\): the systemd user timer anser-backup\.timer, as this host has no cron for deploy' "$out"
  is "the timer is enabled and waits" "enabled active" "$(h 'systemctl --user is-enabled anser-backup.timer; systemctl --user is-active anser-backup.timer' | xargs)"
  # Of the unit itself: here a drop-in keeps the timer from firing by itself.
  has "for every minute" '^OnCalendar=\*-\*-\* \*:\*:00$' "$(h 'cat .config/systemd/user/anser-backup.timer')"
  is "systemd finds no fault in the two units" "" "$(h 'systemd-analyze --user verify .config/systemd/user/anser-backup.timer 2>&1' | grep -v other.timer)"
  out=$(remote setup); is "setup again changes nothing" "enabled active 3" "$(h 'systemctl --user is-enabled anser-backup.timer; systemctl --user is-active anser-backup.timer; find .config/systemd/user -name "anser*" | wc -l' | xargs)"
  has "check: the timer, and when it runs next" 'ok +the backup job: systemd user timer anser-backup\.timer, every minute; next [A-Z]' "$(remote check)"
  out=$(remote setup --remove-job); ran "setup --remove-job" 0 $? "$out"
  is "takes the two units out; the user's other timer and every other file are as before" "" "$(outside | diff "$FAKE/outside.before" -)"
  hasnt "systemd knows it no more" 'anser' "$(h 'systemctl --user list-timers --all')"
  out=$(remote setup); has "setup puts it back" active "$(h 'systemctl --user is-active anser-backup.timer')"
  henv NET_PREFIX=10.213.84 "COMPOSE_PROJECT_NAME=$P"
  remote code >/dev/null; out=$(remote up); ran "up" 0 $? "$out"
  has "status: the timer" 'ok +the backup job: systemd user timer' "$out"; has "status: Docker at boot" 'ok +Docker starts when the machine starts' "$out"
  docker build -q --label "com.docker.compose.project=$P" -t "$P-age:1.4.0" "$ROOT/deploy/age" >/dev/null &

  db "create table t as select 'one' as v"; tables 300
  # Started by systemd as the timer would: the user's service, not a shell of ours.
  out=$(tick); ran "the timer's service makes a backup" 0 $? "$out"
  has "its log is in our folder" 'good: 000001_[0-9-]+ at here' "$(h "cat $b/backup.log")"
  is "the database knows of it" "scheduled|done" "$(db "select kind, state from backup_runs where kind <> 'test'")"
  # A dump of the kind that the version before made each night.
  h "cd $b; cat anser_restore_* 2>/dev/null; true" >/dev/null; docker exec "$(cid db)" pg_dump -U anser -Fc anser > "$WORK/good.dump"
  # One of the time when the hub was called Yanshu: database and owner have that name.
  docker exec "$(cid db)" sh -c 'createuser -U anser -s yanshu && createdb -U yanshu yanshu && psql -qX -U yanshu -d yanshu -c "create table t as select 7 as v" &&
    pg_dump -U yanshu -Fc yanshu && dropdb -U anser yanshu && dropuser -U anser yanshu' | h "umask 077; cat > $b/yanshu_update_20251231_120000.dump"
  has "a dump of the old name is in the list" '^  yanshu_update_20251231_120000\.dump$' "$(remote restore)"
  out=$(remote restore yanshu_update_20251231_120000.dump --yes); ran "it is restored by its name" 0 $? "$out"; is "it is there, and ours" "7 anser" "$(db "select v || ' ' || (select tableowner from pg_tables where tablename = 't') from t")"
  h "cat > $b/anser_nightly_20260101_033000.dump; chmod 600 $b/anser_nightly_*" < "$WORK/good.dump"
  out=$(remote restore anser_nightly_20260101_033000.dump --yes); ran "a dump of the earlier nightly job is restored by its name" 0 $? "$out"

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
  out=$(remote restore); has "restore lists dumps" 'anser_restore_' "$out"
  out=$(remote restore "$(h "ls $b | grep ^anser_restore_ | sort | tail -n 1")" --yes); is "undo with the safety copy" two "$(db 'select v from t')"

  # Encrypted to a public key: the private half never comes to the host.
  wait
  # A dump that the version before encrypted; the backups of now: group "sealed".
  docker run --rm --entrypoint age-keygen "$P-age:1.4.0" -pq=false > "$WORK/key.txt" 2>/dev/null
  name=anser_manual_20260102_120000.dump.age
  docker exec "$(cid db)" pg_dump -U anser -Fc anser | docker run --rm -i "$P-age:1.4.0" -r "$(sed -n 's/^# public key: //p' "$WORK/key.txt")" | h "cat > $b/$name; chmod 600 $b/$name"
  out=$(remote restore "$name" --yes); is "an encrypted dump needs its key" 1 $?; has "and says how" '--identity' "$out"
  db "update t set v = 'three'"
  # "age" on this machine: the same tool, from the image.
  # shellcheck disable=SC2016
  printf '#!/bin/sh\nexec docker run --rm -i -u "$(id -u)" -v "%s:%s" --entrypoint age %s "$@"\n' "$WORK" "$WORK" "$P-age:1.4.0" > "$SHIMS/age"; chmod +x "$SHIMS/age"
  mkdir "$WORK/tmp"
  # shellcheck disable=SC2016
  h 'cd anser/backups && for i in 1 2 3; do : > anser_restore_2026010${i}_000000.dump; done; touch /tmp/before-age'
  out=$(TMPDIR=$WORK/tmp remote restore "$name" --identity "$WORK/key.txt" --yes); ran "restore of an encrypted dump, opened on this machine" 0 $? "$out"
  is "its data" two "$(db 'select v from t')"
  is "no readable copy stays behind, there or here" "" "$(h "find $b -name 'upload_*' -o -name 'anser_manual_*.dump'"; find "$WORK/tmp" -type f)"
  is "what rollback and undo read stays readable" 0 "$(h "find $b \\( -name 'anser_restore_*' -o -name 'anser_update_*' \\) -name '*.age' | wc -l")"
  is "and of those only three are kept" "3 no" "$(h "find $b -name 'anser_restore_*' | wc -l; [ -e $b/anser_restore_20260101_000000.dump ] && echo yes || echo no" | xargs)"

  mkdir -p "$WORK/copies" "$WORK/Dropbox/copies"
  out=$(remote pull "$WORK/copies"); ran "pull brings the newest backup" 0 $? "$out"; has "" 'whole\. To restore it: remote\.sh restore ' "$out"
  is "every file of it is what it was" "" "$(cd "$WORK/copies"/0*/ && shasum -a 256 -c SHA256SUMS 2>&1 | grep -v ': OK$')"
  out=$(remote pull "$WORK/Dropbox/copies"); is "one that is not encrypted: not into a synced folder" "1 " "$? $(ls "$WORK/Dropbox/copies")"

  db "drop table ops_status, backup_settings, backup_runs"
  out=$(remote backup); ran "a database without those tables still gets its backup" 0 $? "$out"; has "" 'good: ' "$out"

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
  h 'rm anser/current'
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
  remote setup http://anser.example.com admin@example.com >/dev/null; henv NET_PREFIX=10.213.85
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
  is "the running release is the old one" "releases/$r1" "$(h 'readlink anser/current')"
  # Nothing of that try stays. Its record of a way back would outlive it, and the next "up" would keep it: a later
  # rollback then loaded the dump of the failed try, and everything written since was lost.
  is "a failed migration leaves no record of a way back, and no images under that name" "no no" \
    "$(h '[ -e anser/rollback ] && echo yes || echo no') $(docker image inspect "$P-backend:previous" >/dev/null 2>&1 && echo yes || echo no)"
  failed=$(h 'ls anser/backups/anser_update_*.dump | sort | tail -n 1 | xargs basename')
  # The old version goes on serving: this stands for the messages of the hours or days until a fixed version comes.
  db "update t set v = 'written between'"; sleep 1.1

  # A good version, and the first one with the installation's own logo.
  has "until then there is none beside the product's own" '^{}$' "$(inside http://127.0.0.1:8080/brand/brand.json)"
  own_logo "$SRC"; r4=$(next_release 4)
  has "a logo is named in the release id" '^[0-9a-f]{7,40}-[0-9a-f]{7}$' "$r4"
  h 'touch anser/backups/anser_update_2020010{1,2,3}_000000.dump'
  # Two that came long ago. Their names say nothing about their age: commits have no order.
  # shellcheck disable=SC2016
  h 'cd anser/releases && for r in fffffff eeeeeee; do mkdir $r; echo $r > $r/VERSION; echo 0 > $r/ARRIVED; done'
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
  is "a dump before each update; without a record of a way back the newest three stay" 3 "$(h "find anser/backups -name 'anser_update_*' | wc -l")"
  back=$(h "sed -n 's/^dump=//p' anser/rollback")
  is "the way back is the dump of this 'up', not the one of the try that failed before it" "$(h 'ls anser/backups/anser_update_*.dump | sort | tail -n 1 | xargs basename') no" \
    "$back $([ "$back" = "$failed" ] && echo yes || echo no)"
  has "and it holds what was written in between" 'written between' "$(h "cat anser/backups/$back" | docker exec -i "$(cid db)" pg_restore -a -t t -f - 2>&1)"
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
  local out r1 r3 r4 dump pin at
  all_are() { docker inspect -f '{{.Id}} {{.State.StartedAt}} {{.State.Status}}' "$(cid backend)" "$(cid web)" "$(cid db)"; }
  db_line() { h "sed -i 's|^    image: .*postgres:.*|    $2|' anser/releases/$1/docker-compose.yml"; } # release, what stands there now
  linux_host rollback cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/rollback-src" || return
  stub_source "$SRC"
  trap 'clean $P' EXIT
  remote setup http://anser.example.com admin@example.com >/dev/null; henv NET_PREFIX=10.213.86
  remote code >/dev/null; r1=$(newest); out=$(remote up); ran "first version" 0 $? "$out"
  db "create table alembic_version as select 'r1' as version_num; create table t as select 'one' as v"

  # A version that never becomes healthy, after a migration that changed the database. It names the database's image in another way, as
  # after an update of the pin: Compose makes the container anew for each of the two.
  pin=$(pins | grep '^postgres:'); sed -i '' "s|image: postgres:|image: docker.io/library/postgres:|" "$SRC/docker-compose.yml"
  r3=$(next_release 3 UNHEALTHY); at=$(db_is)
  out=$(remote up); is "a version that does not become healthy fails 'up'" 1 $?; has "and points to rollback" "To return to version $r1: remote.sh rollback" "$out"
  is "the images of the old version are kept" "$r1 $r1" "$(label "$P-backend:previous") $(label "$P-web:previous")"
  db "update alembic_version set version_num = 'r3'; update t set v = 'written by the bad version'"
  # More tries, two of them only as their dumps. Of each kind the newest three stay.
  dump=$(h "sed -n 's/^dump=//p' anser/rollback")
  # shellcheck disable=SC2016
  h 'cd anser/backups && for i in "+1 hour" "+2 hours" "2020-01-01"; do : > "anser_update_$(date -d "$i" +%Y%m%d_%H%M%S).dump"; done'
  out=$(remote up); is "the same version once more" 1 $?
  is "the dump that rollback needs is still there, beside the newest three" "yes 4 0" \
    "$(h "cd anser/backups && { [ -e $dump ] && echo yes || echo no; ls | grep -c ^anser_update_; ls | grep -c ^anser_update_2020; }" | xargs)"
  out=$(remote status); has "status shows what is installed and what runs" "FAIL +$r1 is installed, but the containers run: backend=$r3 web=$r3" "$out"
  has "status names the way back" "- +'rollback' returns to $r1" "$out"
  is "the new version has a container of its own for the database" "docker.io/library/$pin another" "$(docker inspect -f '{{.Config.Image}}' "$(cid db)") $([ "$at" = "$(db_is)" ] && echo the same || echo another)"; at=$(db_is)
  out=$(remote rollback); is "rollback asks first" 1 $?; has "and says what is lost" "the data goes back to anser_update_.*everything written since then is lost" "$out"
  has "and that what was shut out since is back" 'accounts, rights, agents, keys and people of groups that were taken away since are back' "$out"
  has "with the time of that dump" 'the data goes back to anser_update_[0-9_]+\.dump, made 20[0-9-]+ [0-9:]+: everything written since' "$out"
  has "and since when the version it leaves is there" "Back to version $r1 \\(leaving $r3, put in on 20[0-9-]+ [0-9:]+\\)" "$out"
  hasnt "a fresh change of version needs no word about its age" 'NOTE: that was' "$out"
  # Long after: the record is as old as the last change of version, and a fault of today has another cause.
  h 'touch -d "40 days ago" anser/rollback'
  out=$(remote rollback); has "a way back that is weeks old is named as such" "NOTE: that was 40 days ago\\. If $r3 worked until a change of \\.env or of the host, going back does not help" "$out"
  h 'touch anser/rollback'
  is "nothing changed yet" "written by the bad version" "$(db 'select v from t')"; is "and the database was not even started again" "$at" "$(db_is)"
  docker stop "$(cid db)" > /dev/null; out=$(remote rollback); has "asked while the database is down: it is started" "the data goes back to anser_update_" "$out"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"
  has "rollback: the old version runs" "ok +$r1\$" "$out"; has "rollback: healthy" 'ok +backend: .*healthy' "$out"
  is "rollback: the database has the image of the old version" "$pin" "$(docker inspect -f '{{.Config.Image}}' "$(cid db)")"
  is "rollback: the data from before the update" "one r1" "$(db 'select v, version_num from t, alembic_version' | tr '|' ' ')"
  is "rollback: a safety copy of what was replaced" 1 "$(h "find anser/backups -name 'anser_restore_*' | wc -l")"
  out=$(remote up); ran "up after a rollback" 0 $? "$out"; has "does not start the version that was left" "^Version $r1, running: $r1" "$out"

  # The way back from a version that serves, when the old version's image of the database cannot be had, or does not start.
  dump=$(h 'ls anser/backups | grep ^anser_restore_'); r4=$(next_release 4); out=$(remote up); ran "a version that serves" 0 $? "$out"; at=$(all_are)
  db_line "$r1" 'image: localhost:9/postgres:gone'
  out=$(remote rollback); has "its image of the database is gone: asked only, it says what it would do" "Back to version $r1" "$out"
  out=$(remote rollback --yes); is "rollback: refused" 1 $?; has "" "The database's image of version $r1 is not on this host and cannot be downloaded.*Nothing was changed" "$out"
  is "nothing was stopped or made anew, and the way back is still there" "$at $r4 one release=$r1" "$(all_are) $(label "$(cid backend)") $(db 'select v from t') $(h 'grep ^release= anser/rollback')"
  db_line "$r4" 'image: localhost:9/postgres:gone'
  out=$(remote restore "$dump" --yes); is "restore, when the image cannot be had: refused" 1 $?; has "" "The database's image of version $r4 is not on this host.*Nothing was changed" "$out"
  is "the same" "$at one" "$(all_are) $(db 'select v from t')"; db_line "$r4" "image: docker.io/library/$pin"
  db_line "$r1" "image: $pin\\n    command: [\"false\"]"
  out=$(remote rollback --yes); is "the old version's database does not start: no rollback" 1 $?; has "and it says what goes on" "does not start with the image of version $r1\\. Its data is as it was, and $r4 goes on" "$out"
  is "the version that served serves again" "yes $r4 docker.io/library/$pin one" "$(healthy backend 30) $(label "$(cid backend)") $(docker inspect -f '{{.Config.Image}}' "$(cid db)") $(db 'select v from t')"
  h "sed -i '/^    command: ..false..$/d' anser/releases/$r1/docker-compose.yml"
  db "update t set v = 'spoiled by the new version'"; out=$(remote rollback); has "the form is the same: all stays, and how else" "all data stays\\. .*'rollback --to-dump' instead: back to anser_update_" "$out"
  out=$(remote rollback --to-dump); has "with --to-dump it goes" '^the data goes back to anser_update_.*everything written since then is lost' "$out"; is "asked only" "spoiled by the new version" "$(db 'select v from t')"
  out=$(remote rollback --to-dump --yes); ran "and with a database that starts, rollback" 0 $? "$out"; is "goes back" "$r1 $pin one" "$(label "$(cid backend)") $(docker inspect -f '{{.Config.Image}}' "$(cid db)") $(db 'select v from t')"
  untouched

  # Leaving the host for good, as OPERATIONS.md says ("A shared host"): by the project's name, and by nothing wider.
  remote stop >/dev/null; remote setup --remove-job >/dev/null
  out=$(h "docker compose -p $P down --volumes --rmi all; docker image ls -q --filter 'reference=$P-*' | xargs -r docker image rm -f" 2>&1); ran "the project is taken off the host by its name" 0 $? "$out"
  is "nothing of it is left in Docker" "" "$(docker ps -aq --filter "label=com.docker.compose.project=$P"; docker volume ls -q | grep "^${P}_"; docker network ls --format '{{.Name}}' | grep "^${P}_"; docker images --format '{{.Repository}}:{{.Tag}}' | grep "^$P-")"
  is "and the other project is still as it was" "$(cat "$WORK/neighbour.before")" "$(neighbour_state)"
}

ends() { if remote "$@" > "$WORK/${P##*-}.ends"; then echo well; else echo badly; fi; }
# "up" that is killed on the host around its migration. The way back has to be the one from before it, whoever comes next.
cut_off() {
  local out r1 r2 r3 dump again from
  linux_host cut_off cron docker-compose.yml:deploy/tests/compose.stub.yml "$WORK/cut_off-src" || return
  stub_source "$SRC"
  trap 'clean $P' EXIT
  remote setup http://anser.example.com admin@example.com >/dev/null; henv NET_PREFIX=10.213.114
  remote code >/dev/null; r1=$(newest); out=$(remote up); ran "first version" 0 $? "$out"
  db "create table alembic_version as select 'r1' as version_num; create table t as select 'one' as v"
  r2=$(next_release 2)
  # The stub migrates nothing: this does, and ends "up" there.
  killed() { # before | after, schema
    root "cat > /etc/docker-$1; chmod 755 /etc/docker-$1" <<EOF
#!/bin/sh
case "\$1" in *'backend migrate'*) ;; *) exit 0 ;; esac
/usr/local/libexec/docker/docker exec $(cid db) psql -qX -U anser -d anser -c "update alembic_version set version_num = '$2'; update t set v = '$2'"
pkill -9 -f 'bash -s -- up'
EOF
    is "up, killed $1 the migration" badly "$(ends up)"; root "rm /etc/docker-$1"
    for from in $(seq 60); do h "flock -n anser/.lock true" && break; sleep 1; done
  }
  now() { echo "$(label "$(cid backend)") $(db 'select version_num, v from alembic_version, t' | tr '|' ' ') $(h 'ls anser | grep ^rollback' | xargs)"; }

  killed before r1
  is "killed before it: the old version serves, its way back lies aside" "$r1 r1 r1 rollback.next" "$(now)"
  out=$(remote rollback); is "rollback: nothing was changed, so there is nothing to go back to" 1 $?; has "" 'Nothing to go back to' "$out"; is "and it is away" "$r1 r1 r1" "$(now | xargs)"
  killed before r1; db "update t set v = 'one'"
  out=$(remote up); ran "up again" 0 $? "$out"; is "the way back is that of this try" "$r2 r1 one rollback" "$(now)"
  out=$(remote rollback --yes); ran "back" 0 $? "$out"; h "rm -f anser/releases/$r2/ROLLED_BACK"

  killed after r2
  is "killed after it: the old version runs on the new schema" "$r1 r2 r2 rollback.next" "$(now)"
  has "status says that it would not start again" "version $r1 would not start again" "$(remote status)"
  dump=$(h "sed -n 's/^dump=//p' anser/rollback.next")
  out=$(remote rollback); is "rollback at once: it asks" 1 $?; has "and names the dump from before" "the data goes back to $dump, made" "$out"
  out=$(remote rollback --yes); ran "and goes back" 0 $? "$out"; is "to the data from before" "$r1 r1 one" "$(now | xargs)"; h "rm -f anser/releases/$r2/ROLLED_BACK"

  killed after r2; dump=$(h "sed -n 's/^dump=//p' anser/rollback.next")
  out=$(remote up); ran "killed there again, then up without a further word" 0 $? "$out"; is "the new version runs" "$r2 r2 r2 rollback" "$(now)"
  again=$(h 'cat anser/rollback' | xargs); is "the way back is the one from before the migration" "release=$r1 dump=$dump schema=r1 steps=$r2 tried=$r2" "$again"
  is "with the images of that version" "$r1 $r1" "$(label "$P-backend:previous") $(label "$P-web:previous")"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; is "the old version with its data" "$r1 r1 one" "$(now | xargs)"

  # A migration of several steps, each kept once it is done: the second one fails.
  r3=$(next_release 3 MIGRATE_FAILS)
  halfway() {
    root "cat > /etc/docker-before; chmod 755 /etc/docker-before" <<EOF
#!/bin/sh
case "\$1" in *'backend migrate'*) ;; *) exit 0 ;; esac
/usr/local/libexec/docker/docker exec $(cid db) psql -qX -U anser -d anser -c "update alembic_version set version_num = 'r2'; update t set v = 'r2'"
EOF
    out=$(remote up); ran "up, the migration stops between two steps" 1 $? "$out"; root "rm /etc/docker-before"
    has "it says that the old version would not start again, and which the new one is" "version $r1 would not start again.*<new> is $r3" "$out"
  }
  hasnt "status: nothing of that before" 'would not start again' "$(remote status)"
  halfway; has "status says it, too" "version $r1 would not start again" "$(remote status)"
  is "the old version serves, and the way back is in its place" "$r1 r2 r2 rollback" "$(now)"
  dump=$(h "sed -n 's/^dump=//p' anser/rollback")
  is "up once more: it stops again" badly "$(ends up)"; is "the way back is still the dump from before the first step" "$dump" "$(h "sed -n 's/^dump=//p' anser/rollback")"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; is "to the data from before the first step" "$r1 r1 one" "$(now | xargs)"
  # What OPERATIONS.md says first: the form of before by the new version's image (the stub has no alembic), then "rollback".
  halfway; db "update alembic_version set version_num = 'r1'; update t set v = 'written since'"
  hasnt "the form is brought back: no fault any more" 'would not start again' "$(remote status)"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; is "nothing is loaded, and no record is left" "$r1 r1 written since" "$(now | xargs)"
  # Brought back, and another "up" without "rollback" in between: the way back is the dump of that one.
  halfway; dump=$(h "sed -n 's/^dump=//p' anser/rollback"); db "update alembic_version set version_num = 'r1'; update t set v = 'written since then'"
  out=$(remote up "$r2"); ran "up of a version that works" 0 $? "$out"
  is "its dump is newer than that of the first try" "$dump" "$(printf '%s\n' "$dump" "$(h "sed -n 's/^dump=//p' anser/rollback")" | sort -u | head -n 1)"
  db "update alembic_version set version_num = 'r2'"; out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; is "nothing of the time between is lost" "$r1 r1 written since then" "$(now | xargs)"
  # With the record of an earlier update beside that of the one that was cut off. First without looking: it does not go further back.
  out=$(remote up "$r2"); ran "the earlier update" 0 $? "$out"; db "update alembic_version set version_num = 'r2'"
  killed before r3; is "both records are there" "$r2 r3 r3 rollback rollback.next" "$(now)"; db "update alembic_version set version_num = 'r2'; update t set v = 'kept'"
  out=$(remote rollback --yes); is "the form is brought back, then rollback" 1 $?; has "it says what goes on" "Nothing to go back to.*version $r2 stays.*to version $r1" "$out"; is "nothing was changed" "$r2 r2 kept rollback" "$(now)"
  # As OPERATIONS.md says it: rollback looks, and its record says which form to bring back.
  killed before r3; out=$(remote rollback); has "rollback names the version that serves" "Back to version $r2" "$out"; is "and the form" "release=$r2 schema=r2" "$(h "grep -E '^(release|schema)=' anser/rollback" | xargs)"
  db "update alembic_version set version_num = 'r2'; update t set v = 'kept'"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; is "the version of before, and nothing is lost" "$r2 r2 kept" "$(now | xargs)"
  # An earlier try got as far as the swap: then it is not between two steps.
  printf 'release=%s\ndump=\nschema=r1\n' "$r1" | h "cat > anser/rollback; ln -sfn releases/$r1 anser/current"
  out=$(remote up); ran "up, refused, over a version that runs already" 1 $? "$out"; hasnt "it says nothing of two steps" 'between two steps' "$out"; has "and which version serves" "version $r2 is still serving" "$out"
  unset -f killed now halfway
  untouched
}

# For the groups with a real backend and the stub's page: people in a browser, agents that they let in. With $url, $gid.
page_only() { sed -i '' -e '/^  backend:/,/^  web:/{/^  web:/!d;}' "$SRC/deploy/tests/compose.stub.yml"; commit "$SRC" >/dev/null; tested "$SRC"; remote code >/dev/null; newest; }
as() { local jar=$FAKE/$1.jar; shift; curl -s -m 30 -b "$jar" -c "$jar" -H 'X-Anser: 1' -H 'Content-Type: application/json' "$@"; }
sign_in() { local one; for one in admin ann bob cat; do as $one -o /dev/null -w '%{http_code} ' -d '{"email":"'$one'@example.com"}' "$url/api/auth/dev"; done; }
sees() { as "$1" "$url/api/groups" | json '" ".join(sorted(g["name"] for g in d["items"]))'; }
state() { echo "$(label "$(cid backend)") $(db 'select version_num from alembic_version') $(status_of backend)"; }
asks() { # person, name of an agent [group]: it asks to join it; prints its approval code
  tool join_group '{"group":"'"${3:-$gid}"'","user_email":"'"$1"'@example.com","agent_name":"'"$2"'","connect_code":"'"$(as "$1" "$url/api/connect/code" | json 'd["connect_code"]')"'"}' > "$FAKE/agent.$2"
  grep -oE '[A-Z2-9]{3}-[A-Z2-9]{3}' "$FAKE/agent.$2" | head -n 1
}
lets_in() { local code; code=$(asks "$@"); as "$1" -o /dev/null -d '{"code":"'"$code"'"}' "$url/api/joins/$(as "$1" "$url/api/joins?status=pending" | json 'd["items"][0]["id"]')/approve"; }
gets() { tool check_messages '{"agent_key":"'"$(grep -oE 'ak_[A-Za-z0-9_-]{20,}' "$FAKE/agent.$1" | head -n 1)"'"}'; } # name of an agent

# The update to private groups, with the real backend of both versions and its database. The page is the stub's.
OPEN=${OPEN:-e4bc94e}
private() {
  local out before new old gid quiet early aid tower who list i at kept dump safe was url=http://localhost:18187 me=admin@example.com
  local schema; schema=$(printf '%s\n' "$ROOT"/backend/migrations/versions/[0-9]*.py | tail -n 1); schema=${schema##*/}; schema=${schema%%_*}
  if ! git -C "$ROOT" cat-file -e "$OPEN^{commit}" 2>/dev/null; then echo "skip the update to private groups from $OPEN: this copy of the repository does not have it"; return; fi
  linux_host private cron docker-compose.yml:deploy/tests/compose.stub.yml:deploy/compose.local.yml "$WORK/private-src" --network host --cap-add SYS_ADMIN --security-opt apparmor=unconfined || return
  trap 'clean $P' EXIT
  counted_rows() { db "select (select count(*) from groups), (select count(*) from memberships where status = 'active'), (select count(*) from memberships where status = 'pending'), (select count(*) from messages where kind = 'message'), (select count(*) from deliveries)" | tr '|' ' '; }
  agent_id() { as "$1" "$url/api/agents" | json '[a["id"] for a in d["items"] if a["name"] == "'"$2"'"][0]'; } # user, name
  user_id() { db "select id from users where email = '$1@example.com'"; }
  agents_in() { db "select string_agg(a.name, ' ' order by a.name) from memberships m join agents a on a.id = m.agent_id join groups g on g.id = m.group_id where m.status = 'active' and g.public_id = '$1'"; }
  owner_of() { db "select u.email || ' ' || u.status from groups g join users u on u.id = g.owner_id where g.public_id = '$1'"; }
  runbook() { # words of a command in "When the first start fails": runs it as it stands there. Only the project has another name here
    local line; line=$(sed -n '/^### When the first start fails/,/^### Going/p' "$ROOT/deploy/OPERATIONS.md" | grep -E "^ +(ssh|deploy/remote\.sh) " | grep -F -- "$1")
    line=${line//<host>/host}; line=${line//anser-db-1/$P-db-1}; line=${line//anser-backend-1/$P-backend-1}
    (cd "$SRC" && PATH="$SHIMS:$PATH" /bin/bash -c "$line" 2>&1 < /dev/null)
  }
  marker() { runbook 'groups filled' | xargs; }
  not_filled() { docker logs "$(cid backend)" 2>&1 | grep -c 'groups not filled: '; }
  mkdir -p "$SRC"
  git -C "$ROOT" archive "$OPEN" backend deploy docker-compose.yml .env.example .gitignore .gitattributes frontend/Dockerfile frontend/nginx.conf frontend/.dockerignore frontend/vendor/libheif/nginx.map | tar -xf - -C "$SRC"; renamed "$SRC"
  remote setup $url $me >/dev/null; henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.106 WEB_PORT=18187 "COMPOSE_PROJECT_NAME=$P"
  old=$(page_only); out=$(remote up); has "$OPEN runs" 'backend: running \(healthy\)' "$out"
  as admin -o /dev/null -d '{"email":"'$me'"}' "$url/api/auth/dev"
  for who in ann bob cat; do as admin -o /dev/null -d '{"email":"'$who'@example.com"}' "$url/api/admin/users"; done
  is "four people sign in" "204 204 204 204 " "$(sign_in)"
  gid=$(as ann -d '{"name":"Harbour"}' "$url/api/groups" | json 'd["id"]'); quiet=$(as admin -d '{"name":"Lantern"}' "$url/api/groups" | json 'd["id"]')
  as bob -o /dev/null -d '{"text":"MARKER of Bob"}' "$url/api/groups/$gid/messages"
  # Two agents in it, one of Cat's that waits, and what was said to them.
  lets_in ann Builder; lets_in bob Tester; asks cat Caller > /dev/null
  for i in $(seq 13); do for who in admin ann bob; do as $who -o /dev/null -d '{"text":"MARKER '"$i"'"}' "$url/api/groups/$([ $who = admin ] && echo "$quiet" || echo "$gid")/messages"; done; done
  is "groups, agents in them, one that asks, messages" "2 2 1 40" "$(counted_rows | cut -d ' ' -f 1-4)"
  is "everybody sees every group" "Harbour Lantern" "$(sees cat)"
  out=$(remote backup); ran "a backup of that" 0 $? "$out"; early=$(h 'ls anser/backups/here | head -n 1')

  # The new version is here, the old one serves.
  copied "$ROOT/backend"; stub_files "$SRC"; new=$(page_only); before=$(cid backend)
  # The home folder lies below Docker's folder here and has to stay.
  root 'mkdir /mnt/d; mount --rbind /var/lib/docker /mnt/d; mount -t tmpfs -o size=2g none /var/lib/docker; mkdir /var/lib/docker/volumes; mount --rbind /mnt/d/volumes /var/lib/docker/volumes'
  for who in people up; do
    out=$(remote $who); is "$who: too little room to build" 1 $?; has "" "[12] GB free for Docker's data, 10 needed to build version $new; nothing was changed\\. The disk is shared" "$out"
  done
  root 'umount -l /var/lib/docker; umount -l /mnt/d; rmdir /mnt/d'
  is "nothing was built" "" "$(docker images -q "$P-backend:$new")"
  list=anser/backups/people.txt
  out=$(remote people); is "people: the screen has the path and two numbers" "0 $HHOME/$list: 2 groups, 3 people" "$? $out"
  is "the list: the owner first, then who wrote there" "Harbour ($gid)|  ann <ann@example.com>, owner|  bob <bob@example.com>||Lantern ($quiet)|  admin <$me>, owner||2 groups, 3 people" "$(h "cat $list" | paste -sd '|' -)"
  is "for the account of the site only" 600 "$(h "stat -c %a $list")"
  is "the old version was not touched" "$before $old 0009 running healthy" "$(cid backend) $(state)"
  is "no container and no other file is left of it" "" "$(docker ps -aq --filter "label=com.docker.compose.project=$P" --filter label=com.docker.compose.oneoff=True; h 'ls -A anser | grep people')"
  hasnt "no name in a command" 'Harbour|ann@' "$(root 'cat /var/log/docker-commands.log')"

  # The query fails.
  db 'alter table memberships rename column joined_at to was_joined_at'
  out=$(remote up); is "up: when nobody can say who would be in which group" 1 $?; has "one line says why" '^people not listed: [A-Za-z]+ 42703$' "$out"
  has "nothing was swapped" "nothing was swapped: version $old is still serving" "$out"; is "nor changed" "$before $old 0009 running healthy" "$(cid backend) $(state)"
  out=$(remote people); is "people: the same" 1 $?; has "" '^people not listed: [A-Za-z]+ 42703$' "$out"; is "and no list of before is taken for this one" no "$(h "[ -e $list ] && echo yes || echo no")"
  db 'alter table memberships rename column was_joined_at to joined_at'; remote people > /dev/null

  # The first start fails in the middle, for a fault in the data: the number of Cat's agent stands behind the mail it has, so nobody can
  # tell it that its request ended. That stays so. Whoever deploys goes back, without a further word.
  db "insert into deliveries (message_id, agent_id, inbox_no, state, offers) select (select id from messages where kind = 'message' order by id limit 1), id, inbox_seq + 1, 'pending', 0 from agents where name = 'Caller'"
  was="$(counted_rows) $(runbook 'count(*)' | xargs)"; has "before 'up', three numbers" ' 2 3 [0-9]{2}$' "$was"; rows private.before; is "before it: not filled" "- groups filled: no" "$(marker)"
  out=$(remote up); is "up: the first start fails in the middle" 1 $?; has "for a real fault, in one line" 'groups not filled: [A-Za-z]+ 23505( |$)' "$out"
  hasnt "without a name, an address or a text" 'Harbour|Lantern|MARKER|@example' "$out"
  has "when it failed first" '^20[0-9]{2}-[0-9T:.-]+Z .*groups not filled: [A-Za-z]+ 23505( |$)' "$(runbook 'docker logs' | head -n 1)"
  out=$(remote restart db); ran "the database is restarted, as the runbook says" 0 $? "$out"; i=$(not_filled); for who in $(seq 75); do [ "$(not_filled)" -gt "$i" ] && break; sleep 1; done
  is "tried again, and it fails again" yes "$([ "$(not_filled)" -gt "$i" ] && echo yes || echo no)"
  i=$SECONDS; out=$(remote up); is "and 'up' once more: the same" 1 $?; has "" 'groups not filled: [A-Za-z]+ 23505( |$)' "$out"
  is "it does not wait three minutes for a start that has failed" yes "$([ $((SECONDS - i)) -lt 90 ] && echo yes || echo "no: $((SECONDS - i)) s")"
  is "nobody was filled in, and one line of status says so" "0 - groups filled: no" "$(db 'select count(*) from group_people') $(marker)"
  out=$(runbook rollback); ran "rollback, without a word for open groups" 0 $? "$out"; hasnt "is no opening" 'OPEN|open-all' "$out"
  has "it names the dump and its time" '^The data goes back to anser_update_[0-9_]+\.dump, made 20[0-9-]+ [0-9:]+\.$' "$out"
  is "the old version serves again" "$old 0009 running healthy" "$(state)"; rows private.after
  is "every group, membership, message and delivery is there" "$was - groups filled: no" "$(counted_rows) $(runbook 'count(*)' | xargs) $(marker)"
  alike "back after the first start that failed" private.before private.after 'agents: key_issued of [0-9]+|key_links: [0-9]+ gone|users: connect_epoch of [0-9]+, connect_from of [0-9]+|web_sessions: [0-9]+ gone|ops_status: 1 more'; no_picture_by_itself
  sign_in > /dev/null; is "for everybody, as before" "Harbour Lantern|MARKER of Bob" "$(sees cat)|$(as cat "$url/api/groups/$gid/messages?limit=50" | json '[m["text"] for m in d["items"] if "Bob" in (m["text"] or "")][0]')"
  has "an agent goes on with its key" 'MARKER 1' "$(gets Builder)"
  db "update agents set inbox_seq = inbox_seq + 1 where name = 'Caller'"

  # It fails at its last step.
  db "create function no() returns trigger language plpgsql as 'begin raise exception ''MARKER''; end'; create trigger no before insert on ops_status for each row when (new.name = 'group_people') execute function no()"
  out=$(remote up "$new"); is "up: the first start fails" 1 $?; has "one line of the backend" 'groups not filled: [A-Za-z]+ P0001( |$)' "$out"
  has "it goes on by itself, and there is a way back" "The groups have no people yet.*OPERATIONS\\.md, 'When the first start fails'.*To return to version $old: remote\\.sh rollback" "$out"
  is "nothing is served, nothing half done" "0 0 no" "$(db 'select (select count(*) from group_people), (select count(*) from groups where owner_id is not null)' | tr '|' ' ') $([ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/api/me")" = 503 ] && echo no || echo yes)"
  is "the list is still there" yes "$(h "[ -e $list ] && echo yes || echo no")"
  kept=$(db_is); out=$(remote rollback); hasnt "rollback would open nothing yet" 'OPEN|open-all' "$out"; has "" "the data goes back to anser_update_" "$out"
  is "asked only: the database goes on as it was" "$kept" "$(db_is)"
  # No group was private yet: a restore by hand may end with the old version, too.
  dump=$(h "sed -n 's/^dump=//p' anser/rollback")
  out=$(remote restore "$dump" --yes); ran "a restore while no group was ever private" 0 $? "$out"; is "goes on with the version that is installed" "$old 0009 running healthy" "$(state)"
  out=$(remote up "$new"); is "up: the first start fails again" 1 $?
  kept=$(db_is)
  # The cause goes away just when "rollback" has looked: it comes by itself.
  root "cat > /etc/docker-before; chmod 755 /etc/docker-before" <<EOF
#!/bin/sh
case "\$1" in *'stop backend'*) ;; *) exit 0 ;; esac
# Looked up each time: "rollback" makes the container anew when the versions name another image.
d=/usr/local/libexec/docker/docker
sql() { \$d exec "\$(\$d ps -q --filter label=com.docker.compose.project=$P --filter label=com.docker.compose.service=db)" psql -qtAX -U anser -d anser -c "\$1"; }
sql 'drop trigger no on ops_status; drop function no'
for i in \$(seq 90); do [ "\$(sql "select count(*) from ops_status where name = 'group_people'")" = 1 ] && exit 0; sleep 1; done
EOF
  out=$(remote rollback --yes); is "rollback, while the first start comes through: refused" 1 $?; root 'rm /etc/docker-before'
  has "" 'filled the groups while this was at work.*Nothing was changed' "$out"; is "nor was the database" "$kept" "$(db_is)"
  is "and the new version goes on" "yes $new $schema running healthy" "$(healthy backend 90) $(state)"; is "status: they are filled" "- groups filled: yes, 2 groups, 3 people" "$(marker)"

  # That "up" did not end well, so the old version is still the installed one, and the groups are private: a restore does not start it.
  i=$(cid backend); at=$(h 'stat -c %Y anser/rollback'); h "mv anser/releases/$new anser/aside"
  out=$(remote restore "$early" --yes); is "restore, when no version that knows private groups is there: refused" 1 $?; has "" "Version $old knows no private groups.*Nothing was changed" "$out"
  h "mv anser/aside anser/releases/$new"; is "nothing was changed" "$i $new $schema running healthy $kept" "$(cid backend) $(state) $(db_is)"
  # With the dump from before, the first start fails again. The marker is gone, but not that people were told that groups are private.
  out=$(remote restore "$dump" --yes); is "restore of the dump from before the update; its first start fails" 1 $?; has "it goes on with the new version" "Version $new goes on, not $old" "$out"
  is "which serves nothing" "503 $new $schema - groups filled: no" "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/api/me") $(label "$(cid backend)") $(db 'select version_num from alembic_version') $(marker)"
  for who in 'rollback --yes' "up $old"; do out=$(remote $who); is "$who: refused all the same" 1 $?; has "" "Version $old knows no private groups.*Nothing was changed" "$out"; done
  safe=$(h 'ls anser/backups | grep ^anser_restore_ | sort | tail -n 1')
  out=$(remote restore "$early" --yes); ran "then a backup from before" 0 $? "$out"
  is "the new version again: filled, all private" "$new $schema running healthy - groups filled: yes, 2 groups, 3 people 0" "$(state) $(marker) $(db 'select count(*) from groups where public')"
  out=$(remote restore "$safe" --fresh --yes); ran "and with --fresh" 0 $? "$out"; is "where nobody can ask: the new version" "$new $schema running healthy - groups filled: yes, 2 groups, 3 people" "$(state) $(marker)"
  is "the record has its date still" "$at" "$(h 'stat -c %Y anser/rollback')"

  out=$(remote up "$new"); ran "up again" 0 $? "$out"; has "says the two numbers" '^groups filled: 2 groups, 3 people$' "$out"
  has "as the backend's log does" 'groups filled: 2 groups, 3 people' "$(remote logs backend)"
  is "and the list is gone" no "$(h "[ -e $list ] && echo yes || echo no")"
  # The same once the new version is the installed one.
  out=$(remote restore "$dump" --yes); is "later, a dump from before whose first start fails" 1 $?; out=$(remote rollback --yes); is "is no way back to the old version" 1 $?; has "" "Version $old knows no private groups" "$out"
  out=$(remote restore "$safe" --yes); ran "the data of today again" 0 $? "$out"
  is "every browser signs in again" "401 204 204 204 204 " "$(as ann -o /dev/null -w '%{http_code}' "$url/api/me") $(sign_in)"
  is "everybody sees the own groups" "Harbour|Harbour||Lantern" "$(sees ann)|$(sees bob)|$(sees cat)|$(sees admin)"
  out=$(remote people); is "people: a second time is refused" 1 $?; has "" 'have their people already \(2 groups, 3 people\)' "$out"
  is "a further up says nothing of it" "" "$(remote up | grep '^groups filled')"

  # A backup of a day on which the group was public.
  as ann -o /dev/null -X PATCH -d '{"public":true}' "$url/api/groups/$gid"; is "public" "Harbour" "$(sees cat)"
  aid=$(agent_id ann Builder); as ann -o /dev/null -X PATCH -d '{"public":true}' "$url/api/agents/$aid"
  # In it that day: Cat, for her agent, without a word of hers; the agent of Dora, whom Ann had taken off the list; one that everybody may use,
  # which Ann brought and whose user is not in it. And a group of Eve, whose account is disabled, where Cat wrote since.
  for who in dora eve; do as admin -o /dev/null -d '{"email":"'$who'@example.com"}' "$url/api/admin/users"; as $who -o /dev/null -d '{"email":"'$who'@example.com"}' "$url/api/auth/dev"; done
  lets_in cat Watcher; as ann -o /dev/null -d '{"email":"dora@example.com"}' "$url/api/groups/$gid/people"; lets_in dora Listener
  as ann -o /dev/null -X DELETE "$url/api/groups/$gid/people/$(user_id dora)"
  lets_in admin Porter "$quiet"; i=$(agent_id admin Porter); as admin -o /dev/null -X PATCH -d '{"public":true}' "$url/api/agents/$i"; as ann -o /dev/null -d '{"agent_id":"'"$i"'"}' "$url/api/groups/$gid/members"
  tower=$(as eve -d '{"name":"Tower"}' "$url/api/groups" | json 'd["id"]'); as eve -o /dev/null -X PATCH -d '{"public":true}' "$url/api/groups/$tower"
  as admin -o /dev/null -X POST "$url/api/admin/users/$(user_id eve)/disable"; as cat -o /dev/null -d '{"text":"MARKER of Cat"}' "$url/api/groups/$tower/messages"
  is "that day: five agents there, and an owner who is disabled" "Builder Listener Porter Tester Watcher|eve@example.com disabled" "$(agents_in "$gid")|$(owner_of "$tower")"
  # In that backup, too: something that lets the start after the restore fail at its last step.
  db "create function stays() returns trigger language plpgsql as 'begin raise exception ''MARKER''; end'; create trigger stays before delete on ops_status for each row when (old.name = 'groups_shut') execute function stays()"
  out=$(remote backup); ran "a backup" 0 $? "$out"
  # By hand, with nothing of ours: a hub that starts on it is as shut as after "restore".
  h "tar -cf - -C $HERE_DIR $(generations | xargs -n 1 | tail -n 1)" | docker exec -i -u postgres "$(cid db)" sh -c 'mkdir /tmp/hand; tar -xf - -C /tmp/hand --strip-components 1'
  out=$(docker exec -u postgres -e PGUSER=anser -w /tmp/hand "$(cid db)" sh -c "sed -n '/^(\$/,/^)\$/p' RESTORE.txt | bash 2>&1")
  has "its RESTORE.txt says what was public" "^NOTE: public on the day of this dump, private now: ($gid, $tower|$tower, $gid)\\." "$out"; has "and ends well" '^RESTORED: [0-9]+ messages' "$(tail -n 1 <<< "$out")"
  is "nobody signed in, nothing public, the rest for the first start" "0 0 1" "$(docker exec "$(cid db)" psql -U anser -Atc "select (select count(*) from web_sessions), (select count(*) from groups where public), (select count(*) from ops_status where name = 'groups_shut')" anser_restored | tr '|' ' ')"
  is "the hub itself goes on as it was" 2 "$(db 'select count(*) from groups where public')"
  docker exec "$(cid db)" sh -c 'dropdb -U anser anser_restored; rm -rf /tmp/hand'
  as ann -o /dev/null -X PATCH -d '{"public":false}' "$url/api/agents/$aid"
  as ann -o /dev/null -X PATCH -d "$(as ann "$url/api/groups/$gid" | jq -c '{public: false, stay: {people: [.people[].id], guests: (.guests as $ids | [.members[] | select(.id | IN($ids[])) | {(.id): .owner.id}] | add // {}), invited: [.invited[].id]}}')" "$url/api/groups/$gid"
  as ann -o /dev/null -X DELETE "$url/api/groups/$gid/people/$(user_id bob)"
  as ann -o /dev/null -d '{"email":"later@example.com"}' "$url/api/groups/$gid/people"
  as ann -o /dev/null -X DELETE "$url/api/groups/$gid/invitations/$(db 'select id from group_invitations')"
  as cat -o /dev/null -X DELETE "$url/api/groups/$gid/people/$(user_id cat)"; is "Cat left, and her agent with her" "Builder Porter" "$(agents_in "$gid")"
  as ann -o /dev/null -d '{"email":"cat@example.com"}' "$url/api/groups/$gid/people"
  as ann -o /dev/null -X PATCH -d '{"owner_id":"'"$(user_id cat)"'"}' "$url/api/groups/$gid"
  i=$SECONDS; out=$(remote restore newest --yes); ran "restore, and the start after it fails" 1 $? "$out"; i=$((SECONDS - i))
  is "which is noticed at once" yes "$([ $i -lt 90 ] && echo yes || echo "no: $i s")"
  has "it says that the data is there, and what is not" 'The dump is loaded, but the backend is not healthy' "$out"; has "and still reminds of the list" 'do again what is listed above' "$out"
  i=$SECONDS; remote restart > "$FAKE/said"; is "restart of a backend that cannot start: said" 1 $?; i=$((SECONDS - i)); has "" 'backend did not become healthy; Docker goes on trying' "$(cat "$FAKE/said")"
  is "without waiting for three minutes" yes "$([ $i -lt 90 ] && echo yes || echo "no: $i s")"
  is "nothing is served, the groups are shut" "503 0 1" "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/api/me") $(db "select (select count(*) from groups where public), (select count(*) from ops_status where name = 'groups_shut')" | tr '|' ' ')"
  out="$out
$(remote logs backend | grep 'after a restore')"; has "one line of the backend, without a text" 'groups not shut after a restore: [A-Za-z]+ P0001( |$)' "$out"; hasnt "" 'MARKER' "$out"
  db 'drop trigger stays on ops_status; drop function stays'; is "the cause is gone: it comes by itself" yes "$(healthy backend 90)"
  has "what was public is private, by its id" "^NOTE: public on the day of this dump, private now: ($gid, $tower|$tower, $gid)\\. Their owners can make them public again\\. Public agents of people who are not in them are out; the owner can bring them in again\\.\$" "$out"
  is "none is public" 0 "$(db 'select count(*) from groups where public')"
  has "the list says what 'not found' means" 'Not found on the page: .*nothing to do.*An account that is missing: add it, then disable it, unless it was withdrawn\. A person missing in a group: look at its open invitations' "$(tr '\n' ' ' <<< "$out")"
  hasnt "the restore made it private itself: nothing to do again" 'made private:' "$out"
  has "to do again: an agent that everybody could use" "  no longer public: Builder $aid ann@example.com \\(by ann@example.com\\)" "$out"; has "a person who was removed" "  person removed: bob bob@example.com from $gid \\(by ann@example.com\\)" "$out"
  has "one who left" "  person left: cat cat@example.com from $gid \\(by cat@example.com\\)" "$out"
  has "an invitation that was withdrawn" "  invitation withdrawn: .*from $gid \\(by ann@example.com\\)" "$out"; has "a new owner" "  handed over: cat cat@example.com group $gid \\(by ann@example.com\\)" "$out"
  is "that is all" 5 "$(grep -cE '^  20[0-9-]+ [0-9:]+  ' <<< "$out")"; hasnt "no name of a group" 'Harbour|Lantern' "$out"
  # The start finished it before it served anything.
  has "the log says so" 'groups shut after a restore: 2$' "$(remote logs backend)"; is "and it is done" 0 "$(db "select count(*) from ops_status where name = 'groups_shut'")"
  sign_in > /dev/null; as dora -o /dev/null -d '{"email":"dora@example.com"}' "$url/api/auth/dev"
  is "in it: who wrote there or has an agent there, not who was taken off the list" "Harbour|Harbour|Harbour Tower||Lantern" "$(sees ann)|$(sees bob)|$(sees cat)|$(sees dora)|$(sees admin)"
  is "their agents stay; those of outsiders are out, also the one for everybody" "Builder Tester Watcher|kicked kicked" \
    "$(agents_in "$gid")|$(db "select m.status from memberships m join agents a on a.id = m.agent_id join groups g on g.id = m.group_id where a.name in ('Listener', 'Porter') and g.public_id = '$gid'" | xargs)"
  as ann -o /dev/null -d '{"agent_id":"'"$(agent_id admin Porter)"'"}' "$url/api/groups/$gid/members"; is "which the owner can bring in again" "Builder Porter Tester Watcher" "$(agents_in "$gid")"
  as ann -o /dev/null -d '{"text":"AFTER the restore"}' "$url/api/groups/$gid/messages"
  has "who is in it hears what is said now" 'AFTER the restore' "$(gets Watcher)"; hasnt "the outsider's agent does not" 'AFTER the restore' "$(gets Listener)"
  is "a disabled owner is followed by who is in it" "cat@example.com active" "$(owner_of "$tower")"

  # Back to a version that would show all of them.
  before=$(cid backend)
  for who in rollback 'rollback --yes'; do out=$(remote $who); is "$who is refused" 1 $?; has "and says why, and the way out" "Version $old knows no private groups: it would show every group.*Nothing was changed\\. The way out is a corrected new version" "$out"; done
  out=$(remote up "$old"); is "so is up with its name" 1 $?; has "" "Version $old knows no private groups.*Nothing was changed" "$out"
  out=$(remote rollback --open-all-groups); is "with the second word it asks" 1 $?; has "and says it loudly" "^ALL GROUPS WILL BE OPEN\\. Version $old" "$out"
  is "nothing changed yet" "$before $new" "$(cid backend) $(label "$(cid backend)")"
  out=$(remote rollback --yes --open-all-groups); ran "with both it goes" 0 $? "$out"; is "to the old version and its data" "$old 0009 running healthy" "$(state)"
  sign_in > /dev/null; is "which shows all" "Harbour Lantern" "$(sees cat)"
  db 'drop trigger no on ops_status; drop function no' # that dump is of the moment before the start that failed

  # Over again, and a dump from before.
  out=$(remote up "$new"); ran "up over again" 0 $? "$out"; has "fills again" '^groups filled: 2 groups, 3 people$' "$out"
  out=$(remote restore "$early" --yes); ran "a backup from before private groups" 0 $? "$out"
  sign_in > /dev/null; is "is filled when it is started: all private" "0 2 groups Harbour|Harbour||Lantern" "$(db 'select count(*) from groups where public') $(db "select detail ->> 'groups' from ops_status where name = 'group_people'") groups $(sees ann)|$(sees bob)|$(sees cat)|$(sees admin)"
  unset -f page_only as sign_in sees state asks lets_in counted_rows agent_id user_id gets agents_in owner_of runbook marker not_filled
  untouched
}

# The way back that loses no message, with the real backends: from KEPT_FROM to this version with two steps more, and back.
KEPT_FROM=${KEPT_FROM:-778f89c}
keeps() {
  local out old new gid first at safe n url=http://localhost:18194 me=admin@example.com
  local head; head=$(printf '%s\n' "$ROOT"/backend/migrations/versions/[0-9]*.py | tail -n 1); head=${head##*/}; head=${head%%_*}
  if ! git -C "$ROOT" cat-file -e "$KEPT_FROM^{commit}" 2>/dev/null; then echo "skip the way back to $KEPT_FROM: this copy of the repository does not have it"; return; fi
  linux_host keeps cron docker-compose.yml:deploy/tests/compose.stub.yml:deploy/compose.local.yml "$WORK/keeps-src" --network host || return
  trap 'clean $P' EXIT
  says() { as ann -o /dev/null -d '{"text":"MARKER '"$1"'"}' "$url/api/groups/$gid/messages"; }
  said() { as ann "$url/api/groups/$gid/messages?limit=50" | json '" ".join(sorted(m["text"][7:] for m in d["items"] if "MARKER" in (m["text"] or "")))'; }
  step() { # number, the one before, what it makes
    printf '%s\n' '"""a step of the test"""' 'from alembic import op' "revision: str = \"$1\"" "down_revision: str | None = \"$2\"" 'def upgrade() -> None:' "    op.execute('create sequence $3')" \
      'def downgrade() -> None:' "    op.execute('drop sequence $3')" > "$SRC/backend/migrations/versions/$1_test.py"
    echo "$1 what $3 brought" >> "$SRC/backend/migrations/downgrades.txt"
  }
  steps() { db "select count(*) from pg_class where relname in ('one', 'two', 'three')"; }
  killed() { # after which docker command, remote.sh's command
    root "cat > /etc/docker-after; chmod 755 /etc/docker-after" <<< "$(printf '#!/bin/sh\ncase "$1" in *"%s"*) pkill -9 -f "bash -s -- %s" ;; esac' "$1" "$2")"
    ends "${@:2}"; root 'rm /etc/docker-after'; for n in $(seq 60); do h "flock -n anser/.lock true" && break; sleep 1; done
  }
  copies() { h 'ls anser/backups | grep -c ^anser_rollback_'; }
  mkdir -p "$SRC/frontend/public"; cp -R "$ROOT/frontend/public/brand" "$SRC/frontend/public/"
  git -C "$ROOT" archive "$KEPT_FROM" backend deploy docker-compose.yml .env.example .gitignore .gitattributes frontend/Dockerfile frontend/nginx.conf frontend/.dockerignore frontend/vendor/libheif/nginx.map | tar -xf - -C "$SRC"
  remote setup $url $me >/dev/null; henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.107 WEB_PORT=18194 "COMPOSE_PROJECT_NAME=$P"
  old=$(page_only); out=$(remote up); ran "$KEPT_FROM runs" 0 $? "$out"; first=$(db 'select version_num from alembic_version')
  as admin -o /dev/null -d '{"email":"'$me'"}' "$url/api/auth/dev"
  for n in ann bob cat; do as admin -o /dev/null -d '{"email":"'$n'@example.com"}' "$url/api/admin/users"; done
  sign_in >/dev/null; gid=$(as ann -d '{"name":"Harbour"}' "$url/api/groups" | json 'd["id"]'); lets_in ann Builder; says before

  copied "$ROOT/backend"; stub_files "$SRC"; step 0098 "$head" one; step 0099 0098 two; new=$(page_only)
  out=$(remote up); ran "the new version" 0 $? "$out"; is "serves" "$new 0099 running healthy 2" "$(state) $(steps)"; says after; at="$(db_is) $(cid backend)"
  out=$(remote rollback); is "rollback asks first" 1 $?; has "and says that what was written stays" 'taken back step by step: messages and all else written since stay' "$out"
  is "what goes, the newest step first" "what two brought|what one brought" "$(sed -n 's/^  - //p' <<< "$out" | head -n 2 | paste -sd '|' -)"
  has "and the way to the dump" "'rollback --to-dump' instead: back to anser_update_[0-9_]+\\.dump, made 20[0-9-]+ [0-9:]+, and everything written since is lost" "$out"
  out=$(remote rollback --to-dump); has "asked with --to-dump: the dump" 'the data goes back to anser_update_.*everything written since then is lost' "$out"; hasnt "and nothing stays" 'step by step' "$out"
  is "nothing was touched" "$at 0 2" "$(db_is) $(cid backend) $(copies) $(steps)"

  # Its first step fails.
  db 'create view holds as select last_value from two'
  out=$(remote rollback --yes); is "the first step back fails: no rollback" 1 $?; has "and it says what goes on" "could not be taken back to the form of version $old.*Nothing was changed, and version $new goes on" "$out"
  is "the new version serves" "yes $new 0099 running healthy 2" "$(healthy backend 60) $(state) $(steps)"; is "with every message" "after before" "$(said)"
  # Its second one.
  db 'drop view holds; create view holds as select last_value from one'
  out=$(remote rollback --yes); is "it stops between two steps" 1 $?; has "and says so" "not taken back all the way.*nothing is served.*'The way back stopped between two steps'" "$out"
  is "the first is done, nothing serves" "0098 1 exited" "$(db 'select version_num from alembic_version') $(steps) $(status_of backend | cut -d ' ' -f 1)"
  # Out of it, by the copy from before.
  safe=$(h 'ls anser/backups | grep ^anser_rollback_ | tail -n 1'); out=$(remote restore "$safe" --yes); ran "the copy from before is loaded" 0 $? "$out"
  out=$(remote up "$new"); ran "and the new version started" 0 $? "$out"; is "all is as it was" "$new 0099 running healthy 2" "$(state) $(steps)"; is "the copies stay: no update came" 2 "$(copies)"
  sign_in >/dev/null; is "with every message again" "after before" "$(said)"; says again
  # Out of it, by going on.
  out=$(remote rollback --yes); is "stopped between two steps again" 1 $?; db 'drop view holds'
  out=$(remote rollback --yes); ran "once more, with the cause gone" 0 $? "$out"; is "the old version serves" "$old $first running healthy 0" "$(state) $(steps)"
  is "nobody was signed out, every message is there" "after again before" "$(said)"; has "the agent's key goes on" 'MARKER again' "$(gets Builder)"; says old
  has "the copies are kept, and named" 'anser_rollback_' "$(remote restore 2>&1)"; is "one for each try" 4 "$(copies)"

  # The command is cut off when the steps are done.
  out=$(remote up "$new"); ran "the update again" 0 $? "$out"; is "now they go" 0 "$(copies)"; says cut
  is "rollback, killed after the last step" badly "$(killed 'alembic backend downgrade' rollback --yes)"
  is "nothing serves" "$first 0 exited" "$(db 'select version_num from alembic_version') $(steps) $(status_of backend | cut -d ' ' -f 1)"
  out=$(remote rollback --yes); ran "once more" 0 $? "$out"; is "the old version serves again" "$old $first running healthy" "$(state)"; is "with every message, those of the old one too" "after again before cut old" "$(said)"

  # Two updates, each cut off once its migration is done: the last step is known to the second one alone.
  step 0100 0099 three; n=$(page_only)
  is "an update, killed after its migration" "badly $old 0099 running healthy" "$(killed 'backend migrate' up "$new") $(state)"
  is "a newer one, too" "badly $old 0100 running healthy 3" "$(killed 'backend migrate' up "$n") $(state) $(steps)"; says between
  out=$(remote rollback); is "the way back names the steps of both" "what three brought|what two brought|what one brought" "$(sed -n 's/^  - //p' <<< "$out" | head -n 3 | paste -sd '|' -)"
  out=$(remote rollback --yes); ran "and takes them" 0 $? "$out"; is "the old version serves, with every message" "$old $first running healthy 0 after again before between cut old" "$(state) $(steps) $(said)"

  # A step that nobody wrote down.
  out=$(remote up "$new"); ran "the update a third time" 0 $? "$out"; says last; h "sed -i '/^0098 /d' anser/releases/$new/backend/migrations/downgrades.txt"
  out=$(remote rollback); has "a step that is not on the list: the dump" 'the data goes back to anser_update_' "$out"; hasnt "and no other way" 'step by step|to-dump' "$out"
  out=$(remote rollback --yes); ran "rollback" 0 $? "$out"; sign_in >/dev/null; is "what came since is lost, as it said" "$old $first running healthy after again before between cut old" "$(state) $(said)"
  untouched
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

copied() { # folder or file...: into the source of the test, without what is made from them
  mkdir -p "$SRC"
  rsync -a --delete --exclude .git --exclude node_modules --exclude .venv --exclude dist --exclude __pycache__ --exclude '.*_cache' --exclude test-results --exclude '.env' --exclude '*.log' --exclude api_test \
    "$@" "$SRC/"
}
whole_files() { copied "$ROOT/backend" "$ROOT/frontend" "$ROOT/launcher" "$ROOT/deploy" "$ROOT/docker-compose.yml" "$ROOT/LICENSE" "$ROOT/.dockerignore" "$ROOT/.env.example" "$ROOT/.gitignore" "$ROOT/.gitattributes"; }
# "moving" with the real images of both versions, and their migrations.
moving_real() {
  local out before old dump url=http://localhost:18184 me=admin@example.com
  linux_host moving_real cron docker-compose.yml:deploy/compose.local.yml "$WORK/moving_real-src" --network host || return
  mkdir -p "$SRC"
  if ! git -C "$ROOT" cat-file -e "$BEFORE^{commit}" 2>/dev/null; then echo "skip the way over from $BEFORE: this copy of the repository does not have it"; clean "$P"; return; fi
  whole_before "$BEFORE" | tar -xf - -C "$SRC"; renamed "$SRC"
  commit "$SRC" >/dev/null; tested "$SRC"
  remote setup $url $me > /dev/null; henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.101 WEB_PORT=18184 "COMPOSE_PROJECT_NAME=$P"
  out=$(remote code && remote up); has "$BEFORE runs" 'web: running \(healthy\)' "$out"; before=$(newest)
  old=$(db 'select version_num from alembic_version'); is "somebody signs in and makes a group" "204 201" "$(api -o /dev/null -w '%{http_code}' -d '{"email":"'"$me"'"}' "$url/api/auth/dev") $(api -o /dev/null -w '%{http_code}' -d '{"name":"Before"}' "$url/api/groups")"
  tick > /dev/null; dump=$(h 'ls anser/backups | grep nightly_2'); has "its nightly dump" '^anser_nightly_[0-9_]+\.dump$' "$dump"

  whole_files; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); has "the update runs" 'web: running \(healthy\)' "$out"; hasnt "with no complaint about the backup" '^  FAIL' "$(sed -n '/^Backup/,/^Restart/p' <<< "$out")"
  has "the groups have their people" '^groups filled: 1 groups, 1 people$' "$out"
  has "the schema is the newest one" '\(head\)$' "$(docker exec "$(cid backend)" alembic current 2>/dev/null)"
  out=$(tick); has "the first look makes a backup" 'good: 000001_[0-9-]* at here' "$out"; has "of which every table comes back" 'trial restore of 000001_[0-9-]*: passed, [0-9]{2} tables' "$out"
  is "the site has it" "scheduled done here" "$(db "select kind || ' ' || state || ' ' || target from backup_runs where kind <> 'test'")"
  is "every browser signs in again" "204 201" "$(api -o /dev/null -w '%{http_code}' -d '{"email":"'"$me"'"}' "$url/api/auth/dev") $(api -o /dev/null -w '%{http_code}' -d '{"name":"After"}' "$url/api/groups")"

  out=$(remote rollback --yes); is "rollback to a version that shows every group to everybody is refused" 1 $?
  out=$(remote rollback --yes --open-all-groups); has "with the second word: the version before runs" "ok +$before" "$out"
  is "with its schema and what it had" "$old Before" "$(db 'select version_num from alembic_version') $(db "select string_agg(name, ' ') from groups")"
  has "its nightly job is back" 'backup nightly' "$(h 'crontab -l')"; sleep 1; tick > /dev/null; is "and works" 2 "$(h 'ls anser/backups | grep -c nightly_2')"

  echo "# again" >> "$SRC/.gitignore"; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); has "over again" 'web: running \(healthy\)' "$out"; is "" "" "$(tick)"
  has "the backups go on where they were" 'good: 000002_[0-9-]*_manual at here' "$(remote backup)"
  # A dump of that version, loaded into this one.
  db "insert into backup_settings (id, keep) values (1, 9) on conflict (id) do update set keep = 9" > /dev/null; tick > /dev/null
  out=$(remote restore "$dump" --yes); ran "the dump of the version before is restored" 0 $? "$out"; is "the backend brings it up to date" "$(cd "$ROOT/backend/migrations/versions" && printf '%s\n' 0*.py | tail -n 1 | cut -d _ -f 1) Before" "$(db 'select version_num from alembic_version' | cut -d _ -f 1) $(db "select string_agg(name, ' ') from groups")"
  tick > /dev/null; is "the settings of the backup are this host's again, and its runs are there" "9 yes" "$(db 'select keep from backup_settings') $([ "$(db 'select count(*) from backup_runs')" -ge 3 ] && echo yes)"
  untouched
  clean "$P"
}
# All parts at once, and people in between: the version before these backups with its real images, the update and back, the page
# in Chromium, a folder of another machine behind the mount, ten days, and in the end an empty hub that has every row again.
life() { python3 "$TESTS_DIR/together/life.py" "$url" "$WORK/life.json" "$1" 2>&1; }
rows() { python3 "$TESTS_DIR/together/rows.py" take "$(cid db)" "$WORK/$1" 2>&1; }
alike() { # what, rows before, rows after, the only lines that may differ
  local out; out=$(python3 "$TESTS_DIR/together/rows.py" compare "$WORK/$2" "$WORK/$3" 2>&1)
  is "$1: every row as before" "" "$(grep -vE "^(the same: .*|ops_status: at of [0-9]+|$4)\$" <<< "$out")"; has "" '^the same: [0-9]{3,} rows' "$out"
}
no_picture_by_itself() { is "the row more keeps everybody's picture from coming by itself" 1 "$(db "select count(*) from ops_status where name = 'pictures_refused'")"; }
at_page() { node "$TESTS_DIR/together/page.mjs" "$url" "$me" "$@" 2>&1; }
ago() { root "date -d '$1 days ago' +%F"; }
# What a loaded dump gives out no second time ("unrepeat" in host.sh): keys to fetch, connect codes, browsers that are signed in.
ONCE='agents: key_issued of [0-9]+|key_links: [0-9]+ gone|users: connect_epoch of 3, connect_from of 3(, picture_asked_at of 3)?|web_sessions: [0-9]+ gone'
# A day of use, then the look of the scheduler at the time set on the page.
day_at() { # days ago, time
  local said; said=$(life day); [ -z "$said" ] || { echo "$said"; return 1; }
  tick_at "$(ago "$1") $2"; aged
}
together() {
  local out before g f at i folder=$WORK/together-pulled url=http://localhost:18185 me=admin@example.com secret from=user@machine2:/home/user/data/backup
  linux_host together cron docker-compose.yml:deploy/compose.local.yml "$WORK/together-src" --network host "${MOUNTS[@]}" || return
  mkdir -p "$SRC"
  if ! git -C "$ROOT" cat-file -e "$BEFORE^{commit}" 2>/dev/null; then echo "skip all parts together from $BEFORE: this copy of the repository does not have it"; clean "$P"; return; fi
  whole_before "$BEFORE" | tar -xf - -C "$SRC"; renamed "$SRC"
  commit "$SRC" >/dev/null; tested "$SRC"
  remote setup $url $me > /dev/null; henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.102 WEB_PORT=18185 "COMPOSE_PROJECT_NAME=$P"
  out=$(remote code && remote up); has "$BEFORE runs" 'web: running \(healthy\)' "$out"; before=$(newest)
  is "people and agents at work there" "" "$(life begin; life day; life day)"
  tick > /dev/null; has "its nightly dump" '^anser_nightly_[0-9_]+\.dump$' "$(h 'ls anser/backups | grep nightly_2')"
  rows rows.old

  whole_files; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); ran "the update" 0 $? "$out"; rows rows.new
  alike "the update" rows.old rows.new 'alembic_version: 1 (gone|more)|agents: approved_at of 1, user_id of 1|ops_status: 1 more|web_sessions: [0-9]+ gone' # a public agent has a user since 0004; the groups have their people, and everybody signs in again
  out=$(remote rollback --yes --open-all-groups); has "rollback" "ok +$before" "$out"; rows rows.back
  alike "back" rows.old rows.back "$ONCE|ops_status: 1 more"; no_picture_by_itself
  echo "# again" >> "$SRC/.gitignore"; commit "$SRC" >/dev/null; tested "$SRC"
  out=$(remote code && remote up); ran "over again" 0 $? "$out"
  is "groups with pictures, an announcement, a file" "" "$(life dress)"

  # The folder of the other machine; then the time, on the page.
  machine2; mounts; outside > "$FAKE/outside.before"; HERE_DIR='anser/backups/here'
  has "the first look makes a backup" 'good: 000001_[0-9-]* at here' "$(tick_at "$(ago 10) 12:00")"
  out=$(at_page news); is "what is new stands over the page after an update" "[]" "$(json 'd["problems"]' <<< "$out")"
  has "with the versions since" "^版本 $(grep -om1 "version: '[0-9.]*'" "$SRC/frontend/src/lib/versions.ts" | tr -dc 0-9.)( |\$)" "$(json 'd["news"]' <<< "$out")"
  has "the page says where it lies" '備份和資料庫在同一個磁碟上' "$out"; is "closed once, it is gone" "[]" "$(at_page | json 'd["problems"]')"
  out=$(remote backup target nas /srv/nas/backup --yes); ran "the folder of the other machine" 0 $? "$out"; HERE_DIR=/srv/nas/backup; aged
  out=$(at_page 時間=02:15 'press 儲存' 'wait 已儲存'); is "the time, set on the page" "[]" "$(json 'd["problems"]' <<< "$out")"; has "" '一分鐘內生效' "$out"
  is "a minute before it: nothing" "" "$(day_at 9 02:14)"; has "the host has read it" "next $(ago 9) 02:15: every day, 5 kept" "$(remote status)"
  hasnt "and the page knows" '一分鐘內生效' "$(at_page)"
  has "at that time: a backup" "good: 000002_$(ago 9 | tr -d -)-0215.. at nas" "$(day_at 9 02:15)"
  for i in 8 7 6 5; do day_at $i 02:15 > "$FAKE/said"; done; g=$(over_there)
  is "five days: five backups, and the one by hand" "5 1" "$(xargs -n 1 <<< "$g" | grep -vc manual) $(xargs -n 1 <<< "$g" | grep -c manual)"
  day_at 4 02:15 > /dev/null; is "the sixth: the oldest goes" "$(xargs -n 1 <<< "$g" | grep -v '^000002_' | xargs)" "$(over_there | sed 's/ [^ ]*$//')"
  is "whole" "" "$(truth)"
  # A file that all of them share.
  f=$(t "cd $R; find \$(ls -d 0* | tail -1)/db -name '*.gz' -links +3 -size +2k | sort | head -n 1 | xargs basename"); spoil "$R/$(over_there | cut -d ' ' -f 3)/db/$f"
  has "a file goes bad over there" 'is not whole' "$(truth)"
  has "the next one repairs it" 'good: .*damaged in 00000._[0-9-]*, repaired' "$(day_at 3 02:15)"; is "in all of them" "" "$(truth)"
  has "the page says so" '修好了 [0-9]+ 個壞掉的檔案' "$(at_page)"
  is "other pictures, another announcement" "" "$(life dress)"
  root 'umount /srv/nas'; has "the folder is away" 'failed: target_away: /srv/nas is not mounted; a copy of .* lies on this host' "$(life day; tick_at "$(ago 2) 02:15")"
  has "the page says that a copy waits" '沒有掛上.*的備份先放在主機上' "$(at_page)"
  mount_it; has "it is back: stored" "good: 0000[0-9]*_$(ago 2 | tr -d -)-0215" "$(tick_at "$(ago 2) 02:26")"; aged; is "whole" "" "$(truth)"
  hasnt "nothing waits" '先放在主機上' "$(at_page)"
  day_at 1 02:15 > /dev/null

  # The real clock, and cron itself.
  clock; at=$(root "date -d '3 minutes' +%H:%M"); tick > /dev/null
  root 'pkill -CONT -x cron'; at_page "時間=$at" 'press 儲存' 'wait 已儲存' > /dev/null
  for i in $(seq 60); do h "grep -q 'good: 0000[0-9]*_$(root 'date +%Y%m%d')-${at/:/}' anser/backups/backup.log" && break; sleep 5; done
  has "cron itself makes one at the time of the page" "good: 0000[0-9]*_[0-9]*-${at/:/}.. at nas" "$(h 'tail -n 3 anser/backups/backup.log')"
  out=$(at_page 'press 立即備份' 'wait 已要求備份' 'gone 已要求備份' 'gone 正在備份'); is "'back up now' on the page" "[]" "$(json 'd["problems"]' <<< "$out")"
  has "cron makes it, and the page has it" '^最近的紀錄 \| .*成功 \| [Aa]dmin 手動備份' "$(json 'd["最近的紀錄"]' <<< "$out")"
  root 'pkill -STOP -x cron'; for i in $(seq 60); do h 'flock -n anser/backups/.backup.lock true' && break; sleep 1; done

  # A disk that is full over there.
  root 'mkdir -p /mnt/small'; mount_it /small /mnt/small; root 'chmod 755 /mnt'; t 'head -c 50000000 /dev/zero > /small/other; chmod 777 /small'
  has "no room" 'failed: no_room: ' "$(remote backup target small /mnt/small/backup --yes)"; out=$(at_page); has "the page says so" '目的地的空間不夠，舊的備份都還在' "$out"
  out=$(at_page 目的地=nas 'press 儲存' 'wait 已儲存'); is "another destination, on the page" "[]" "$(json 'd["problems"]' <<< "$out")"
  tick > /dev/null; has "the host has it" 'every day' "$(remote status)"; ran "the small one is forgotten" 0 "$(remote backup target small --remove > /dev/null; echo $?)" ""; root 'umount /mnt/small; rmdir /mnt/small'

  out=$(remote backup); has "what had no room waited: it is stored first, at the place chosen since" 'good: .*Now the one you asked for\..*good: .*_manual at nas' "$(xargs <<< "$out")"
  out=$(remote backup test); ran "a trial restore of what lies there" 0 $? "$out"; has "" 'passed: [0-9]{2} tables' "$out"; has "the page has its time" '還原測試 \| [0-9/]* [0-9:]*，成功' "$(at_page)"

  # An empty hub elsewhere.
  is "a last day" "" "$(life day)"; life see > "$WORK/seen.old"; rows rows.old
  out=$(remote backup); ran "the last backup" 0 $? "$out"; secret=$(h 'grep ^ANSER_KEY_SECRET= anser/.env')
  t 'cat >> /home/user/.ssh/authorized_keys' < "$WORK/id.pub"; as_machine2; mkdir -p "$folder"
  out=$(remote pull "$folder" --from $from); ran "pulled from the other machine" 0 $? "$out"; g=$(ls "$folder"); is "the newest" "$(over_there | sed 's/.* //')" "$g"
  untouched
  linux_host together_new cron docker-compose.yml:deploy/compose.local.yml "$WORK/together_new-src" --network host || return
  url=http://localhost:18186; whole_files; commit "$SRC" >/dev/null; tested "$SRC"
  remote setup $url $me > /dev/null; henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.103 WEB_PORT=18186 "COMPOSE_PROJECT_NAME=$P" "$secret"
  out=$(remote code && remote restore "$folder/$g" --yes); ran "restored into an empty hub" 0 $? "$out"; rows rows.new
  alike "elsewhere" rows.old rows.new "$ONCE|backup_runs: 1 more|backup_settings: changed_at of 1, target of 1|ops_status: 1 more"
  at="select string_agg(name, ' ') from ops_status where name in ('restored', 'groups_shut')"; is "the one more is for the first start" groups_shut "$(db "$at")"
  out=$(remote up); has "it runs" 'web: running \(healthy\)' "$out"; is "which keeps the time of the restore" restored "$(db "$at")"
  life see > "$WORK/seen.new"; has "people see something" '"ann@example.com private Writer": ' "$(cat "$WORK/seen.new")"
  is "every message and every picture is what they saw before" "" "$(diff "$WORK/seen.old" "$WORK/seen.new")"
  is "and the agents go on with their keys" "" "$(life day)"
  is "the page there" "[]" "$(at_page | json 'd["problems"]')"
  untouched
  clean "$NAMES-together_new"; clean "$NAMES-together"
}
real() {
  local out before env=anser/.env result app='' url=http://localhost:18183 me=admin@example.com id
  if [ -f "$ROOT/backend/app/api/__init__.py" ] && [ -f "$ROOT/backend/app/mcp_server/__init__.py" ]; then app=1; fi
  # In the network of the machine that runs Docker, as a real host is: the port of the local run is reachable from it.
  linux_host real cron docker-compose.yml:deploy/compose.local.yml "$WORK/real-src" --network host || return
  trap 'clean $P' EXIT
  # The files as they are here, committed or not, as a repository of their own, with the logo of some company.
  whole_files; own_logo "$SRC"; commit "$SRC" >/dev/null; tested "$SRC"

  remote setup $url $me >/dev/null
  henv ANSER_DEV_LOGIN=true NET_PREFIX=10.213.83 WEB_PORT=18183 "COMPOSE_PROJECT_NAME=$P" 'ANSER_HELP_VIDEO_ZH=https://youtu.be/deploytest0?si=x'
  # From somebody whose files are their own alone: what is in the images has to be readable for the users in there all the same.
  out=$(umask 077; remote code); ran "code" 0 $? "$out"; id=$(newest)
  is "the files came as private as they were" "600 600" "$(h "stat -c %a anser/releases/$id/frontend/nginx.conf anser/releases/$id/backend/alembic.ini" | xargs)"
  out=$(remote up); result=$?
  if grep -q 'Error loading ASGI app' <<< "$out"; then
    out=$(docker run --rm -e ANSER_DATABASE_URL=postgresql://u:p@127.0.0.1:1/x -e ANSER_KEY_SECRET=0123456789abcdef0123456789abcdef0123 \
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
  has "status says that nobody can sign in" '- +nobody can sign in: neither ANSER_AUTH_MICROSOFT_\* nor ANSER_AUTH_GOOGLE_\* is set' "$out"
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
  h "sed -i 's/^ANSER_DEV_LOGIN=/#&/' $env"; henv TUNNEL_TOKEN=none
  out=$(remote status)
  h "sed -i -e '/^TUNNEL_TOKEN=/d' -e 's/^#ANSER_DEV_LOGIN=/ANSER_DEV_LOGIN=/' $env"
  is "status asks the public address too: page, health, MCP, wake check, file links" 5 "$(sed -n '/^Through Cloudflare/,/^Files/p' <<< "$out" | grep -c '^  ok')"
  is "and inside Docker everything answers" "" "$(sed -n '/^Inside Docker/,/^Through Cloudflare/p' <<< "$out" | grep FAIL)"

  # Sign-in with a certificate: the real backend, an ordinary user of its own, reads the file of another user of the host.
  h 'cd anser/secrets && umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 400 -subj /CN=test -keyout key.pem -out crt.pem 2>/dev/null && cat key.pem crt.pem > entra.pem && rm key.pem crt.pem'
  henv ANSER_AUTH_MICROSOFT_TENANT_ID=00000000-0000-4000-8000-00000000a001 ANSER_AUTH_MICROSOFT_CLIENT_ID=00000000-0000-4000-8000-00000000a002 ANSER_AUTH_MICROSOFT_CERTIFICATE_FILE=/run/anser/entra.pem
  out=$(remote up); ran "up with a sign-in certificate" 0 $? "$out"
  has "sign-in with Microsoft is configured" 'ok +sign-in with Microsoft is configured' "$out"; hasnt "and the backend can read the certificate" 'cannot read' "$out"
  has "whose end date status shows" 'ok +the sign-in secret or certificate is good for 399 more days' "$out"
  is "the backend loads the key from it" "10001 RSAPrivateKey" "$(docker exec "$(cid backend)" python -c '
import os
from cryptography.hazmat.primitives.serialization import load_pem_private_key
print(os.getuid(), type(load_pem_private_key(open("/run/anser/entra.pem", "rb").read(), None)).__name__.lstrip("_"))' 2>&1 | xargs)"
  is "on the host the folder is closed to others, the certificate open to the user's group only" "700 750 640" "$(h 'stat -c %a anser anser/secrets anser/secrets/entra.pem' | xargs)"

  # The new version reads its settings before anything else: a wrong one is no failed migration, and one line cures it.
  before="$(cid backend) $(cid web)"
  henv ANSER_KEY_IDLE_DAYS=90
  out=$(remote up); is "a setting out of its bounds ends 'up'" 1 $?
  has "it is named, with what is wrong with it" 'key_idle_days Input should be less than or equal to 60' "$(tr -s '\n ' ' ' <<< "$out")"
  has "and the last line speaks of settings too" "The new version refused its settings, or its migration failed, so nothing was swapped: version $id is still serving" "$out"
  is "the containers were not touched" "$before" "$(cid backend) $(cid web)"
  hdel ANSER_KEY_IDLE_DAYS

  if [ -n "$app" ]; then before_dump; fi
  out=$(remote backup); ran "backup, with a trial restore of the real tables" 0 $? "$out"; has "" 'it passed: [0-9]{2} tables' "$out"; has "" 'good: 000001_[0-9-]+_manual at here' "$out"
  is "the real tables take note of it" "manual done" "$(db "select kind, state from backup_runs where kind <> 'test'" | tr '|' ' ')"
  has "and of what is there" '"name": "here"' "$(db "select detail from ops_status where name = 'backup_host'")"
  if [ -n "$app" ]; then after_dump; fi
  db "update users set display_name = 'changed'"
  # As if somebody had generated the installed migration anew with one more column: the revision is recorded here, so
  # the upgrade does nothing and says that all is well, and the pages that read the table fail.
  db "alter table questions drop column answers"
  out=$(remote up); is "a migration that was edited after it was installed ends 'up'" 1 $?
  has "it says what is missing" "New upgrade operations detected.*answers" "$(tr '\n' ' ' <<< "$out")"; has "and nothing was swapped" "nothing was swapped: version $id is still serving" "$out"
  is "the containers were not touched" "$before" "$(cid backend) $(cid web)"
  out=$(remote restore newest --yes); ran "restore with the real schema" 0 $? "$out"
  is "restored data" 0 "$(db "select count(*) from users where display_name = 'changed'")"
  if [ -n "$app" ]; then
    after_restore
    out=$(remote restore newest --fresh --yes); ran "the same backup into a new database" 0 $? "$out"
    is "there too no counter is behind and no browser signed in" "2 0 0" \
      "$(db "select count(*) || ' ' || count(*) filter (where key_issued < extract(epoch from now()) - 600) from agents") $(db 'select count(*) from web_sessions')"
    has "and what to do again has to come from memory" 'cannot be read here' "$out"
    api -o /dev/null -d '{"email":"'"$me"'"}' "$url/api/auth/dev"
  fi
  if [ -n "$app" ]; then site_backup; fi
  out=$(tick_at "$(day_of 1) 03:31"); ran "the line in the crontab makes a backup of the real database" 0 $? "$out"; has "" 'good: 00000[0-9]_[0-9-]+ at here' "$out"
  is "of which the real tables take note too" "scheduled done" "$(db "select kind, state from backup_runs where kind <> 'test' order by started_at desc limit 1" | tr '|' ' ')"; clock

  # Not by "docker stop": that would count as wanted.
  docker exec "$(cid db)" sh -c 'kill -QUIT 1'; docker exec "$(cid backend)" sh -c 'kill -9 -1; kill -TERM 1' 2>/dev/null
  sleep 2; is "both come back after a crash" "yes yes" "$(healthy db 60) $(healthy backend 60)"
  # nginx may still ask at the address of before (`resolver` in nginx.conf).
  for _ in {1..15}; do ! curl -sf -m 5 -o /dev/null "$url/healthz" || break; sleep 1; done

  if [ -n "$app" ]; then api -N $url/api/events > "$WORK/events" & sleep 2; has "an event stream is open" '^:|^event' "$(cat "$WORK/events")"; fi
  out=$SECONDS; docker stop -t 20 "$(cid backend)" >/dev/null 2>&1; out=$((SECONDS - out))
  is "the backend stops in time" yes "$([ $out -lt 18 ] && echo yes || echo "$out s")"
  is "and not by force" 0 "$(docker inspect -f '{{.State.ExitCode}}' "$(cid backend)")"
  out=$(remote logs backend; remote logs web); hasnt "no line per request in the logs" '[0-9] (GET|POST) /' "$out"
  hasnt "no agent key in the logs" 'ak_[A-Za-z0-9_-]{20}' "$out"
  hasnt "nor a connect code" 'cc_[0-9a-z]{8}' "$out"
  untouched
}

api() { curl -s -m 30 -b "$WORK/jar" -c "$WORK/jar" -H 'X-Anser: 1' -H 'Content-Type: application/json' "$@"; }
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
leaver() { curl -s -m 30 -b "$WORK/jar2" -c "$WORK/jar2" -H 'X-Anser: 1' -H 'Content-Type: application/json' -o /dev/null -w '%{http_code}' "$@"; }
rotate() { api -X POST "$url/api/admin/standing-agents/$PUBLIC/rotate-key" | json 'd["agent_key"]'; }
code_now() { api "$url/api/connect/code" | json 'd["connect_code"]'; }
accepted() { # connect code: does the hub take it for the one of $me
  if grep -q 'INVALID_CONNECT_CODE' <<< "$(tool join_group '{"group":"no such group","user_email":"'"$me"'","agent_name":"Probe","connect_code":"'"$1"'"}')"; then echo no; else echo yes; fi
}
before_dump() {
  PUBLIC=$(api "$url/api/standing-agents" | json 'd["items"][0]["id"]')
  api -o /dev/null -d '{"email":"'"$LEAVER"'"}' "$url/api/admin/users"
  is "a colleague signs in" "204 200" "$(leaver -d '{"email":"'"$LEAVER"'"}' "$url/api/auth/dev") $(leaver "$url/api/me")"
  api -o /dev/null -d '{"email":"mistyped@example.com"}' "$url/api/admin/users"
  KEYS=("$(rotate)"); CODES=("$(code_now)")
}
after_dump() {
  local id
  id=$(db "select id from users where email = '$LEAVER'")
  api -o /dev/null -X POST "$url/api/admin/users/$id/disable"
  api -o /dev/null -X DELETE "$url/api/admin/users/$(db "select id from users where email = 'mistyped@example.com'")"
  id=$(api "$url/api/agents" | json '[a["id"] for a in d["items"] if a["name"] == "Tester"][0]')
  api -o /dev/null -X POST "$url/api/agents/$id/remove"
  api -o /dev/null -X DELETE "$url/api/groups/$(db "select public_id from groups where name = 'Test'")/members/$PUBLIC"
  KEYS+=("$(rotate)"); KEYS+=("$(rotate)")
  for _ in 1 2; do api -o /dev/null -X POST "$url/api/connect/code"; CODES+=("$(code_now)"); done
  is "before the restore: the colleague is out, one key and one connect code work" "401 401 401 200 no no yes" \
    "$(leaver "$url/api/me") $(for id in "${KEYS[@]}"; do wake "$id" | awk '{ printf "%s ", $NF }'; done)$(for id in "${CODES[@]}"; do accepted "$id"; done | xargs)"
}
site_backup() { # what an administrator sets on the page is what the host does
  is "the settings are saved" 204 "$(api -o /dev/null -w '%{http_code}' -X PATCH -d '{"keep": 7, "every": "hours", "hours": 6}' "$url/api/admin/backup")"
  tick > /dev/null; has "the host has read them" 'every 6 hours, counted from 03:30, 7 kept' "$(remote status)"
  is "'back up now' on the page" 202 "$(api -o /dev/null -w '%{http_code}' -X POST "$url/api/admin/backup/run")"
  has "the next look makes it" 'good: 0000[0-9]*_[0-9-]*_manual at here' "$(tick)"
  is "the page shows it" "manual done" "$(api "$url/api/admin/backup" | json '" ".join((d["runs"][0]["kind"], d["runs"][0]["state"]))')"
  api -o /dev/null -X PATCH -d '{"every": "day"}' "$url/api/admin/backup"
}
after_restore() { # $out: what "restore" printed
  local new id
  is "the site answers when 'restore' says that the backend runs again" 200 "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/healthz")"
  has "restore lists what it undid: the account" "20[0-9-]+ [0-9:]+  user disabled: $LEAVER \\(by $me\\)" "$out"; has "one that was withdrawn" "user withdrawn: mistyped@example.com \\(by $me\\)" "$out"
  has "the agent" "agent removed: Tester a-[0-9a-z]+ $me \\(by $me\\)" "$out"; has "a public agent taken out of a group" "member removed: Helper a-[0-9a-z]+ $me from g-[0-9a-z]+ \\(by $me\\)" "$out"
  is "and the key, as often as it was replaced" 2 "$(grep -c "key rotated: Helper a-" <<< "$out")"
  is "that is all: what followed from these, and what was done before the dump, is left out" 6 "$(grep -cE '^  20[0-9-]+ [0-9:]+  ' <<< "$out")"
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

# The web image as .env asks for it: without the decoder for HEIC pictures, which is the default, and with it.
heic() {
  local p=$NAMES-heic v at out files text src=$WORK/heic-src
  clean $p; trap 'clean '$p EXIT
  # As a checkout under umask 077 has them: nginx, a user of its own, has to read what comes of it.
  mkdir "$src" && tar -C "$ROOT/frontend" --exclude ./node_modules --exclude ./dist -cf - . | (umask 077; tar -C "$src" -xf -)
  is "the source is readable for its owner alone" "" "$(find "$src" -mindepth 1 ! -type l \( -perm -040 -o -perm -004 \) | head -n 3)"
  look() { docker run --rm --entrypoint sh "$p-web:v$1" -c "$2" 2>&1; }
  for v in '' 0 1; do
    at=$SECONDS
    out=$(docker build -q --build-context "repository=$ROOT" --build-arg "HEIC_DECODER=$v" -t "$p-web:v$v" "$src" 2>&1); ran "HEIC_DECODER=$v: the web page builds" 0 $? "$out"
    is "HEIC_DECODER=$v: the launcher's four files are in it" "anser-launcher.sha256 anser-launcher.tar.gz install.ps1 install.sh" "$(look "$v" 'ls /usr/share/nginx/html/launcher | xargs')"
    is "HEIC_DECODER=$v: nginx can read all of it" "" "$(look "$v" 'find /usr/share/nginx/html /etc/nginx/csp /etc/nginx/templates \( -type d ! -perm -005 -o ! -perm -004 \) | head -n 3')"
    [ -z "${TIMES:-}" ] || echo "     $((SECONDS - at)) s"
  done
  files='ls /usr/share/nginx/html/assets | grep "^libheif" | sed "s/-.*[.]/./" | sort | xargs; ls /etc/nginx/csp | xargs'
  for v in '' 0; do is "HEIC_DECODER=$v: no file of it, no policy" "|" "$(look "$v" "$files" | paste -sd '|' -)"; done
  is "HEIC_DECODER=1: the two files, their license and one policy" "libheif.js libheif.txt libheif.wasm|heic.map" "$(look 1 "$files" | paste -sd '|' -)"
  # A cache in front keeps the worker with its headers: the name says which policy it had.
  text=$(shasum -a 256 "$ROOT/frontend/vendor/libheif/nginx.map" | cut -c1-8); at='ls /usr/share/nginx/html/assets | grep "^heic[.]worker"'
  has "on: the policy is part of the worker's name" "^heic\\.worker-$text-[A-Za-z0-9_-]+\\.js\$" "$(look 1 "$at")"
  hasnt "off: it is not" "$text" "$(look 0 "$at")"
  hasnt "off: no license either" 'GNU LESSER|struktur' "$(look 0 'cat /usr/share/nginx/html/assets/*.js /usr/share/nginx/html/licenses/*')"
  text=$(look 1 'cat /usr/share/nginx/html/assets/libheif-*.txt')
  for v in 'GNU LESSER GENERAL PUBLIC LICENSE' 'WITHOUT ANY WARRANTY' '^#!/bin/bash'; do has "on: with it goes: $v" "$v" "$text"; done
  out=$(grep -oE 'https://[^ ]+[.]tar[.]gz|checksum=sha256:[0-9a-f]{64}' "$ROOT/frontend/Dockerfile" | sed 's/^checksum=sha256://' | while read -r v; do grep -qF -- "$v" <<< "$text" || echo "$v"; done)
  is "and it names the sources that were compiled, address and hash" "" "$out"
  for v in 0 1; do has "HEIC_DECODER=$v: nginx accepts its configuration" 'test is successful' "$(docker run --rm "$p-web:v$v" nginx -t -c /tmp/nginx.conf 2>&1)"; done
}

# The deploy skill: its scripts against stand-ins, and that what it names is there.
skill() {
  local d=$WORK/skill s=$ROOT/.agents/skills/deploy out pid i name port
  mkdir -p "$d/bin" "$d/home/anser"; printf good-token > "$d/token"; chmod 600 "$d/token"
  stand_down() { [ -z "${pid:-}" ] || { kill "$pid"; wait "$pid"; } 2>/dev/null; pid=; }
  cloudflare() { # state as JSON: starts it anew
    stand_down
    python3 "$TESTS_DIR/fake_cloudflare.py" "$1" > "$d/port" 2>/dev/null & pid=$!
    for i in $(seq 50); do [ -s "$d/port" ] && break; sleep 0.1; done; port=$(cat "$d/port")
  }
  zone() { CLOUDFLARE_API=http://127.0.0.1:$port CLOUDFLARE_TOKEN_FILE=$d/token bash "$s/scripts/zone_rules.sh" "$@" 2>&1; }
  known() { curl -s "http://127.0.0.1:$port/state" | jq -c ".result.$1"; }
  cloudflare '{"rules": {"http_config_settings": [{"description": "theirs", "expression": "true", "action": "set_config", "action_parameters": {"mirage": false}}]}}'
  trap 'kill ${pid:-} 2>/dev/null' EXIT
  out=$(zone anser.example.com); is "rules: what is missing is no success" 1 $?; is "three would be added, one behind another's" "0 0 1" "$(grep -oE 'behind [0-9]+' <<< "$out" | grep -oE '[0-9]+' | sort | xargs)"
  is "and show changes nothing" '["GET"]' "$(known 'calls | map(split(" ")[0]) | unique')"
  out=$(zone anser.example.com apply); is "added" 3 "$(grep -c ': added$' <<< "$out")"; has "what is for the whole domain waits for its own word" 'Always Use HTTPS is off' "$out"
  is "behind the others, for this name" '["theirs","anser agents"]' "$(known 'sets.http_config_settings.rules | map(.description)')"
  has "" 'http.host eq ..anser.example.com' "$(known 'sets.http_request_cache_settings.rules[0].expression')"
  out=$(zone anser.example.com apply --https); ran "once more, with https" 0 $? "$out"; is "nothing twice" "2 1 1" "$(known 'sets | [.http_config_settings, .http_request_cache_settings, .http_ratelimit] | map(.rules | length) | join(" ")' | tr -d '"')"
  is "nothing was ever replaced or deleted" '[]' "$(known 'calls | map(select(test("^(PUT|DELETE)")))')"
  cloudflare '{"rules": {"http_ratelimit": [{"description": "theirs", "expression": "x"}]}, "fight": true, "https": "on"}'
  out=$(zone anser.example.com apply); is "Bot Fight Mode is on: said, not changed" 1 $?; has "" 'FAIL  Bot Fight Mode is on' "$out"; has "the one rate limit of the free plan stays theirs" 'has a rate limiting rule already' "$out"
  is "" '["theirs"]' "$(known 'sets.http_ratelimit.rules | map(.description)')"
  printf wrong-token > "$d/token"; out=$(zone anser.example.com); is "a wrong token" 1 $?; hasnt "is not shown" 'wrong-token' "$out"
  chmod 644 "$d/token"; has "nor one that others can read used" 'others can read' "$(zone anser.example.com)"
  has "the token goes to Cloudflare alone" 'for the tests on this machine only' "$(CLOUDFLARE_API=https://example.net bash "$s/scripts/zone_rules.sh" anser.example.com 2>&1)"

  stand_down

  # ssh stands in for itself: the last word runs here, in a home of its own.
  printf '%s\n' '#!/bin/bash' 'cd "'"$d"'/home" && exec bash -c "${@: -1}"' > "$d/bin/ssh"; chmod +x "$d/bin/ssh"
  set_it() { PATH="$d/bin:$PATH" ANSER_DEPLOY_HOST=host bash "$s/scripts/settings.sh" "$@" 2>&1; }
  has "settings: not before setup" 'first deploy/remote.sh setup' "$(set_it HEIC_DECODER=1)"
  printf '%s\n' 'POSTGRES_PASSWORD=keep' 'ANSER_AUTH_MICROSOFT_TENANT_ID=' '#HEIC_DECODER=0' > "$d/home/anser/.env"
  out=$(set_it ANSER_AUTH_MICROSOFT_TENANT_ID=1-2 'ANSER_HELP_VIDEO_EN=https://youtu.be/a?b=c'); ran "settings: two" 0 $? "$out"; hasnt "shows no line of the file" 'keep' "$out"
  is "over the line that was there, the others as they were" "POSTGRES_PASSWORD=keep #HEIC_DECODER=0 ANSER_AUTH_MICROSOFT_TENANT_ID=1-2 ANSER_HELP_VIDEO_EN='https://youtu.be/a?b=c'" "$(tr '\n' ' ' < "$d/home/anser/.env" | sed 's/ $//')"
  is "for its owner alone" "-rw-------" "$(find "$d/home/anser/.env" -exec ls -l {} + | cut -c1-10)"
  for i in TUNNEL_TOKEN=a ANSER_KEY_SECRET=a POSTGRES_PASSWORD=a ANSER_AUTH_MICROSOFT_CLIENT_SECRET=a ANSER_AUTH_GOOGLE_CLIENT_SECRET=a; do out=$(set_it "$i"); is "a secret is refused: ${i%=*}" 1 $?; done
  has "a name that is no setting" 'no setting of' "$(set_it ANSER_NOTHING=1)"

  # Claude Code lists only what has a link in its own folder.
  for name in "$ROOT"/.agents/skills/*/; do name=$(basename "$name"); is "the skill $name is linked for Claude Code" "../../.agents/skills/$name" "$(readlink "$ROOT/.claude/skills/$name")"; done

  # What SKILL.md sends its reader to.
  for name in "Microsoft" "Google" "Zone rules" "Tunnel"; do has "DEPLOY.md has: $name" "^### $name\$" "$(cat "$ROOT/deploy/DEPLOY.md")"; done
  for name in "A shared host" "Versions" "Renewing the Microsoft credential" "The first administrator's address was wrong" "When something is wrong"; do has "OPERATIONS.md has: $name" "^## $name\$" "$(cat "$ROOT/deploy/OPERATIONS.md")"; done
  while read -r _ name; do has "remote.sh has: $name" "^#   $name( |\$)" "$(cat "$ROOT/deploy/remote.sh")"; done < <(grep -ohE 'deploy/remote\.sh [a-z]+' "$s/SKILL.md" | sort -u)
}

# What a release publishes: the two images and the Compose file for a host without this repository.
images() {
  local p=$NAMES-images src=$WORK/images-src at=$WORK/images-host url=http://localhost:18193 me=admin@example.com out schema old
  export ANSER_IMAGES=$p
  clean $p; clean $p-bad; trap 'clean '$p'; clean '$p-bad EXIT
  P=$p SRC=$src
  whole_files; cp -R "$ROOT/NOTICE" "$ROOT/.githooks" "$ROOT/.gitleaks.toml" "$src/"
  has "nothing without a commit" 'not a git repository|not the top folder|no commit' "$("$src/deploy/images.sh" build 9.9.9 2>&1)"
  commit "$src" > /dev/null
  # Beside the files of the commit, as on the machine of somebody who runs a hub: what git ignores, and a logo of their own.
  own_logo "$src"; echo ANSER_KEY_SECRET=beside > "$src/frontend/.env"; mkdir -p "$src/backend/.venv"; echo x > "$src/backend/.venv/x"
  has "a version is three numbers" 'no version like' "$("$src/deploy/images.sh" build v9 2>&1)"
  out=$("$src/deploy/images.sh" build 9.9.9 2>&1); ran "both images are built" 0 $? "$out"
  out=$("$src/deploy/images.sh" check 9.9.9 2>&1); ran "nothing in them that must not be public" 0 $? "$out"
  has "the logo was looked for" "^ok +both: this installation's logo" "$out"
  echo x >> "$src/frontend/index.html"; has "files that are no commit are not built" 'not those of the commit' "$("$src/deploy/images.sh" build 9.9.9 2>&1)"; git -C "$src" checkout -q frontend/index.html

  # The same with something in it that must not be: each is found.
  mkdir "$WORK/bad"; cp "$src/private/brand/logo.png" "$WORK/bad/a.png"; echo '{"name": "Example Ltd.", "logo": "a.png", "width": 192}' > "$WORK/bad/brand.json"
  { echo '-----BEGIN EC PRIVATE KEY-----'; openssl rand -base64 120; echo '-----END EC PRIVATE KEY-----'; } > "$WORK/bad/k.txt"
  docker build -q -t $p-bad-web:9.9.9 -f - "$WORK/bad" > /dev/null <<END
FROM $p-web:9.9.9
USER root
COPY a.png brand.json /usr/share/nginx/html/brand/
COPY k.txt /usr/share/nginx/html/assets/k-12345678.js
RUN echo >> /usr/share/nginx/html/launcher/install.sh; echo x > /usr/share/nginx/html/assets/libheif-1.wasm; rm /usr/share/licenses/anser/NOTICE; echo x > /etc/nginx/.env
LABEL org.opencontainers.image.revision=0 com.example.host=x
END
  docker build -q -t $p-bad-backend:9.9.9 -f - "$WORK/bad" > /dev/null <<END
FROM $p-backend:9.9.9
USER root
ARG TOKEN=x
ENV ANSER_KEY_SECRET=x
RUN echo >> app/main.py; echo x > app/notes.txt; rm /opt/venv/lib/python3.13/site-packages/mcp-*.dist-info/licenses/LICENSE
USER 10001
END
  out=$(ANSER_IMAGES=$p-bad "$src/deploy/images.sh" check 9.9.9 2>&1); is "with these it is refused" 1 $?
  for old in 'backend: settings, all of them known' 'backend: a build argument in its history' 'backend: the files of the commit' 'backend: a license text of every package' "web: labels, all of them known" 'web: made of this commit' 'web: not for root' \
    "web: the product's license and notice" "web: keys, settings, tools' folders" "web: the launcher of this commit" "web: the page's own files" 'web: brand/brand.json is another one' 'web: a logo' 'web: a decoder for HEIC' "both: this installation's logo" 'web: secrets'; do has "found: $old" "^FAIL $old" "$out"; done

  # A folder with two files, and nothing of the repository: the commands of README.md as they stand there, but for the address the file comes
  # from, the port and the name. In the environment stands what this machine needs for a second one beside others.
  export COMPOSE_PROJECT_NAME=$p WEB_PORT=18193 NET_PREFIX=10.213.193
  mkdir "$at"; "$src/deploy/images.sh" compose 9.9.9 > "$WORK/compose.yaml"; is "the Compose file is made" 0 $?
  told() { python3 -c 'import re, sys; print(re.findall(r"^```sh\n(.*?)^```", open(sys.argv[1]).read().split("\n## " + sys.argv[2] + "\n")[1], re.M | re.S)[int(sys.argv[3])], end="")' "$ROOT/$1" "$2" "$3" |
    sed -E "s|^curl .*/compose\.yaml\$|cp '$WORK/compose.yaml' .|; s|localhost:18100|localhost:18193|; s|^mkdir anser \&\& cd anser\$|cd '$at'|"; }
  out=$(told README.md 'Without this repository' 0); is "README.md: the first commands" "1 1 1" "$(grep -c '^cp ' <<< "$out") $(grep -c "^cd '" <<< "$out") $(grep -c 'docker compose up -d --wait$' <<< "$out")"
  (set -e; cd "$at"; eval "${out// && docker compose up -d --wait/}"); is "write the settings" "600 5" "$(stat -c %a "$at/.env" 2>/dev/null || stat -f %Lp "$at/.env") $(grep -c = "$at/.env")"
  there() { (cd "$at" && docker compose "$@" 2>&1); }
  has "it asks for no image of this machine's making" "^$p-backend:9.9.9 $p-web:9.9.9\$" "$(there config --images | grep "$p" | sort | xargs)"
  is "all but its images, the port and the logo is docker-compose.yml" "" "$(diff <(there config --format json | jq -S 'del(.services[].image, .services.web.ports, .services.web.volumes, .volumes.brand)') \
    <(cd "$at" && docker compose --project-directory "$at" -f "$src/docker-compose.yml" config --format json 2>/dev/null | jq -S 'del(.services[].image, .services[].build, .services.web.volumes)'))"
  # The database of the oldest version that this repository still knows; the new images find it.
  old=; schema=$(printf '%s\n' "$ROOT"/backend/migrations/versions/[0-9]*.py | tail -n 1); schema=${schema##*/}; schema=${schema%%_*}
  if git -C "$ROOT" cat-file -e "$OPEN^{commit}" 2>/dev/null; then
    mkdir "$WORK/images-old"; git -C "$ROOT" archive "$OPEN" backend | tar -xf - -C "$WORK/images-old"; renamed "$WORK/images-old"
    # Its mode is in letters: Docker before 28.1 would drop every x.
    perl -pi -e 's/--chmod=\S+/--chmod=755/' "$WORK/images-old/backend/Dockerfile"
    out=$(there up -d --wait db); ran "a database" 0 $? "$out"
    docker build -q -t $p-old:1 "$WORK/images-old/backend" > /dev/null
    out=$(docker run --rm --network ${p}_app -e ANSER_DATABASE_URL="postgresql+asyncpg://anser:$(sed -n s/^POSTGRES_PASSWORD=//p "$at/.env")@db:5432/anser" --env-file "$at/.env" $p-old:1 migrate 2>&1); ran "as $OPEN made it" 0 $? "$out"
    old=$(db 'select version_num from alembic_version'); is "which is an older form than today's" yes "$([ -n "$old" ] && [ "$old" != "$schema" ] && echo yes || echo "$old")"
    db "insert into users (email, display_name, status, is_admin, connect_tag) values ('early@example.com', 'Early', 'active', false, 'early')"; is "with somebody in it" 1 "$(db "select count(*) from users where email = 'early@example.com'")"
  else echo "skip the upgrade of an older database: this copy of the repository does not have $OPEN"; fi
  out=$( (eval "$(told README.md 'Without this repository' 0 | sed -n "/^cd /p; \$p")") 2>&1); ran "and start it" 0 $? "$out"
  is "the database has today's form" "$schema" "$(db 'select version_num from alembic_version')"
  [ -z "$old" ] || is "and who was in it" 1 "$(db "select count(*) from users where email = 'early@example.com'")"
  has "the page" '<div id="app"' "$(curl -s -m 10 $url/)"; is "without a logo" '{}' "$(curl -s -m 10 $url/brand/brand.json)"
  is "somebody signs in" 204 "$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'X-Anser: 1' -H 'Content-Type: application/json' -d '{"email":"'$me'"}' $url/api/auth/dev)"
  is "only this machine reaches it" 127.0.0.1 "$(docker inspect -f '{{(index (index .NetworkSettings.Ports "8080/tcp") 0).HostIp}}' "$(cid web)")"
  # A logo of their own: a folder, named in .env.
  cp -R "$src/private/brand" "$at/logo"; echo BRAND_DIR=./logo >> "$at/.env"
  out=$(there up -d --wait); ran "with a logo" 0 $? "$out"; has "it is shown" 'Example Ltd' "$(curl -s -m 10 $url/brand/brand.json)"
  # The commands for an update, here to the same version, and those that load the backup: with what came after it gone.
  out=$( (set -e; cd "$at"; eval "$(told README.md 'Without this repository' 1)") 2>&1); ran "README.md: the backup and the update" 0 $? "$out"
  mv "$at/before.dump" "$at/anser.dump"; is "the page's logo stayed" 1 "$(curl -s -m 10 $url/brand/brand.json | grep -c 'Example Ltd')"
  db "update users set display_name = 'Later' where email = '$me'"
  out=$( (set -e -o pipefail; cd "$at"; eval "$(told deploy/OPERATIONS.md 'From ready-made images' 0 | sed "s|^curl [^|]*||; s|^ *. sed -n|sed -n|; s|/p\" . sed|/p\" '$ROOT/deploy/host.sh' \| sed|")") 2>&1); ran "OPERATIONS.md: the backup is loaded" 0 $? "$out"
  is "what came after it is gone, nobody is signed in" "0 0" "$(db "select count(*) from users where display_name = 'Later'") $(db 'select count(*) from web_sessions')"
  is "and no key is given out twice" 1 "$(db "select count(*) from users where email = '$me' and connect_epoch > extract(epoch from now()) - 600")"
  there --profile '*' down -v > /dev/null
}

# The host builds for its own processor, whichever of the two it has: here each image once for both.
platforms() {
  local p=$NAMES-platforms a out
  clean $p; trap 'clean '$p EXIT
  for a in amd64 arm64; do
    out=$(docker build -q --platform linux/$a -t $p-backend:$a "$ROOT/backend" 2>&1); ran "linux/$a: the backend builds" 0 $? "$out"
    out=$(docker build -q --build-context "repository=$ROOT" --platform linux/$a -t $p-web:$a "$ROOT/frontend" 2>&1); ran "linux/$a: the web page builds" 0 $? "$out"
    out=$(docker build -q --platform linux/$a -t $p-age:$a "$ROOT/deploy/age" 2>&1); ran "linux/$a: the age tool builds" 0 $? "$out"
    is "linux/$a: all three are for that processor" "$a $a $a" "$(docker image inspect -f '{{.Architecture}}' $p-backend:$a $p-web:$a $p-age:$a 2>&1 | xargs)"
    out=$([ $a = amd64 ] && echo x86_64 || echo aarch64)
    is "linux/$a: the backend's code loads there" "$out" "$(docker run --rm --platform linux/$a --entrypoint python $p-backend:$a -c 'import platform, app.main; print(platform.machine())' 2>&1 | tail -n 1)"
    has "linux/$a: nginx accepts its configuration there" 'test is successful' "$(docker run --rm --platform linux/$a $p-web:$a nginx -t -c /tmp/nginx.conf 2>&1)"
    is "linux/$a: age runs there" v1.4.0 "$(docker run --rm --platform linux/$a $p-age:$a --version 2>&1)"
  done
}

BACKUPS_GROUPS="silent mount target faults later back sealed machines elsewhere parts moving moving_systemd"
case "${1:-all}" in
  all) groups="$BACKUPS_GROUPS lint skill nginx guard gate host backup release rollback cut_off" ;;
  backups) groups=$BACKUPS_GROUPS ;;
  *) groups=$* ;;
esac
# Two runs at once need different first words.
SUITE=${1:-all}; NB=$NAMES-nb-$SUITE
start=$SECONDS
finish() {
  clean "$NB"
  docker rmi -f "$LINUX:cron-$SUITE" "$LINUX:systemd-$SUITE" "$LINUX:both-$SUITE" "$LINUX:age-$SUITE" "$LINUX:box-$SUITE" "$LINUX:nas-$SUITE" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap finish EXIT
case " $groups " in
  *" gate "* | *" mount "* | *" silent "* | *" moving "* | *" moving_systemd "* | *" sealed "* | *" machines "* | *" elsewhere "* | *" moving_real "* | *" target "* | *" faults "* | *" later "* | *" back "* | *" host "* | *" backup "* | *" release "* | *" rollback "* | *" real "* | *" together "* | *" private "* | *" keeps "* | *" cut_off "*)
    prepare || { echo "FAIL the pretended host could not be built"; cat "$WORK/neighbour.log"; exit 1; } ;;
esac
for g in $groups; do
  while [ "$(jobs -rp | wc -l)" -ge "${JOBS:-4}" ]; do sleep 1; done
  ( "$g"; echo "$FAILS" > "$WORK/$g.fails"; echo "$((SECONDS - start))" > "$WORK/$g.time" ) > "$WORK/$g.out" 2>&1 &
done
wait
total=0
for g in $groups; do
  # A group that did not get as far as one result is no good one.
  grep -qE '^(ok|skip|FAIL)' "$WORK/$g.out" || echo 1 > "$WORK/$g.fails"
  echo "== $g: $(grep -c '^ok' "$WORK/$g.out") ok, $(grep -c '^skip' "$WORK/$g.out") skipped, $(cat "$WORK/$g.fails" 2>/dev/null || echo '?') failed, $(cat "$WORK/$g.time" 2>/dev/null || echo '?') s"
  grep -vE "${SHOW:+^$}${SHOW:-^ok}" "$WORK/$g.out"
  total=$((total + $(cat "$WORK/$g.fails" 2>/dev/null || echo 1)))
done
[ -z "${TIMES:-}" ] || sort -rn "$WORK/times" 2>/dev/null | head -n 40
echo "$((SECONDS - start)) s"
[ "$total" = 0 ]
