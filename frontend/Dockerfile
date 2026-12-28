# Raising a pin: deploy/OPERATIONS.md, "Every quarter". The digest decides; the tag says which version it is.
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/*
COPY --from=build /src/dist /usr/share/nginx/html
# The image's entrypoint renders this into /tmp/nginx.conf, so the root file system can stay read-only.
COPY nginx.conf /etc/nginx/templates/nginx.conf.template
# 192.0.2.1 (a documentation address) = trust nobody's CF-Connecting-IP; docker-compose.yml sets the tunnel's address
# and the limits. The timeout is for every route but /mcp, /api/events and /files/; only the tests shorten it.
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp \
    NGINX_ENVSUBST_FILTER=^YANSHU_ \
    NGINX_ENTRYPOINT_QUIET_LOGS=1 \
    YANSHU_TUNNEL_IP=192.0.2.1 \
    YANSHU_DUMP_ACCESS=0 \
    YANSHU_LIMIT_MCP=100 \
    YANSHU_LIMIT_EVENTS=100 \
    YANSHU_FILE_MAX_MB=50 \
    YANSHU_API_TIMEOUT=60s
USER 101
EXPOSE 8080
CMD ["nginx", "-c", "/tmp/nginx.conf"]
# The release id (deploy/remote.sh code); last, so that a new id rebuilds nothing above.
ARG VERSION=dev
LABEL org.opencontainers.image.version=$VERSION
