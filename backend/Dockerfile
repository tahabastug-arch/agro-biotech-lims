# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 1: Build workspace TypeScript -> dist/
# ==============================================================================
FROM node:22.20.0-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --workspace=backend --include-workspace-root

COPY backend/tsconfig.json ./backend/tsconfig.json
COPY backend/src ./backend/src

RUN npm --workspace=backend run build

# ==============================================================================
# Stage 2: Production API & Worker Runtime (shared lightweight Node image)
# ==============================================================================
FROM node:22.20.0-bookworm-slim AS runtime-api
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    ENABLE_IN_PROCESS_WORKER=false \
    WORKER_POLL_INTERVAL_MS=3000

COPY package.json package-lock.json ./
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json

RUN npm ci --omit=dev --workspace=backend --include-workspace-root \
    && npm cache clean --force \
    && mkdir -p /app/.storage /app/tmp \
    && chown -R node:node /app

COPY --from=builder --chown=node:node /app/backend/dist ./backend/dist
COPY --chown=node:node backend/migrations ./backend/migrations

USER node
WORKDIR /app/backend

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/index.js"]
