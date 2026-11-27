# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# build: install everything, compile the Astro SSR bundle, drop devDependencies
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build

# python3/make/g++ are a fallback only: better-sqlite3 normally downloads a
# prebuilt binary, but if none matches this platform it compiles with node-gyp.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

ENV ASTRO_TELEMETRY_DISABLED=1

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------------------
# runtime
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

# ffmpeg encodes the generated audio (Node spawns it: raw PCM -> MP3). ca-certificates
# is installed explicitly rather than relying on the base image. --no-install-recommends
# keeps the image small; the apt lists are dropped in the same layer.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080

# The data volume is mounted here on Fly. Owning the mount point lets a local
# named volume start out writable; the entrypoint fixes ownership either way.
RUN mkdir -p /data && chown node:node /data

WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/providers.config.json ./
# scripts/ is not copied: it only holds developer-side tooling (migrate-feed-to-fly.sh runs on your machine).

# Entrypoint. Fly mounts the volume at /data owned by root, so this runs as root
# only to create the folders and fix ownership, then permanently drops to the
# unprivileged "node" user. setpriv (util-linux) is always present in bookworm and
# needs no PAM or TTY; su and gosu would need PAM or an extra package.
COPY --chmod=0755 <<'EOF' /usr/local/bin/docker-entrypoint.sh
#!/bin/sh
set -eu
mkdir -p /data/feed /data/db
chown -R node:node /data
export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups "$@"
EOF

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server/entry.mjs"]
