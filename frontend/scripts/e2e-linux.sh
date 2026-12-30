#!/usr/bin/env bash
# The page tests in a Linux container, as GitHub runs them: npm run test:e2e:linux [-- <arguments of playwright test>]
# Of the files as they are, uncommitted ones too. The container mounts nothing and is removed; after a failure the traces are in
# frontend/test-results/linux/. WORKERS: browsers at a time.
set -euo pipefail
cd "$(dirname "$0")/../.."
version=$(node -p 'require("./frontend/package-lock.json").packages["node_modules/@playwright/test"].version')
name=anser-dev-pages-$$
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker create -i --init --ipc=host --name "$name" -w /w -e CI=1 -e E2E_BROWSER "mcr.microsoft.com/playwright:v$version-noble" \
  bash -c 'tar -x && cd frontend && npm ci --no-audit --no-fund --loglevel=error && exec npx playwright test "$@"' - "--workers=${WORKERS:-8}" "$@" >/dev/null
result=0
git ls-files -z --cached --others --exclude-standard | while IFS= read -r -d '' file; do if [ -f "$file" ]; then printf '%s\0' "$file"; fi; done |
  COPYFILE_DISABLE=1 tar --no-xattrs --null -T - -c | docker start -ai "$name" || result=$?
if [ "$result" != 0 ]; then
  rm -rf frontend/test-results/linux && mkdir -p frontend/test-results
  docker cp -q "$name:/w/frontend/test-results" frontend/test-results/linux 2>/dev/null && echo "traces: frontend/test-results/linux/" || true
fi
exit "$result"
