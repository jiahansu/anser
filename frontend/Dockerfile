# Raising a pin: deploy/OPERATIONS.md, "Every quarter". The digest decides; the tag says which version it is.
# 1: with a decoder for HEIC (.env.example). Otherwise `decoder` is not built, and nothing of it is fetched or in the image.
ARG HEIC_DECODER=0

FROM emscripten/emsdk:7.0.5@sha256:b65cf3fb6a6737d45401458342164e1e5a1f20b5917bc4dc6c445bae6a0f10c1 AS decoder
WORKDIR /heic
# The hashes are those that GitHub shows on the two projects' release pages.
ADD --checksum=sha256:f7483e818503ea6224c8863e4a56ac02c7089021a98472c811c12aa19faf2475 https://github.com/strukturag/libheif/releases/download/v1.23.7/libheif-1.23.7.tar.gz ./
ADD --checksum=sha256:554228bd17788c99a7e63b37ab5634722190e6e2bf60c1dcb01cef328e133905 https://github.com/strukturag/libde265/releases/download/v1.1.3/libde265-1.1.3.tar.gz ./
COPY vendor/libheif/build.sh ./
RUN --network=none ./build.sh /out/page
COPY vendor/libheif/NOTICE.txt vendor/libheif/LICENSES.txt ./
# Goes with the two wherever they go: whose they are, the licenses, the recipe.
RUN cat NOTICE.txt LICENSES.txt build.sh > /out/page/libheif.txt
COPY vendor/libheif/nginx.map /out/nginx/heic.map

FROM scratch AS heic-1
COPY --from=decoder /out/ /

FROM scratch AS heic-0
WORKDIR /page
WORKDIR /nginx

# hadolint ignore=DL3006
FROM heic-${HEIC_DECODER:-0} AS heic

FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node

# The top folder of the repository, by --build-context repository=<it> (docker-compose.yml); without that it is empty and the next stage ends.
FROM scratch AS repository

# What a computer gets that is let in here: the program's files of this very version, the same bytes as in the release.
FROM node AS launcher
WORKDIR /src
COPY --from=repository LICENSE ./
COPY --from=repository launcher launcher
RUN --mount=type=cache,target=/root/.npm bash launcher/pack.sh /out && mv /out/anser-launcher-install.sh /out/install.sh && mv /out/anser-launcher-install.ps1 /out/install.ps1

FROM node AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
ARG HEIC_DECODER
COPY --from=heic /page/ vendor/libheif/built/page/
RUN npm run build

FROM nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/*
# --chmod: a checkout under umask 077 has files that nginx's user could not read.
COPY --chmod=755 --from=build /src/dist /usr/share/nginx/html
COPY --chmod=755 --from=launcher /out /usr/share/nginx/html/launcher
# The image's entrypoint renders this into /tmp/nginx.conf, so the root file system can stay read-only.
COPY --chmod=755 nginx.conf /etc/nginx/templates/nginx.conf.template
COPY --chmod=755 --from=heic /nginx/ /etc/nginx/csp/
# 192.0.2.1 (a documentation address) = trust nobody's CF-Connecting-IP; docker-compose.yml sets the tunnel's address
# and the limits. The timeout is for every route but /mcp, /api/events and /files/; only the tests shorten it.
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp \
    NGINX_ENVSUBST_FILTER=^ANSER_ \
    NGINX_ENTRYPOINT_QUIET_LOGS=1 \
    ANSER_TUNNEL_IP=192.0.2.1 \
    ANSER_DUMP_ACCESS=0 \
    ANSER_LIMIT_MCP=100 \
    ANSER_LIMIT_EVENTS=100 \
    ANSER_FILE_MAX_MB=50 \
    ANSER_API_TIMEOUT=60s
USER 101
EXPOSE 8080
CMD ["nginx", "-c", "/tmp/nginx.conf"]
# The release id (deploy/remote.sh code); last, so that a new id rebuilds nothing above.
ARG VERSION=dev
LABEL org.opencontainers.image.version=$VERSION
