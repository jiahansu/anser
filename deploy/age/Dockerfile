# The age tool, for dumps encrypted to a public key (BACKUP_AGE_RECIPIENT). No network, no files: stdin to stdout.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache age=1.4.0-r0
USER 65534
ENTRYPOINT ["age"]
