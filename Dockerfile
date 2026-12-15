# syntax=docker/dockerfile:1@sha256:bde3983e9c939224420ddaf6b784cc30e09b035a4dea01f581230c50809f372e

ARG NODE_IMAGE=node:26.12.1-slim@sha256:36793bcbb160a6a16cede1e62b93f84e26b78a972a8a4c0b879c1c12f22761ec
ARG PYTHON_IMAGE=python:3.14.7-slim@sha256:cad9a2c871761c413caa6fdd6441c783451e740a48aaeba60ae62a8b53525ef6

FROM ${NODE_IMAGE} AS css-builder
WORKDIR /build
COPY explore/package.json explore/package-lock.json ./explore/
RUN npm --prefix explore ci --ignore-scripts
COPY explore/vendor-assets.json ./explore/vendor-assets.json
COPY explore/scripts/vendor-licenses.mjs ./explore/scripts/vendor-licenses.mjs
COPY third_party/licenses/ ./third_party/licenses/
COPY third_party/three/source.json ./third_party/three/source.json
COPY explore/tailwind.input.css ./explore/tailwind.input.css
COPY explore/fonts/ ./explore/fonts/
COPY explore/static/ ./explore/static/
COPY scripts/build-web-assets.sh ./scripts/build-web-assets.sh
RUN npm --prefix explore run build:web

FROM ${PYTHON_IMAGE} AS builder
RUN pip install --no-cache-dir uv==0.13.7
WORKDIR /app
COPY .build/runtime/*.whl /wheels/
COPY pyproject.toml README.md LICENSE NOTICE COMMERCIAL-LICENSING.md BRAND-NOTICE.md ./
COPY explore/ ./explore/
COPY contracts/catalog-api/graph-explorer/v1/routes.json ./contracts/catalog-api/graph-explorer/v1/routes.json
COPY --from=css-builder /build/explore/static/tailwind.css ./explore/static/tailwind.css
COPY --from=css-builder /build/explore/static/vendor/ ./explore/static/vendor/
# Runtime set comes from uv.lock: hashed export for the install, unhashed export baked into the
# image for scripts/check-image-deps.py. groovemap-runtime is a git source in the lock, so it is
# installed from the prepared wheel (--no-sources ignores the git source in pyproject) and resolved
# against the locked set via the constraints file; no --no-deps, so conflicts fail the build.
COPY uv.lock ./
RUN uv export --frozen --no-dev --no-emit-project --no-emit-package groovemap-runtime -o /tmp/locked-hashed.txt && \
    uv export --frozen --no-dev --no-emit-project --no-hashes -o /tmp/runtime-requirements.txt && \
    grep -v '^groovemap-runtime' /tmp/runtime-requirements.txt > /tmp/constraints.txt && \
    uv venv /app/.venv && \
    uv pip install --python /app/.venv/bin/python --require-hashes --no-deps -r /tmp/locked-hashed.txt && \
    uv pip install --python /app/.venv/bin/python --no-sources --constraint /tmp/constraints.txt \
      "$(find /wheels -name '*.whl' -print -quit)[otel,otel-http]" . && \
    find /app/.venv -type f -name '*.py[co]' -delete && \
    find /app/.venv -type d -name __pycache__ -prune -exec rm -rf '{}' +

FROM ${PYTHON_IMAGE}
ARG BUILD_DATE
ARG BUILD_VERSION=0.1.0
ARG VCS_REF
LABEL org.opencontainers.image.title="graph-explorer" \
      org.opencontainers.image.description="Public graph exploration application and Catalog API proxy" \
      org.opencontainers.image.authors="Robert Wlodarczyk <robert@simplicityguy.com>" \
      org.opencontainers.image.url="https://groovemap.music" \
      org.opencontainers.image.documentation="https://github.com/groovemap-music/graph-explorer/blob/main/README.md" \
      org.opencontainers.image.source="https://github.com/groovemap-music/graph-explorer" \
      org.opencontainers.image.vendor="GrooveMap" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.base.name="docker.io/library/python:3.14.7-slim"
RUN groupadd --gid 1000 groovemap && \
    useradd --uid 1000 --gid groovemap --create-home --shell /usr/sbin/nologin groovemap && \
    mkdir -p /app /logs && chown -R 1000:1000 /app /logs
WORKDIR /app
COPY --from=builder --chown=1000:1000 /app/.venv /app/.venv
COPY --from=builder /tmp/runtime-requirements.txt /usr/share/graph-explorer/runtime-requirements.txt
COPY scripts/check-image-deps.py /usr/share/graph-explorer/check-image-deps.py
COPY --chown=1000:1000 LICENSE NOTICE COMMERCIAL-LICENSING.md BRAND-NOTICE.md /usr/share/doc/graph-explorer/
ENV API_BASE_URL="http://api:8004" \
    HOME=/home/groovemap \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/app/.venv/bin:$PATH"
EXPOSE 8006 8007
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["/app/.venv/bin/python", "-c", "from urllib.request import urlopen; urlopen('http://127.0.0.1:8007/health', timeout=5).read()"]
USER 1000:1000
ENTRYPOINT ["/app/.venv/bin/graph-explorer"]
