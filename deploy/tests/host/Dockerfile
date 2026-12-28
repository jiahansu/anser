# Plays the deployment host in run.sh: Ubuntu's GNU tools and bash, OpenSSH's server, rsync, and the Docker CLI with the
# Compose and buildx plugins, which talks to the Docker engine of the machine that runs the tests (its socket is mounted
# at /mnt/docker.sock). The user "deploy" is in the group of that socket and has no other right. The same image plays the
# machine that backups go to.
#   --target cron      cron; no systemd
#   --target systemd   systemd as the first process, with user sessions and a stand-in docker.service; no cron
#   --target both      systemd, and cron as one of its services: what most servers have
FROM docker:29.10.2-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS docker

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl fuse3 iproute2 iptables openssh-server openssl rsync sshfs \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 1001 --create-home --shell /bin/bash deploy \
    && echo user_allow_other >> /etc/fuse.conf \
    && mkdir -p /etc/ssh/keys /run/sshd /usr/local/libexec/docker \
    && printf 'AuthorizedKeysFile /etc/ssh/keys/%%u\nPasswordAuthentication no\n' > /etc/ssh/sshd_config.d/yanshu-test.conf \
    && install -m 666 /dev/null /var/log/docker-commands.log
COPY --from=docker /usr/local/bin/docker /usr/local/libexec/docker/docker
COPY --from=docker /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins
COPY --chmod=755 docker.sh /usr/local/bin/docker
COPY --chmod=755 start.sh /start.sh
ENTRYPOINT ["/start.sh"]

FROM base AS cron
RUN apt-get update && apt-get install -y --no-install-recommends cron && rm -rf /var/lib/apt/lists/*
CMD ["sleep", "infinity"]

FROM base AS systemd
ENV container=docker
RUN apt-get update \
    && apt-get install -y --no-install-recommends dbus dbus-user-session libpam-systemd systemd systemd-sysv \
    && rm -rf /var/lib/apt/lists/* \
    && printf '[Unit]\nDescription=Stand-in for the Docker service of a real host\n\n[Service]\nExecStart=/bin/sleep infinity\n\n[Install]\nWantedBy=multi-user.target\n' \
       > /etc/systemd/system/docker.service \
    && mkdir -p /etc/systemd/user/yanshu-backup.timer.d /etc/systemd/system/cron.service.d \
    && printf '# A test starts the job itself.\n[Timer]\nOnCalendar=\nOnCalendar=2100-01-01\n' > /etc/systemd/user/yanshu-backup.timer.d/test.conf \
    && printf '[Service]\nExecStartPost=/bin/kill -STOP $MAINPID\n' > /etc/systemd/system/cron.service.d/test.conf \
    && systemctl enable docker.service \
    && systemctl mask getty.target console-getty.service \
    && printf 'L+ /run/docker.sock - - - - /mnt/docker.sock\nd /run/sshd 0755 root root\n' > /etc/tmpfiles.d/yanshu-test.conf
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]

FROM systemd AS both
RUN apt-get update && apt-get install -y --no-install-recommends cron && rm -rf /var/lib/apt/lists/*
