# syntax=docker/dockerfile:1.7
# Koto Hub single-container All-in-One multi-arch image (linux/amd64, linux/arm64)
# Strictly implements ADR-0003 & ADR-0009 three-layer isolation:
#   1. Read-only /opt/koto (Node.js 26 + @koto/hub + locked Python 3.14 Hermes + HERMES_MANAGED_DIR)
#   2. 0700 tmpfs /run/koto (transient IPC sockets such as gateway.sock)
#   3. Single persistent volume /data (/data/hub + /data/hermes)

FROM ghcr.io/astral-sh/uv:0.13.14 AS uv-bin

# -----------------------------------------------------------------------------
# Stage 1: Install @koto/hub production workspace directly at /opt/koto/app
# -----------------------------------------------------------------------------
FROM node:26-bookworm-slim AS hub-builder

WORKDIR /opt/koto/app

RUN npm install -g pnpm@12.29.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY packages/protocol/package.json packages/protocol/tsconfig.json ./packages/protocol/
COPY packages/transport/package.json packages/transport/tsconfig.json ./packages/transport/
COPY packages/client-core/package.json ./packages/client-core/
COPY packages/design/package.json ./packages/design/
COPY packages/design-tokens/package.json ./packages/design-tokens/
COPY packages/diff-web/package.json ./packages/diff-web/
COPY apps/desktop/package.json ./apps/desktop/
COPY apps/hub/package.json apps/hub/tsconfig.json ./apps/hub/
COPY apps/machine/package.json ./apps/machine/
COPY apps/website/package.json ./apps/website/

RUN pnpm install --frozen-lockfile --prod --filter @koto/hub...

COPY packages/protocol/src ./packages/protocol/src
COPY packages/transport/src ./packages/transport/src
COPY apps/hub/src ./apps/hub/src

# Strip test files from the production runtime image
RUN find /opt/koto/app/packages /opt/koto/app/apps -type f -name "*.test.ts" -delete

# -----------------------------------------------------------------------------
# Stage 2: Prebuild standalone Python 3.14 Hermes runtime pinned to hermes-version.lock
# -----------------------------------------------------------------------------
FROM debian:bookworm-slim AS hermes-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    git \
    python3 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=uv-bin /uv /uvx /usr/local/bin/
COPY hermes/hermes-version.lock /tmp/hermes-version.lock

ENV UV_PYTHON_INSTALL_DIR=/opt/koto/python \
    UV_PROJECT_ENVIRONMENT=/opt/koto/hermes-venv \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

RUN <<'EOF'
set -eu
eval "$(python3 - <<'PY'
import json, re, shlex, sys
lock = json.load(open("/tmp/hermes-version.lock", encoding="utf-8"))
checks = {
    "HERMES_REPO": (lock.get("repository"), r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"),
    "HERMES_TAG": (lock.get("releaseTag"), r"^v[0-9]+\.[0-9]+\.[0-9]+$"),
    "HERMES_SHA": (lock.get("commitSha"), r"^[0-9a-f]{40}$"),
    "HERMES_PYTHON": (lock.get("pythonVersion"), r"^[0-9]+\.[0-9]+(\.[0-9]+)?$"),
}
for name, (val, pattern) in checks.items():
    if not isinstance(val, str) or not re.fullmatch(pattern, val):
        print(f"Invalid hermes-version.lock field {name}: {val!r}", file=sys.stderr)
        sys.exit(1)
    print(f"{name}={shlex.quote(val)}")
PY
)"
git clone --depth 1 --branch "${HERMES_TAG}" \
  "https://github.com/${HERMES_REPO}.git" \
  /opt/koto/hermes-src
actual_sha="$(git -C /opt/koto/hermes-src rev-parse HEAD)"
if [ "${actual_sha}" != "${HERMES_SHA}" ]; then
  echo "ERROR: hermes-version.lock commitSha mismatch (expected ${HERMES_SHA}, got ${actual_sha})" >&2
  exit 1
