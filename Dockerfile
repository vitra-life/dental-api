
# Stage 1: Base
FROM node:24-bookworm-slim AS base

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        openssl \
    && rm -rf /var/lib/apt/lists/*

# Stage 2: Build
FROM base AS build

COPY package.json package-lock.json ./
RUN npm ci

COPY nest-cli.json prisma7.config.ts tsconfig.json tsconfig.build.json ./
COPY prisma/ ./prisma/
COPY src/ ./src/

RUN npx prisma generate
RUN npm run build

# Stage 3: Maintenance
FROM build AS maintenance

COPY scripts/ ./scripts/

ENV NODE_ENV=production

USER node

# Stage 4: Production dependencies
FROM build AS production-deps

RUN npm prune --omit=dev

# Stage 5: Runtime
FROM base AS runtime

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=build --chown=node:node /app/package.json ./
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health', { signal: AbortSignal.timeout(4000) }).then(res => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "dist/main.js"]
