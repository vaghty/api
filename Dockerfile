# Build stage
FROM oven/bun:latest AS builder

WORKDIR /app

COPY package.json bun.lock* ./

RUN bun install --frozen-lockfile

COPY . .

RUN bun run build

# Runtime stage
FROM node:20-slim

WORKDIR /app

ENV NODE_ENV=production

# Copy production dependencies
COPY package.json ./

RUN npm install --ci --only=production || true

# Copy compiled application
COPY --from=builder /app/dist ./dist

# Create non-root user
RUN useradd -m -u 1000 appuser && chown -R appuser:appuser /app

USER appuser

EXPOSE 3000

CMD ["node", "dist/main.js"]
