# Receipt processor container (WO-092). Build from the repository root:
#   docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:<version> .
# Runs as the unprivileged `node` user, outbound HTTPS only, no published port (pull model: it polls the Worker).
# Pinned: the Node patch release below and package-lock.json. For a fully pinned base, replace the tag with
# its digest (docker buildx imagetools inspect node:22.19.0-bookworm-slim) before the first production build.
# Built and run for linux/amd64 in MC-INTEGRATION-006A (docs/evidence/mc-integration-006a/container/README.md).

FROM node:22.19.0-bookworm-slim AS deps
WORKDIR /app
# npm ci needs every workspace manifest that package-lock.json lists, but installs only this service's tree.
COPY package.json package-lock.json ./
COPY apps/worker/package.json apps/worker/
COPY packages/domain/package.json packages/domain/
COPY packages/contracts/package.json packages/contracts/
COPY services/receipt-processor/package.json services/receipt-processor/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace @mc/receipt-processor \
 && npm cache clean --force

FROM node:22.19.0-bookworm-slim
ENV NODE_ENV=production \
    RECEIPT_HEAP_MB=384 \
    RECEIPT_RECYCLE_MB=450 \
    RECEIPT_HEALTH_PORT=8790
WORKDIR /app
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --chown=root:root packages/domain/package.json packages/domain/
COPY --chown=root:root packages/domain/src packages/domain/src
COPY --chown=root:root services/receipt-processor/package.json services/receipt-processor/
COPY --chown=root:root services/receipt-processor/server.mjs services/receipt-processor/poller.mjs services/receipt-processor/isolated.mjs services/receipt-processor/reader-child.mjs services/receipt-processor/reader.mjs services/receipt-processor/limits.mjs services/receipt-processor/sniff.mjs services/receipt-processor/paddle.mjs services/receipt-processor/
# Code and dependencies are owned by root and read-only to the service user.
USER node
# The health server listens on 127.0.0.1 inside the container only.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# SIGTERM: finishes the current receipt (at most about 65 s), then exits. Give it that long (see compose file).
STOPSIGNAL SIGTERM
CMD ["node", "services/receipt-processor/server.mjs"]
