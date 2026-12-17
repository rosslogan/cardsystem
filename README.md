# cardsystem

A card-based board platform for HIPAA-conscious project management.

- **Monorepo:** npm workspaces
- **`apps/web`** — React + TypeScript + Vite + Tailwind CSS + `@dnd-kit`
- **`apps/api`** — Node.js + TypeScript + Express + Zod + Socket.IO + Prisma
- **`packages/shared`** — shared Zod schemas and TypeScript types

## Layout

```
apps/
  api/        Express API, Prisma schema, Socket.IO gateway
  web/        React SPA (no external CDN / font / telemetry egress)
packages/
  shared/     Zod schemas + shared types
docker-compose.yml   postgres + api + web
MILESTONES.md        delivery checklist
```

## Requirements

- Node.js >= 20 (developed on Node 24)
- Docker + a `docker compose` (v2) provider, or a reachable Postgres 16

## Quick start

```bash
cp .env.example .env
npm install
npm run build            # builds shared -> api -> web

# Database (container). Host port 55432 avoids a host Postgres on 5432.
docker compose up -d postgres
npm run prisma:migrate   # applies migrations
npm run prisma:generate

npm run dev:api          # http://localhost:3001
npm run dev:web          # http://localhost:5173
```

### Health check

```bash
curl -s http://localhost:3001/api/health
# {"status":"ok","db":"up"}
```

## Security & PHI posture

- **Zero-PHI logging:** application logs never include request bodies, card
  titles/descriptions, comments, comments, or session tokens/hashes.
- **No third-party egress in the web app:** no CDNs, remote fonts, or
  telemetry. Fonts fall back to the system UI stack.
- **Append-only audit:** `AuditLog` rows are written once and never updated.

> This project is a technical foundation. It is **not** a certified HIPAA
> system: a real deployment still needs a BAA, encryption at rest/in transit,
> access reviews, and an operational security program.
