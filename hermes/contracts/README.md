# Hermes Upstream Contract Snapshots & PoC Gate Artifacts

This directory holds the pinned upstream Hermes Agent `v1.0.0` contract snapshots and empirical preflight artifacts enforced by the `Hermes` CI gate before any `hermes/hermes-version.lock` upgrade (ADR-0003, ADR-0007):

- `gateway-contract.openrpc.json` — verbatim upstream `apps/shared/src/gateway-contract.openrpc.json` from `NousResearch/hermes-agent@v1.0.0` (SHA-256 verified against `hermes/hermes-version.lock`).
- `control-socket.vectors.json` — verbatim upstream `apps/shared/src/node/control-socket.vectors.json` from `NousResearch/hermes-agent@v1.0.0` (SHA-256 verified against `hermes/hermes-version.lock`).
- `preflight-vectors.json` — sanitized live interaction vectors captured by [`hermes/scripts/preflight_sidecar.py`](../scripts/preflight_sidecar.py) against Hermes Agent `v1.0.0` (`hermes gateway ensure --json`, `gateway.sock` tickets, dual-WS auth matrix, and `kanban_schedule` auto-wake-up).
- `poc-report.md` — full empirical findings and M3 **Hub** integration decisions (including the `kanban_schedule` due-time auto-wake-up verdict).

## Upgrade Gate Procedure

Before bumping `releaseTag` in `hermes/hermes-version.lock`:

1. Run `python3 hermes/scripts/check_contracts.py --upstream-dir <new-hermes-checkout>` to inspect all OpenRPC method and control-socket vector diffs.
2. Refresh `gateway-contract.openrpc.json`, `control-socket.vectors.json`, and their SHA-256 checksums in `hermes/hermes-version.lock` after auditing breaking changes.
3. Run `python3 hermes/scripts/preflight_sidecar.py --hermes-bin <new-hermes-bin> --write-vectors hermes/contracts/preflight-vectors.json` to re-verify live sidecar behavior.
4. Run `HERMES_REQUIRE_CLI=1 HERMES_UPSTREAM_DIR=<new-hermes-checkout> bash hermes/scripts/validate.sh`.
