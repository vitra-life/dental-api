# stage 1: base stage
FROM node:24-bookworm-slim AS base
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

# stage 2: build stage
FROM base AS build
COPY package.json package-lock.json ./
RUN npm ci

COPY nest-cli.json prisma7.config.ts tsconfig.json tsconfig.build.json ./
COPY prisma/ ./prisma/
COPY src/ ./src/
RUN npm run build

# stage 3: maintenance stage
FROM build AS maintenance
COPY scripts/ ./scripts/
ENV NODE_ENV=production
USER node

# stage 4: production stage
FROM build AS production-deps
RUN npm prune --omit=dev

# stage 5: runtime stage
FROM base AS runtime
ENV NODE_ENV=production

COPY --from=build /app/package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health', { signal: AbortSignal.timeout(4000) }).then(res => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]
