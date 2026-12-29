# Raising a pin: deploy/OPERATIONS.md, "Every quarter". The digest decides; the tag says which version it is.
FROM ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f AS uv

FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-project

FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f
# The volume for files (docker-compose.yml) takes owner and mode from this folder when it is first mounted.
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin anser \
    && install -d -o anser -g anser -m 700 /data/files
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONPATH=/srv \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
COPY --from=build /opt/venv /opt/venv
WORKDIR /srv
# In numbers: Docker before 28.1 refuses "u=rwX,go=rX" or drops every x.
COPY --chmod=755 . .
USER 10001
EXPOSE 8000
# env -i: the process that draws pictures (app/picture_worker.py) must find no other one with the secrets in its environment.
# The start period is what deploy/host.sh waits: the first start after an update or a restore may have much to do. One that fails ends
# the container, which is seen at once.
HEALTHCHECK --interval=10s --timeout=5s --retries=3 --start-period=180s --start-interval=1s \
    CMD ["env", "-i", "/opt/venv/bin/python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/healthz', timeout=4)"]
ENTRYPOINT ["./docker-entrypoint.sh"]
# The release id (deploy/remote.sh code); last, so that a new id rebuilds nothing above.
ARG VERSION=dev
LABEL org.opencontainers.image.version=$VERSION
ENV ANSER_VERSION=$VERSION
