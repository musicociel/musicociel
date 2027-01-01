# syntax=docker/dockerfile:1
# Multi-stage Docker image for Musicociel (compatible with docker and podman build --format docker)
FROM node:26-bookworm-slim AS builder

WORKDIR /src

# Copy manifests first for dependency layer caching
COPY --parents package.json package-lock.json packages/*/package.json ./

RUN npm ci

# Copy sources and build the workspace
COPY tsconfig.json tsconfig.base.json vitest.config.ts ./
COPY messages ./messages
COPY project.inlang ./project.inlang
COPY packages ./packages

ARG MUSICOCIEL_VERSION=""
ARG MUSICOCIEL_COMMIT=""
RUN MUSICOCIEL_VERSION="${MUSICOCIEL_VERSION}" MUSICOCIEL_COMMIT="${MUSICOCIEL_COMMIT}" npm run build

# Extract the publishable package and install only its runtime dependencies.
# Keep complete package metadata for npm artifacts packed from /app.
RUN mkdir -p /pack /app \
  && npm pack --workspace musicociel --pack-destination /pack \
  && tar -xzf /pack/musicociel-*.tgz --strip-components=1 -C /app \
  && cd /app \
  && npm install --omit=dev --no-audit --no-fund \
  && rm -rf /pack

FROM node:26-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system user.name "Musicociel" \
  && git config --system user.email "musicociel@localhost" \
  && mkdir -p /data \
  && chown -R node:node /data

WORKDIR /app
COPY --from=builder --chown=node:node /app /app

ENV NODE_ENV=production \
    MUSICOCIEL_DATA=/data

USER node

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/api/config').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["node", "/app/bin/musicociel.js"]
CMD ["--host", "0.0.0.0", "--port", "8080", "--data", "/data"]
