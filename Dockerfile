# Production image: the API, which also serves the built web app on the same origin.
#   docker build -t rent-register .
FROM node:24-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /repo

# ── Build ──────────────────────────────────────────────────────────────
FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# The mobile app is not part of the server image.
RUN pnpm install --frozen-lockfile --filter @rental/api... --filter @rental/web...
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/web apps/web
RUN pnpm --filter @rental/api exec prisma generate \
 && pnpm --filter @rental/api build \
 && pnpm --filter @rental/web build \
 && pnpm --filter @rental/api deploy --prod /out

# ── Runtime ────────────────────────────────────────────────────────────
FROM node:24-alpine AS runtime
ENV NODE_ENV=production PORT=4100 WEB_DIST_DIR=/app/web UPLOAD_DIR=/data/uploads
# pg_dump for the nightly database backup (BACKUP_ENABLED). Its major version must be
# at least the database server's: 17 covers PostgreSQL 17 and older, including Supabase's.
RUN apk add --no-cache postgresql17-client
WORKDIR /app
# Production dependencies only, plus the bundle, the migrations and the web build.
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /repo/apps/api/dist ./dist
COPY --from=build /repo/apps/api/prisma ./prisma
COPY --from=build /repo/apps/api/prisma.config.ts ./prisma.config.ts
COPY --from=build /repo/apps/web/dist ./web
COPY apps/api/scripts/start.sh ./start.sh
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh && mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
# Apply any pending migrations (additive, in a transaction), seed if asked, then start.
CMD ["./start.sh"]
