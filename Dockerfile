# Stage 1: install deps + compile (Bun as package manager/build tool only)
FROM oven/bun:1 AS builder

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

# Stage 2: production-only deps, built with Bun, isolated from devDependencies
FROM oven/bun:1 AS prod-deps

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Stage 3: runtime on Node — BullMQ/ioredis and the Nest/Fastify/Jest stack are
# validated against Node, not the Bun runtime (see docs/roadmap.md §0)
FROM node:20-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production

RUN useradd -m -u 1000 appuser

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./

RUN chown -R appuser:appuser /app
USER appuser

EXPOSE 3000

CMD ["node", "dist/main.js"]
