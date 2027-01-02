#!/bin/bash
# The images that a release publishes, and the Compose file that runs them where this repository is not (doc/architecture.md, section 11).
# .github/workflows/release.yml calls the same commands. Nothing here pushes. "remote.sh" has no part in it: a host of ours builds its own.
#
#   images.sh build <version>      both images from the commit HEAD, for this machine's processor
#   images.sh check <version>      refuses what must not be public: read from the finished images, not from the sources
#   images.sh list <version>       for a person to read: settings, labels, history and files of both
#   images.sh compose <version>    prints the Compose file, made from docker-compose.yml
#   images.sh names <version>      the names of both
#
# <version>: like 1.2.3. ANSER_IMAGES: the first part of the names, "-backend" and "-web" follow; else GitHub's registry, named like the repository.
# Needs Docker with BuildKit, git, Git LFS; "check" also jq and gitleaks.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SOURCE=$(sed -n "s/^export const SOURCE = '\(.*\)'\$/\1/p" "$ROOT/frontend/src/lib/versions.ts")
IMAGES=${ANSER_IMAGES:-ghcr.io/${SOURCE#https://github.com/}}
LEGAL=/usr/share/licenses/anser
die() { echo "ERROR: $*" >&2; exit 1; }
usage() { sed -n '6,10s/^#   //p' "$0" >&2; exit 2; }
[ $# = 2 ] || usage
V=$2
[[ $V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "$V is no version like 1.2.3"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/anser-images.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# Out of git, not from the folder: what lies beside the files of the commit cannot get in.
written_out() {
  cd "$ROOT"
  [ "$(deploy/snapshot.sh snapshot)" = "$(deploy/snapshot.sh head)" ] || die "the files here are not those of the commit:
$(deploy/snapshot.sh changes)"
  GIT_INDEX_FILE=$TMP/index git read-tree HEAD
  GIT_INDEX_FILE=$TMP/index git ls-files -z -- .dockerignore backend frontend launcher LICENSE NOTICE | GIT_INDEX_FILE=$TMP/index git checkout-index -z --stdin --prefix="$TMP/src/"
  ! grep -rlE '^version https://git-lfs\.github\.com/spec/v1' "$TMP/src/frontend/src" "$TMP/src/frontend/public" || die "Git LFS did not put the real files in place of these: git lfs pull"
}

build() {
  local part with
  written_out
  mkdir "$TMP/legal"; cp "$TMP/src/LICENSE" "$TMP/src/NOTICE" "$TMP/legal/"
  for part in backend web; do
    with=(); [ $part = backend ] || with=(--build-context "repository=$TMP/src")
    # No provenance: it would be a second, unread part of what is published.
    docker build -q --provenance=false ${with[@]+"${with[@]}"} --build-arg VERSION="$V" -t "$IMAGES-$part:$V-plain" "$TMP/src/$([ $part = web ] && echo frontend || echo backend)" > /dev/null
    docker build -q --provenance=false -t "$IMAGES-$part:$V" -f - "$TMP/legal" > /dev/null <<END
FROM $IMAGES-$part:$V-plain
COPY --chmod=755 LICENSE NOTICE $LEGAL/
LABEL org.opencontainers.image.title="Anser: $part" \\
      org.opencontainers.image.source="$SOURCE" \\
      org.opencontainers.image.revision="$(git -C "$ROOT" rev-parse HEAD)" \\
      org.opencontainers.image.licenses="Apache-2.0"
END
    docker rmi "$IMAGES-$part:$V-plain" > /dev/null
    echo "$IMAGES-$part:$V $(docker image inspect -f '{{.Architecture}} {{.Id}}' "$IMAGES-$part:$V")"
  done
}

# What is set in an image and how it was made, and the name of every file: settings, labels, history, files.
facts() { # part
  local image=$IMAGES-$1:$V box
  docker image inspect "$image" > "$TMP/$1.json" 2>/dev/null || die "$image is not here: images.sh build $V"
  docker history --no-trunc --format '{{.CreatedBy}}' "$image" > "$TMP/$1.history"
  box=$(docker create "$image")
  docker export "$box" > "$TMP/$1.tar"; docker rm "$box" > /dev/null
  tar -tf "$TMP/$1.tar" | sed -n '/\/$/!p' | sort > "$TMP/$1.files"
}
FAILS=0
no() { echo "FAIL $*"; FAILS=$((FAILS + 1)); }
none() { if [ -n "$2" ]; then no "$1:"; head -n 10 <<< "$2" | cut -c1-200 | sed 's/^/     /'; else echo "ok   $1"; fi; } # what must not be, what was found
unpack() { mkdir -p "$TMP/$1"; tar -C "$TMP/$1" -xf "$TMP/$1.tar" "${@:2}"; } # part, folders

# Whole lists, not a search for bad names: a file that nobody thought of is found, too. "2>&1": a diff that fails says so there, and found nothing.
check() {
  local part file logo brand packed h=usr/share/nginx/html
  written_out
  facts backend; facts web
  unpack backend srv; unpack web $h etc/nginx

  for part in backend web; do
    none "$part: settings, all of them known" "$(jq -r '.[0].Config.Env[]' "$TMP/$part.json" | grep -vE '^(PATH|LANG|GPG_KEY|PYTHON_VERSION|PYTHON_SHA256|PYTHONPATH|PYTHONUNBUFFERED|PYTHONDONTWRITEBYTECODE|(NGINX|PKG|DYNPKG|NJS|ACME)_(VERSION|RELEASE)|NGINX_(ENVSUBST_OUTPUT_DIR|ENVSUBST_FILTER|ENTRYPOINT_QUIET_LOGS)|ANSER_(VERSION|TUNNEL_IP|DUMP_ACCESS|LIMIT_MCP|LIMIT_EVENTS|FILE_MAX_MB|API_TIMEOUT))=')"
    none "$part: labels, all of them known" "$(jq -r '.[0].Config.Labels | keys[]' "$TMP/$part.json" | grep -vxE 'maintainer|org\.opencontainers\.image\.(title|source|revision|licenses|version)')"
    none "$part: made of this commit, as this version" "$(jq -r '.[0].Config.Labels | ."org.opencontainers.image.revision" + " " + ."org.opencontainers.image.version"' "$TMP/$part.json" | grep -vxF "$(git -C "$ROOT" rev-parse HEAD) $V")"
    none "$part: not for root" "$(jq -r '.[0].Config.User' "$TMP/$part.json" | grep -vxE '10001|101')"
    none "$part: a build argument in its history" "$(grep -oE '^(RUN \|[0-9]+ .*|ARG .*)' "$TMP/$part.history" | grep -vxE "ARG (VERSION=${V//./\\.}|HEIC_DECODER=?0?)")"
    none "$part: the product's license and notice" "$(printf '%s\n' "${LEGAL#/}/LICENSE" "${LEGAL#/}/NOTICE" | grep -vxFf "$TMP/$part.files")"
    # The first four lie in the images that ours stand on: public certificates and a folder of the system.
    none "$part: keys, settings, tools' folders" "$(grep -E '(^|/)(\.env[^/]*|\.git|\.ssh|\.anser|\.yanshu|private|api_test|e2e_test|node_modules|id_(rsa|ecdsa|ed25519)[^/]*|\.npmrc|\.netrc)(/|$)|\.(pem|key|p12|pfx|jks)$' "$TMP/$part.files" | grep -vE '^(etc/ssl[^/]*/|usr/lib/ssl/|usr/share/ca-certificates/|usr/local/lib/python3)')"
  done

  none "backend: the files of the commit, each as it is there, and no other" "$(diff <(cd "$TMP/backend/srv" && find . -type f -exec shasum -a 256 {} + | sort -k2) \
    <(cd "$TMP/src/backend" && find app migrations alembic.ini docker-entrypoint.sh pyproject.toml uv.lock -type f ! -name '*.md' -exec shasum -a 256 {} + | sed 's|  |  ./|' | sort -k2) 2>&1)"
  none "backend: a license text of every package" "$(docker run --rm -i --network none --entrypoint python "$IMAGES-backend:$V" - <<'END'
from importlib.metadata import distributions

for package in distributions():
    if not any(".dist-info/" in str(file) and any(word in file.name.lower() for word in ("licen", "copying", "notice")) for file in package.files or []):
        print(package.metadata["Name"])
END
)"

  # Packed once more, apart from the build: a release gives the same files.
  packed=$(tar -C "$TMP/src" -cf - LICENSE launcher | docker run --rm -i --entrypoint bash "$(sed -n 's/^FROM \(node:[^ ]*\) AS node$/\1/p' "$TMP/src/frontend/Dockerfile")" -c 'mkdir /tmp/src && cd /tmp/src && tar -xf - && launcher/pack.sh /tmp/out 2> /tmp/said || { cat /tmp/said >&2; exit 1; }')
  none "web: the launcher of this commit, as a release has it" "$(diff - "$TMP/web/$h/launcher/anser-launcher.sha256" <<< "$packed" 2>&1
    diff <(echo "$packed") <(cd "$TMP/web/$h/launcher" && shasum -a 256 install.ps1 install.sh anser-launcher.tar.gz | sed 's/  install\./  anser-launcher-install./') 2>&1)"
  none "web: the page's own files and what the build made, no other" "$(diff <(cd "$TMP/web/$h" && find . -type f | sed -E 's/^(\.\/assets\/).*-[A-Za-z0-9_-]{8}\.(js|css|woff2|svg|png)$/\1/' | sort -u) \
    <({ (cd "$TMP/src/frontend/public" && find . -type f); printf '%s\n' ./index.html ./assets/ ./licenses/packages.txt ./launcher/install.sh ./launcher/install.ps1 ./launcher/anser-launcher.tar.gz ./launcher/anser-launcher.sha256; } | sort -u) 2>&1)"
  for file in brand/brand.json licenses/noto-sans.txt licenses/lobe-icons.txt; do cmp -s "$TMP/web/$h/$file" "$TMP/src/frontend/public/$file" || no "web: $file is another one"; done
  none "web: a logo" "$(jq -c 'select(. != {})' "$TMP/web/$h/brand/brand.json")"
  none "web: a decoder for HEIC" "$(grep -iE 'libheif|libde265|nginx/csp/.' "$TMP/web.files")"
  cmp -s "$TMP/web/etc/nginx/templates/nginx.conf.template" "$TMP/src/frontend/nginx.conf" || no "web: nginx.conf is another one"

  # The logo of the installation that this machine works for, under whatever name.
  brand=$("$ROOT/deploy/private.sh" brand)
  if [ -n "$brand" ]; then
    logo=$(find "$brand" -type f ! -name '.*' -exec shasum -a 256 {} + | cut -c1-64)
    none "both: this installation's logo" "$(find "$TMP/backend" "$TMP/web" -type f -exec shasum -a 256 {} + | grep -F "$logo")"
  fi

  # Ionic gives each piece of a component a number of 40 digits, which looks like a key.
  # shellcheck disable=SC2016
  printf '%s\n' '[extend]' "path = '$ROOT/.gitleaks.toml'" '[[allowlists]]' 'regexTarget = "line"' 'regexes = ["""key:`[0-9a-f]{40}`"""]' > "$TMP/rules.toml"
  # Of what the images say, our part: the steps after the last one of the image below, and the settings without its fingerprints.
  mkdir "$TMP/said"
  for part in backend web; do
    sed '/^CMD \["python3"\]$/,$d; /^CMD \["nginx" "-g" "daemon off;"\]$/,$d' "$TMP/$part.history" > "$TMP/said/$part.history"
    [ "$(wc -l < "$TMP/said/$part.history")" -lt "$(wc -l < "$TMP/$part.history")" ] || no "$part: where the image below ends is not known any more: its last CMD changed"
    jq '.[0].Config | .Env |= map(select(test("^(GPG_KEY|PYTHON_SHA256)=") | not))' "$TMP/$part.json" > "$TMP/said/$part.settings"
  done
  for file in backend web said; do none "$file: secrets" "$(gitleaks dir "$TMP/$file" -c "$TMP/rules.toml" --no-banner --log-level error --redact -v --ignore-gitleaks-allow 2>&1 | grep -E '^(RuleID|File)' | sed "s|$TMP/||")"; done
  # Each word by itself, as in a text: the rules know an address by what stands around it.
  cat "$TMP"/said/* | tr '="' '  ' > "$TMP/words"
  none "both: a word that is internal here" "$("$ROOT/.githooks/guard" message "$TMP/words" 2>&1 | grep -E '^(RuleID|STOPPED)' | sort -u)"
  [ "$FAILS" = 0 ] || die "$FAILS of these must not be public"
}

list() {
  local part
  for part in backend web; do
    facts $part
    echo "===== $IMAGES-$part:$V ====="
    jq '.[0] | {Architecture, Size, Config}' "$TMP/$part.json"
    echo "--- history, the last step first"; cat "$TMP/$part.history"
    echo "--- files: $(wc -l < "$TMP/$part.files" | xargs)"; cat "$TMP/$part.files"
  done
}

# docker-compose.yml as it is, but for what needs this repository: nothing is kept twice. A place that is not found there stops it.
compose() {
  python3 - "$ROOT/docker-compose.yml" "$IMAGES" "$V" <<'END'
import re
import sys

source, images, version = sys.argv[1:]
text = open(source).read()


def change(what: str, to: str, times: int = 1) -> None:
    global text
    text, found = re.subn(what, lambda _: to, text, flags=re.MULTILINE)
    if found != times:
        sys.exit(f"ERROR: {found} places instead of {times} in docker-compose.yml: {what}")


change(r"\A(#.*\n)+", f"""\
# Anser {version}, from ready-made images. Alone in a folder with a file .env beside it, both only for you to read:
#   docker compose up -d --wait
# The settings and what they mean: .env.example of the same version. A new version: its compose.yaml over this one, then the same
# command; the database is upgraded at the start. Back it up before: README.md, "Without this repository".
# Made by deploy/images.sh from docker-compose.yml.
""")
for part in ("backend", "web"):
    change(rf"^    image: \$\{{COMPOSE_PROJECT_NAME\}}-{part}:.*\n    build:\n(      .*\n)+", f"    image: {images}-{part}:{version}\n")
# Not in a public image: the tool of deploy/backup.sh.
change(r"^  # Not part of the running stack: backups go through it.*\n  age:\n(    .*\n)+\n", "")
# From the folder of a logo, or, without one, what the image has there.
change(r"^      - \$\{BRAND_DIR:-\./frontend/public/brand\}:", "      - ${BRAND_DIR:-brand}:")
change(r"^  files:\Z|^  files:\n\Z", "  files:\n  brand:\n")
change(r"^    networks: \[edge, app\]\n", """\
    # This machine only. The tunnel needs no port, a proxy of your own does.
    ports: ["127.0.0.1:${WEB_PORT:-18100}:8080"]
    networks: [edge, app]
""")
if re.search(r"^ *build:|\./(deploy|frontend|backend)", text, re.MULTILINE):
    sys.exit("ERROR: something of docker-compose.yml still needs the repository")
print(text, end="")
END
}

case $1 in build) build ;; check) check ;; list) list ;; compose) compose ;; names) printf '%s\n' "$IMAGES-backend:$V" "$IMAGES-web:$V" ;; *) usage ;; esac
