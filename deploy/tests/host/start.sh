#!/bin/sh
# First process of the pretended host, as root: what a machine's administrator has done before we come.
#   HOST_HOME   the home folder of the user "deploy" (a volume, mounted where the Docker engine has it)
#   HOST_ENV    variables for every SSH session, as "NAME=value NAME=value": what an account's own settings may hold
#   HOST_HOOK   "project=<name> files=<file>:<file>" for /etc/yanshu-test, which deploy/host.sh reads: the name
#               of the Compose project before .env exists, and Compose files to lay over a release's own
set -eu
groupadd -o -g "$(stat -c %g /mnt/docker.sock)" docker
usermod -aG docker ${HOST_HOME:+-d "$HOST_HOME"} deploy > /dev/null
if [ -n "${HOST_HOME:-}" ]; then
  cp -a /home/deploy/. "$HOST_HOME/"
  chown deploy:deploy "$HOST_HOME"
fi
[ -z "${HOST_ENV:-}" ] || echo "SetEnv $HOST_ENV" >> /etc/ssh/sshd_config.d/yanshu-test.conf
# shellcheck disable=SC2086
[ -z "${HOST_HOOK:-}" ] || printf '%s\n' $HOST_HOOK > /etc/yanshu-test
ln -sf /mnt/docker.sock /run/docker.sock
# Without systemd cron is a daemon of its own, which a test can stop; with it, one of its services. It is there, but holds
# still: the backup job looks every minute, and a test starts it itself. "pkill -CONT -x cron" lets it go.
if command -v cron > /dev/null && [ "${1:-}" != /sbin/init ]; then cron; pkill -STOP -x cron; fi
exec "$@"
