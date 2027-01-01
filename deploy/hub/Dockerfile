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
COPY apps/pa/package.json ./apps/pa/
COPY apps/website/package.json ./apps/website/

RUN pnpm install --frozen-lockfile --prod --filter @koto/hub...

COPY packages/design-tokens/generated/tokens.ts ./packages/design-tokens/generated/
COPY packages/protocol/src ./packages/protocol/src
COPY packages/transport/src ./packages/transport/src
COPY apps/hub/src ./apps/hub/src

# Strip test files from the production runtime image
RUN find /opt/koto/app/packages /opt/koto/app/apps -type f -name "*.test.ts" -delete

FROM node:26-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libvips-tools \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --gid 10001 --system koto \
  && useradd --uid 10001 --gid 10001 --system --home-dir /opt/koto --shell /usr/sbin/nologin koto

# Layer 1: Read-only /opt/koto (owned by root:root, non-writable by non-root koto user)
COPY --from=hub-builder --chown=root:root /opt/koto/app /opt/koto/app
COPY --chown=root:root deploy/hub/entrypoint.sh /opt/koto/bin/entrypoint.sh

RUN printf '#!/usr/bin/env bash\nset -euo pipefail\nexec node /opt/koto/app/apps/hub/src/cli.ts "$@"\n' \
      > /opt/koto/bin/koto-hub \
  && chmod 0555 /opt/koto/bin/koto-hub /opt/koto/bin/entrypoint.sh \
  && chmod -R a-w /opt/koto \
  && mkdir -p /data/hub /data/hub/attachments /data/hub/audit \
  && chown -R 10001:10001 /data \
  && chmod 0700 /data /data/hub /data/hub/attachments /data/hub/audit

ENV NODE_ENV=production \
    PATH="/opt/koto/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
    KOTO_HUB_DATA_DIR=/data/hub \
    KOTO_HUB_HOST=127.0.0.1 \
    KOTO_HUB_PORT=8787 \
    KOTO_HUB_DRAIN_TIMEOUT_MS=60000

USER 10001:10001
WORKDIR /data

VOLUME ["/data"]
EXPOSE 8787
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.KOTO_HUB_PORT || '8787') + '/healthz').then(async (r) => process.exit(r.status === 200 && (await r.text()) === 'ok' ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/opt/koto/bin/entrypoint.sh"]
CMD ["serve"]
