# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/sync-server/package.json packages/sync-server/tsconfig.json ./packages/sync-server/
RUN npm install --workspace=@pvault/sync-server --ignore-scripts

COPY packages/sync-server/src ./packages/sync-server/src
RUN npm run build --workspace=@pvault/sync-server

FROM node:22-alpine AS runtime
WORKDIR /app

RUN addgroup -S pvault && adduser -S pvault -G pvault \
  && mkdir -p /data/blobs && chown -R pvault:pvault /data

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/sync-server/package.json ./packages/sync-server/package.json
COPY --from=builder /app/packages/sync-server/dist ./packages/sync-server/dist
COPY --from=builder /app/packages/sync-server/migrations ./packages/sync-server/migrations

ENV NODE_ENV=production
ENV PVAULT_SYNC_HOST=0.0.0.0
ENV PVAULT_SYNC_PORT=8787
ENV PVAULT_BLOB_DIR=/data/blobs

USER pvault
EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/health || exit 1

CMD ["node", "packages/sync-server/dist/server.js"]
