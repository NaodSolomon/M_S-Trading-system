# Receipt processor container (WO-092). Build from the repository root:
#   docker build -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:<version> .
# Runs as an unprivileged user, outbound HTTPS only, no published port (pull model: it polls the Worker).
# Pinned: the Node patch release below and package-lock.json. For a fully pinned base, replace the tags with
# their digests (docker buildx imagetools inspect <image>) before the first production build.
# Built and run for linux/amd64 in MC-INTEGRATION-006A (docs/evidence/mc-integration-006a/container/README.md).
#
# Two images from this file (007C WO-201):
#   default (last stage)  Tesseract only: the small image and the rollback.
#   --target paddle       the same service plus PaddleOCR (CPU) in a Python venv, pinned by paddle/requirements.txt,
#                         models downloaded at build time and checked against paddle/models.lock.json (the build fails
#                         on any difference; the sidecar checks again at every start). Select the engine at run time
#                         with OCR_ENGINE=tesseract|paddle|hybrid; nothing is downloaded while the service runs.
#   --target browser      MC-CBE-BROWSER-002: the default image plus playwright-core 1.66.0 and its Chromium headless shell,
#                         both installed at build time, for CBE_RECEIPT_RETRIEVAL=browser_json only. UNVERIFIED: not built
#                         yet (docs/runbooks/cbe-browser-002.md has the build and run commands and limits).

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

# The service files, shared by both images.
FROM scratch AS app
COPY --from=deps /app/node_modules /app/node_modules
COPY packages/domain/package.json /app/packages/domain/
COPY packages/domain/src /app/packages/domain/src
COPY services/receipt-processor/package.json /app/services/receipt-processor/
COPY services/receipt-processor/server.mjs services/receipt-processor/poller.mjs services/receipt-processor/isolated.mjs services/receipt-processor/reader-child.mjs services/receipt-processor/reader.mjs services/receipt-processor/limits.mjs services/receipt-processor/sniff.mjs services/receipt-processor/paddle.mjs services/receipt-processor/fields.mjs services/receipt-processor/extraction.mjs services/receipt-processor/mistral.mjs services/receipt-processor/routed.mjs services/receipt-processor/state.mjs services/receipt-processor/managed-admin.mjs services/receipt-processor/cbe-receipt.mjs services/receipt-processor/cbe-browser.mjs services/receipt-processor/contract.mjs services/receipt-processor/sms-extraction.mjs /app/services/receipt-processor/

# ---- PaddleOCR image (--target paddle) ----
FROM python:3.13.7-slim-bookworm AS pybase
# OpenCV (a PaddleOCR dependency) needs libGL and GLib; PaddlePaddle needs OpenMP.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 \
 && rm -rf /var/lib/apt/lists/*
ENV PYTHONDONTWRITEBYTECODE=1 PIP_DISABLE_PIP_VERSION_CHECK=1

FROM pybase AS paddle-venv
WORKDIR /app/services/receipt-processor/paddle
COPY services/receipt-processor/paddle/requirements.txt services/receipt-processor/paddle/fetch_models.py services/receipt-processor/paddle/models.lock.json ./
RUN python -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt
RUN PADDLE_PDX_CACHE_HOME=/tmp/pdx .venv/bin/python -I fetch_models.py --check && rm -rf /tmp/pdx

FROM pybase AS paddle
# Node from the official image (the same release as the default image); the service code is identical.
COPY --from=node:22.19.0-bookworm-slim /usr/local/bin/node /usr/local/bin/node
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin app \
 && mkdir -p /var/lib/receipt-processor && chown 1000:1000 /var/lib/receipt-processor && chmod 700 /var/lib/receipt-processor
ENV NODE_ENV=production \
    RECEIPT_HEAP_MB=384 \
    RECEIPT_RECYCLE_MB=450 \
    RECEIPT_HEALTH_PORT=8790 \
    PADDLE_PDX_CACHE_HOME=/tmp/paddlex \
    PADDLE_THREADS=2
WORKDIR /app
COPY --from=app --chown=root:root /app /app
COPY --from=paddle-venv --chown=root:root /app/services/receipt-processor/paddle/.venv /app/services/receipt-processor/paddle/.venv
COPY --from=paddle-venv --chown=root:root /app/services/receipt-processor/paddle/models /app/services/receipt-processor/paddle/models
COPY --chown=root:root services/receipt-processor/paddle/ocr_sidecar.py services/receipt-processor/paddle/models.lock.json /app/services/receipt-processor/paddle/
USER app
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "services/receipt-processor/server.mjs"]

# ---- Browser image (--target browser), MC-CBE-BROWSER-002 ----
# playwright-core has no dependencies of its own; pinned here because the lockfile keeps it a root devDependency only.
FROM node:22.19.0-bookworm-slim AS browser-deps
WORKDIR /pw
RUN npm init -y >/dev/null \
 && npm install --ignore-scripts --no-audit --no-fund --save-exact playwright-core@1.66.0 \
 && npm cache clean --force

FROM node:22.19.0-bookworm-slim AS browser
ENV NODE_ENV=production \
    RECEIPT_HEAP_MB=384 \
    RECEIPT_RECYCLE_MB=450 \
    RECEIPT_HEALTH_PORT=8790 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
RUN mkdir -p /var/lib/receipt-processor && chown 1000:1000 /var/lib/receipt-processor && chmod 700 /var/lib/receipt-processor
COPY --from=app --chown=root:root /app /app
COPY --from=browser-deps --chown=root:root /pw/node_modules/playwright-core /app/node_modules/playwright-core
# = npx playwright-core install --with-deps chromium-headless-shell: the shell and its system libraries, at build time only.
# Owned by root, readable by the service user; nothing is downloaded while the service runs.
RUN node /app/node_modules/playwright-core/cli.js install --with-deps chromium-headless-shell \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX,go-w /ms-playwright
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "services/receipt-processor/server.mjs"]

# ---- Default image: Tesseract only ----
FROM node:22.19.0-bookworm-slim
ENV NODE_ENV=production \
    RECEIPT_HEAP_MB=384 \
    RECEIPT_RECYCLE_MB=450 \
    RECEIPT_HEALTH_PORT=8790
WORKDIR /app
# 007E: managed-OCR usage ledger and cache (a named volume mounts here; owned by the service user, mode 700).
RUN mkdir -p /var/lib/receipt-processor && chown 1000:1000 /var/lib/receipt-processor && chmod 700 /var/lib/receipt-processor
# Code and dependencies are owned by root and read-only to the service user.
COPY --from=app --chown=root:root /app /app
USER node
# The health server listens on 127.0.0.1 inside the container only.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RECEIPT_HEALTH_PORT||8790)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# SIGTERM: finishes the current receipt (at most about 65 s), then exits. Give it that long (see compose file).
STOPSIGNAL SIGTERM
CMD ["node", "--disable-warning=ExperimentalWarning", "services/receipt-processor/server.mjs"]
