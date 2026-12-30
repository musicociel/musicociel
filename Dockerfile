# Multi-stage Docker image for Musicociel (compatible with docker and podman build --format docker)
FROM node:26-bookworm-slim AS builder

WORKDIR /src

# Copy manifests first for dependency layer caching
COPY package.json package-lock.json ./
COPY packages/abc/package.json packages/abc/
COPY packages/auth/package.json packages/auth/
COPY packages/auth-ui/package.json packages/auth-ui/
COPY packages/chordpro/package.json packages/chordpro/
COPY packages/chords/package.json packages/chords/
COPY packages/format/package.json packages/format/
COPY packages/git-lfs/package.json packages/git-lfs/
COPY packages/git-server/package.json packages/git-server/
COPY packages/live/package.json packages/live/
COPY packages/multitrack/package.json packages/multitrack/
COPY packages/musicociel/package.json packages/musicociel/
COPY packages/nwctxt/package.json packages/nwctxt/
COPY packages/opensong/package.json packages/opensong/
COPY packages/paginate/package.json packages/paginate/
COPY packages/plain-yaml/package.json packages/plain-yaml/
COPY packages/publication/package.json packages/publication/
COPY packages/repository/package.json packages/repository/
COPY packages/ui/package.json packages/ui/

RUN npm ci

# Copy sources and build the workspace
COPY tsconfig.json tsconfig.base.json vitest.config.ts ./
COPY messages ./messages
COPY project.inlang ./project.inlang
COPY packages ./packages

RUN npm run build

# Pack the publishable musicociel package and install only its runtime dependencies
RUN mkdir -p /pack /app \
  && npm pack --workspace musicociel --pack-destination /pack \
  && tar -xzf /pack/musicociel-*.tgz --strip-components=1 -C /app \
  && node -e "const fs = require('node:fs'); const pkg = JSON.parse(fs.readFileSync('/app/package.json', 'utf8')); delete pkg.devDependencies; fs.writeFileSync('/app/package.json', JSON.stringify(pkg, null, 2));" \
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
