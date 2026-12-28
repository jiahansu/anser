#!/bin/sh
# In front of the real docker: notes every command the host's user gives, so that run.sh can show what they touched.
# Line: the Compose project of the environment, for "exec" the project of the container it enters, the arguments.
real=/usr/local/libexec/docker/docker
into=
if [ "${1:-}" = exec ]; then into=$("$real" inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "${2:-}" 2> /dev/null || true); fi
printf '%s %s %s\n' "${COMPOSE_PROJECT_NAME:--}" "${into:--}" "$(printf '%s' "$*" | tr '\n' ' ')" >> /var/log/docker-commands.log
exec "$real" "$@"
