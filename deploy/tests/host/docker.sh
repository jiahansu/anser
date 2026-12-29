#!/bin/sh
# In front of the real docker: notes every command the host's user gives, so that run.sh can show what they touched.
# Line: the Compose project of the environment, for "exec" the project of the container it enters, the arguments.
real=/usr/local/libexec/docker/docker
into=
if [ "${1:-}" = exec ]; then
  name='' skip=1
  for word in "$@"; do
    if [ "$skip" = 1 ]; then skip=0; continue; fi
    case "$word" in -e | -u | -w) skip=1 ;; -*) ;; *) name=$word; break ;; esac
  done
  into=$("$real" inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$name" 2> /dev/null || true)
fi
printf '%s %s %s\n' "${COMPOSE_PROJECT_NAME:--}" "${into:--}" "$(printf '%s' "$*" | tr '\n' ' ')" >> /var/log/docker-commands.log
# What a test lets happen just before a command, or just after it.
[ ! -x /etc/docker-before ] || /etc/docker-before "$*" < /dev/null > /dev/null 2>&1
[ -x /etc/docker-after ] || exec "$real" "$@"
"$real" "$@"
c=$?
/etc/docker-after "$*" < /dev/null > /dev/null 2>&1
exit $c
