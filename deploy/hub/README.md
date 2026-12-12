# Koto Hub Single-Container Deployment (ADR-0009)

## Quick Start (Bundled Caddy 2)

```bash
cp .env.example .env
# Edit .env and set KOTO_DOMAIN and KOTO_PUBLIC_URL
docker compose up -d
docker compose exec koto-hub koto-hub enroll issue --role client
```

For host-sidecar Caddy / Nginx bypass mode:

```bash
docker compose -f docker-compose.yml -f docker-compose.bypass.yml up -d koto-hub
```

Use `Caddyfile.bypass` or `nginx.conf.template` on the host reverse proxy so all four ADR-0009 baselines (`12 MiB` body limit, zero buffering, `300s` read/write timeouts, `perMessageDeflate` disabled + accurate `X-Forwarded-*` headers) remain enforced.

## Optional Apple APNs Direct Push (`.p8` Key)

`koto-hub` connects directly to Apple APNs over HTTP/2 (`node:http2`) with ES256 provider JWT signing and automatic token refresh. **Leaving APNs variables unset gracefully disables push without affecting Hub startup or `/healthz`.**

### Configuration Options

Set these in `.env`:

| Variable | Description |
|---|---|
| `KOTO_APNS_TEAM_ID` | Apple Developer 10-character Team ID |
| `KOTO_APNS_KEY_ID` | Apple APNs Auth Key 10-character Key ID |
| `KOTO_APNS_BUNDLE_ID` | iOS App Bundle ID (`apns-topic`, e.g. `dev.koto.ios`) |
| `KOTO_APNS_ENVIRONMENT` | `production` (default, TestFlight / release) or `sandbox` (Xcode debug) |
| `KOTO_APNS_PRIVATE_KEY_PATH` | Optional path to read-only `.p8` file (defaults to `/run/secrets/apns.p8` when mounted; alias: `KOTO_APNS_KEY_PATH`) |
| `KOTO_APNS_PRIVATE_KEY_BASE64` | Alternative Base64-encoded `.p8` PEM content (alias: `KOTO_APNS_KEY_BASE64`) |

To mount a `.p8` secret file read-only in `docker-compose.yml`, uncomment:

```yaml
volumes:
  - koto_data:/data
  - ./secrets/apns.p8:/run/secrets/apns.p8:ro
```

Ensure the file is readable by the non-root `koto` user (`UID 10001`, e.g. `chmod 0400` owned by `10001:10001`).

### Push Behavior & 1-RTT Approval HTTP(S) Endpoints

- **Human-blocking approvals only**: Hub sends APNs alert pushes exclusively for newly created `pending` **Dispatch Proposals** and live `pending` **Runtime Requests** (never backfill or normal streaming output).
- **Cross-device withdrawal (`apns-collapse-id`)**: Resolving an approval on any **Client**, 15-minute TTL expiration, or **Panic Stop** cancellation immediately sends a background push with the identical `apns-collapse-id` to clear lock-screen banners.
- **Authenticated Client Endpoints** (strict `client` Bearer credential required; `machine` tokens are rejected with `403`):
  - `POST /api/v1/apns/devices` & `DELETE /api/v1/apns/devices[/:token]` (and WS RPCs `apns.device.register` / `apns.device.unregister`)
  - `POST /api/v1/approvals/quick-decline` — 1-RTT lock-screen decline (atomic CAS; approving is strictly forbidden per ADR-0005 / Invariant 9; returns graceful `already_resolved` and triggers collapse-id withdrawal if resolved elsewhere)
  - `GET /api/v1/approvals/:kind/:id` — 1-RTT latest approval snapshot (`dispatch_proposal` or `runtime_request`) with remaining TTL and live target **Machine** online state