fi
uv python install "${HERMES_PYTHON}"
uv sync --project /opt/koto/hermes-src --frozen --no-dev --python "${HERMES_PYTHON}"
rm -rf /opt/koto/hermes-src/.git /root/.cache /tmp/hermes-version.lock
/opt/koto/hermes-venv/bin/hermes --version
EOF

# -----------------------------------------------------------------------------
# Stage 3: Minimal hardened non-root runtime image (read-only /opt/koto)
# -----------------------------------------------------------------------------
FROM node:26-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libvips-tools \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 10001 --system koto \
  && useradd --uid 10001 --gid 10001 --system --home-dir /opt/koto --shell /usr/sbin/nologin koto

# Layer 1: Read-only /opt/koto (owned by root:root, non-writable by non-root koto user)
COPY --from=hub-builder --chown=root:root /opt/koto/app /opt/koto/app
COPY --from=hermes-builder --chown=root:root /opt/koto/python /opt/koto/python
COPY --from=hermes-builder --chown=root:root /opt/koto/hermes-venv /opt/koto/hermes-venv
COPY --from=hermes-builder --chown=root:root /opt/koto/hermes-src /opt/koto/hermes-src

COPY --chown=root:root hermes/managed/config.yaml /opt/koto/hermes-managed/config.yaml
COPY --chown=root:root hermes/plugins/koto-context /opt/koto/hermes-plugins/koto-context
COPY --chown=root:root hermes/hermes-version.lock /opt/koto/hermes-version.lock
COPY --chown=root:root deploy/hub/entrypoint.sh /opt/koto/bin/entrypoint.sh

RUN printf '#!/usr/bin/env bash\nset -euo pipefail\nexec node /opt/koto/app/apps/hub/src/cli.ts "$@"\n' \
      > /opt/koto/bin/koto-hub \
  && chmod 0555 /opt/koto/bin/koto-hub /opt/koto/bin/entrypoint.sh \
  && chmod 0444 /opt/koto/hermes-managed/config.yaml /opt/koto/hermes-version.lock \
  && chmod 0555 /opt/koto/hermes-managed /opt/koto/hermes-plugins /opt/koto/hermes-plugins/koto-context \
  && find /opt/koto/hermes-plugins -type f -exec chmod 0444 {} + \
  && chmod -R a-w /opt/koto \
  && mkdir -p /run/koto /data/hub /data/hub/attachments /data/hub/audit /data/hermes \
  && chown -R 10001:10001 /run/koto /data \
  && chmod 0700 /run/koto /data /data/hub /data/hub/attachments /data/hub/audit /data/hermes

ENV NODE_ENV=production \
    PATH="/opt/koto/bin:/opt/koto/hermes-venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    KOTO_HUB_DATA_DIR=/data/hub \
    KOTO_HUB_HOST=127.0.0.1 \
    KOTO_HUB_PORT=8787 \
    KOTO_HUB_DRAIN_TIMEOUT_MS=60000 \
    KOTO_HERMES_ENABLED=true \
    KOTO_HERMES_BIN=/opt/koto/hermes-venv/bin/hermes \
    HERMES_HOME=/data/hermes \
    HERMES_MANAGED_DIR=/opt/koto/hermes-managed \
    KOTO_HERMES_PLUGINS_DIR=/opt/koto/hermes-plugins \
    KOTO_HERMES_GATEWAY_SOCK=/run/koto/gateway.sock \
    UV_PYTHON_INSTALL_DIR=/opt/koto/python \
    PYTHONNOUSERSITE=1 \
    PYTHONDONTWRITEBYTECODE=1

USER 10001:10001
WORKDIR /data

VOLUME ["/data"]
EXPOSE 8787
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.KOTO_HUB_PORT || '8787') + '/healthz').then(async (r) => process.exit(r.status === 200 && (await r.text()) === 'ok' ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/opt/koto/bin/entrypoint.sh"]
CMD ["serve"]
