# Stage 1: install deps + compile. Corepack-enabled Yarn (Berry) — this repo's
# only lockfile is yarn.lock (docs/roadmap.md B.1: "Yarn is the package
# manager — never introduce npm/pnpm lockfiles"); package.json's
# "packageManager" field pins the exact version Corepack activates.
FROM node:20-slim AS builder

WORKDIR /app

RUN corepack enable

COPY package.json yarn.lock .yarnrc.yml ./
RUN yarn install --immutable

COPY . .
RUN yarn build

# Stage 2: production-only deps, isolated from devDependencies
FROM node:20-slim AS prod-deps

WORKDIR /app

RUN corepack enable

COPY package.json yarn.lock .yarnrc.yml ./
RUN yarn workspaces focus --production

# Stage 3: runtime
FROM node:20-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production

# node:20-slim already ships a non-root "node" user (uid/gid 1000) — reused
# here rather than useradd'ing a new one, which collides on that same uid.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY package.json ./

RUN chown -R node:node /app
USER node
  
EXPOSE 3000

# Uses Node's built-in http module, not curl/wget — node:20-slim ships
# neither. Hits the readiness endpoint (docs/roadmap.md §G), not liveness:
# an orchestrator should stop routing traffic here before it's forced to
# restart the container outright.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "require('http').get('http://127.0.0.1:3000/api/v1/health/ready',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "dist/main.js"]
