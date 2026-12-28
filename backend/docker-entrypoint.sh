#!/bin/sh
set -eu

# "migrate": the one-off that "remote.sh up" runs before it swaps the containers; a failure leaves the old version serving.
if [ "${1:-}" = migrate ]; then
  # Nothing to upgrade, yet another form than the code: somebody edited a migration that is installed here. Only asked
  # then: a check that fails after an upgrade would leave a changed schema, and no way back recorded for it.
  at=$(alembic current)
  case "$at" in *"(head)"*) exec alembic check ;; esac
  exec alembic upgrade head
fi

# Here too, for a local run and for an older dump that was restored; at the newest schema it does nothing.
alembic upgrade head

# One worker: held calls and event streams are woken inside the process.
# Trusted proxies come from FORWARDED_ALLOW_IPS (docker-compose.yml). Keep-alive outlasts nginx's 60 s.
# YANSHU_DUMP_ACCESS works in nginx.conf: uvicorn would write query strings, and with them Microsoft's sign-in code.
exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --proxy-headers --no-server-header --no-access-log \
  --timeout-keep-alive 75 --timeout-graceful-shutdown 10
