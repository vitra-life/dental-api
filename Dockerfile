
# Stage 1: Base
FROM node:24-bookworm AS base

WORKDIR /app

# Stage 2: Build
FROM base AS build

COPY package.json package-lock.json ./
RUN npm ci

COPY nest-cli.json prisma7.config.ts tsconfig.json tsconfig.build.json tsconfig.cli.json ./
COPY prisma/ ./prisma/
COPY scripts/ ./scripts/
COPY src/ ./src/

RUN npm run build && npm run build:clinic

# Stage 3: Maintenance
FROM build AS maintenance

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
COPY --chown=node:node scripts/ ./scripts/

RUN npm pkg set 'scripts.clinic:create=node dist/cli/scripts/clinic-create.js'

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health', { signal: AbortSignal.timeout(4000) }).then(res => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "dist/main.js"]
