# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
#
# Debian-based images are used deliberately: Prisma's query engine for musl
# (node:20-alpine) links against OpenSSL 1.1, which modern Alpine no longer
# ships. node:20-slim resolves to the debian-openssl-3.0.x engine, matching the
# engine used in local development.

# ---- build stage -----------------------------------------------------------
FROM node:20-slim AS build
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

# OpenSSL is required so Prisma detects the right engine variant at build time.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Manifest-first copy so the dependency layer caches well.
COPY package.json package-lock.json* ./
COPY tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json

RUN npm install --no-audit --no-fund

# Sources
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN npm run build -w @cardsystem/shared \
 && npm run prisma:generate -w @cardsystem/api \
 && npm run build -w @cardsystem/api \
 && npm prune --omit=dev

# `prisma` is a production dependency (see apps/api/package.json) so the CLI
# survives the prune and stays available for `prisma migrate deploy` at startup,
# while test/build tooling (vitest, vite, esbuild, tinypool, ...) is dropped.

# ---- runtime stage ---------------------------------------------------------
FROM node:20-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3001
# Runtime deps only: the pruned node_modules comes from the build stage.

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/prisma ./apps/api/prisma

RUN mkdir -p /app/uploads && chown -R node:node /app
USER node
EXPOSE 3001
CMD ["node", "apps/api/dist/index.js"]
