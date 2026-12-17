# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).

# ---- build stage -----------------------------------------------------------
FROM node:20-alpine AS build
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

# Manifest-first copy so the dependency layer caches well.
COPY package.json package-lock.json* ./
COPY tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json

RUN npm install --no-audit --no-fund

# Sources
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN npm run build -w @trello-hipaa/shared \
 && npm run prisma:generate -w @trello-hipaa/api \
 && npm run build -w @trello-hipaa/api

# ---- runtime stage ---------------------------------------------------------
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3001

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
