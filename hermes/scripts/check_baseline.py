#!/usr/bin/env python3
"""Validate Koto's Hermes v1.0.0 version lock, HERMES_MANAGED_DIR baseline, plugin, and contracts."""

from __future__ import annotations

import hashlib
import json
import pathlib
import re
import sys
from typing import Any
import urllib.parse

SEMVER_RELEASE_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")
HEX_SHA1_RE = re.compile(r"^[0-9a-f]{40}$")
HEX_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
REQUIRED_PYTHON_VERSION = "3.14"
REQUIRED_CONTRACTS = (
    "gateway-contract.openrpc.json",
    "control-socket.vectors.json",
)

# All 21 bundled external IM platform plugins in Hermes Agent v1.0.0 plus 4 core network/relay
# platforms that must be explicitly disabled in HERMES_MANAGED_DIR/config.yaml.
REQUIRED_DISABLED_PLATFORMS = (
    "a2a",
    "api_server",
    "bluebubbles",
    "buzz",
    "discord",
    "email",
    "google_chat",
    "irc",
    "line",
    "matrix",
    "mattermost",
    "msgraph_webhook",
    "ntfy",
    "photon",
    "raft",
    "relay",
    "signal",
    "simplex",
    "slack",
    "sms",
    "teams",
    "telegram",
    "webhook",
    "whatsapp",
    "whatsapp_cloud",
)

REQUIRED_DISABLED_PLATFORM_PLUGINS = (
    "a2a-platform",
    "bluebubbles-platform",
    "buzz-platform",
    "discord-platform",
    "email-platform",
    "google_chat-platform",
    "irc-platform",
    "line-platform",
    "matrix-platform",
    "mattermost-platform",
    "ntfy-platform",
    "photon-platform",
    "raft-platform",
    "signal-platform",
    "simplex-platform",
    "slack-platform",
    "sms-platform",
    "teams-platform",
    "telegram-platform",
    "whatsapp-platform",
    "whatsapp_cloud-platform",
)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})


def _is_valid_loopback_http_url(raw_url: str) -> bool:
    """Validate that raw_url is a plain loopback http:// URL without userinfo."""
    try:
        parsed = urllib.parse.urlsplit(raw_url)
    except ValueError:
        return False
    if parsed.scheme.lower() != "http":
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    try:
        _ = parsed.port
    except ValueError:
        return False
    hostname = (parsed.hostname or "").lower()
    return hostname in LOOPBACK_HOSTS


def _strip_inline_comment(raw: str) -> str:
    """Strip an unquoted inline YAML `# ...` comment while preserving `#` inside quotes."""
    in_quote: str | None = None
    escaped = False
    for idx, ch in enumerate(raw):
        if escaped:
            escaped = False
            continue
        if in_quote == '"' and ch == "\\":
            escaped = True
            continue
        if in_quote is not None:
            if ch == in_quote:
                in_quote = None
            continue
        if ch in ("'", '"'):
            in_quote = ch
        elif ch == "#" and (idx == 0 or raw[idx - 1] in (" ", "\t")):
            return raw[:idx].rstrip()
    return raw.rstrip()


def _parse_scalar(raw: str) -> Any:
    value = _strip_inline_comment(raw.strip())
    if value == "true":
        return True
    if value == "false":
        return False
    if value in ("null", "~", ""):
        return None
    if value == "[]":
        return []
    if value == "{}":
        return {}
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    try:
        return int(value)
    except ValueError:
        return value


def _fallback_parse_yaml(text: str) -> dict[str, Any]:
    """Minimal indentation-based YAML loader for mappings, sequences, and scalars."""
    tokens: list[tuple[int, str]] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        leading = raw_line[: len(raw_line) - len(raw_line.lstrip(" \t"))]
        if "\t" in leading:
            raise ValueError(f"Tab indentation is not supported in YAML line: {raw_line!r}")
        indent = len(leading)
        tokens.append((indent, stripped))

    def parse_block(index: int, expected_indent: int) -> tuple[Any, int]:
        if index >= len(tokens):
            return {}, index
        if tokens[index][1].startswith("- "):
            items: list[Any] = []
            while index < len(tokens):
                indent, content = tokens[index]
                if indent < expected_indent:
                    break
                if indent > expected_indent:
                    raise ValueError(f"Unexpected indentation in sequence: {content!r}")
                if not content.startswith("- "):
                    raise ValueError(f"Expected sequence item '- ...', got: {content!r}")
                items.append(_parse_scalar(content[2:]))
                index += 1
            return items, index

        mapping: dict[str, Any] = {}
        while index < len(tokens):
            indent, content = tokens[index]
            if indent < expected_indent:
                break
            if indent != expected_indent:
                raise ValueError(f"Unexpected indentation at line: {content!r}")
            if ":" not in content:
                raise ValueError(f"Expected key: value mapping entry, got: {content!r}")
            key, rest = content.split(":", 1)
            key = key.strip()
            rest = _strip_inline_comment(rest.strip())
            index += 1
            if rest:
                mapping[key] = _parse_scalar(rest)
            elif index < len(tokens) and tokens[index][0] > indent:
                nested, index = parse_block(index, tokens[index][0])
                mapping[key] = nested
            else:
                mapping[key] = None
        return mapping, index

    parsed, consumed = parse_block(0, 0)
    if consumed != len(tokens):
        bad_indent, bad_content = tokens[consumed]
        raise ValueError(
            f"Unconsumed trailing YAML content at indent {bad_indent}: {bad_content!r}"
        )
    if not isinstance(parsed, dict):
        raise ValueError("Top-level YAML document must be a mapping")
    return parsed


def load_yaml_mapping(path: pathlib.Path) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore[import-not-found]

        data = yaml.safe_load(text)
    except ModuleNotFoundError:
        try:
            from ruamel.yaml import YAML  # type: ignore[import-not-found]

            data = YAML(typ="safe").load(text)
        except ModuleNotFoundError:
            data = _fallback_parse_yaml(text)
    if not isinstance(data, dict):
        raise ValueError(f"{path} must parse to a YAML mapping")
    return data


def sha256_file(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _validate_lock(root: pathlib.Path, errors: list[str]) -> dict[str, Any] | None:
    lock_path = root / "hermes" / "hermes-version.lock"
    if not lock_path.is_file():
        errors.append(f"Missing version lock: {lock_path}")
        return None
    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"Invalid JSON in {lock_path}: {exc}")
        return None

    if lock.get("schemaVersion") != 1:
        errors.append("hermes-version.lock schemaVersion must be 1")
    if lock.get("repository") != "NousResearch/hermes-agent":
        errors.append("hermes-version.lock repository must be 'NousResearch/hermes-agent'")
    release_tag = lock.get("releaseTag")
    if not isinstance(release_tag, str) or not SEMVER_RELEASE_TAG_RE.fullmatch(release_tag):
        errors.append(
            "hermes-version.lock releaseTag must be a pinned semver tag matching ^v\\d+\\.\\d+\\.\\d+$"
        )
    commit_sha = lock.get("commitSha")
    if not isinstance(commit_sha, str) or not HEX_SHA1_RE.fullmatch(commit_sha):
        errors.append("hermes-version.lock commitSha must be a 40-character lowercase hex SHA")
    if lock.get("pythonVersion") != REQUIRED_PYTHON_VERSION:
        errors.append(f"hermes-version.lock pythonVersion must be {REQUIRED_PYTHON_VERSION!r}")

    contracts = lock.get("contracts")
    if not isinstance(contracts, list) or not set(contracts) >= set(REQUIRED_CONTRACTS):
        errors.append(f"hermes-version.lock contracts must include {list(REQUIRED_CONTRACTS)}")

    sources = lock.get("contractSources")
    if not isinstance(sources, dict):
        errors.append("hermes-version.lock missing contractSources mapping")
        return lock

    contracts_dir = root / "hermes" / "contracts"
    for name in REQUIRED_CONTRACTS:
        meta = sources.get(name)
        if not isinstance(meta, dict):
            errors.append(f"hermes-version.lock contractSources missing entry for {name!r}")
            continue
        upstream_path = meta.get("upstreamPath")
        expected_sha = meta.get("sha256")
        if not isinstance(upstream_path, str) or not upstream_path:
            errors.append(f"contractSources[{name!r}] missing upstreamPath")
        if not isinstance(expected_sha, str) or not HEX_SHA256_RE.fullmatch(expected_sha):
            errors.append(f"contractSources[{name!r}] missing 64-char lowercase hex sha256")
            continue
        pinned_file = contracts_dir / name
        if not pinned_file.is_file():
            errors.append(f"Missing pinned contract snapshot: {pinned_file}")
            continue
        actual_sha = sha256_file(pinned_file)
        if actual_sha != expected_sha:
            errors.append(
                f"Pinned contract {name!r} sha256 mismatch: expected {expected_sha}, got {actual_sha}"
            )
    return lock


def _validate_managed_config(root: pathlib.Path, errors: list[str]) -> None:
    managed_path = root / "hermes" / "managed" / "config.yaml"
    if not managed_path.is_file():
        errors.append(f"Missing HERMES_MANAGED_DIR config template: {managed_path}")
        return
    try:
        cfg = load_yaml_mapping(managed_path)
    except Exception as exc:
        errors.append(f"Failed to parse {managed_path}: {exc}")
        return

    # Single-profile & gateway safety
    gateway = cfg.get("gateway")
    if not isinstance(gateway, dict):
        errors.append("managed config.yaml missing 'gateway' mapping")
    else:
        if gateway.get("allow_all_users") is not False:
            errors.append("gateway.allow_all_users must be false")
        if gateway.get("auto_multiplex_migration") is not False:
            errors.append("gateway.auto_multiplex_migration must be false")
        if gateway.get("profile_routes") != []:
            errors.append("gateway.profile_routes must be [] (single main profile)")
        if "multiplex_profiles" in gateway and gateway["multiplex_profiles"] is False:
            errors.append(
                "gateway.multiplex_profiles: false is retired in Hermes v1.0.0; omit it and pin "
                "gateway.auto_multiplex_migration: false instead"
            )

    # Loopback-only HTTP surfaces
    webapp = cfg.get("webapp")
    if not isinstance(webapp, dict):
        errors.append("managed config.yaml missing 'webapp' mapping")
    else:
        if webapp.get("enabled") is not False:
            errors.append("webapp.enabled must be false")
        if webapp.get("host") not in LOOPBACK_HOSTS:
            errors.append(f"webapp.host must be loopback, got {webapp.get('host')!r}")
        if webapp.get("public_url") not in ("", None):
            errors.append("webapp.public_url must be empty")

    dashboard = cfg.get("dashboard")
    if not isinstance(dashboard, dict):
        errors.append("managed config.yaml missing 'dashboard' mapping")
    else:
        if dashboard.get("public_url") not in ("", None):
            errors.append("dashboard.public_url must be empty")
        if dashboard.get("trusted_proxies") != []:
            errors.append("dashboard.trusted_proxies must be []")

    # External IM channels & non-loopback listener platforms disabled
    platforms = cfg.get("platforms")
    if not isinstance(platforms, dict):
        errors.append("managed config.yaml missing 'platforms' mapping")
    else:
        for plat in REQUIRED_DISABLED_PLATFORMS:
            block = platforms.get(plat)
            if not isinstance(block, dict) or block.get("enabled") is not False:
                errors.append(f"platforms.{plat}.enabled must be explicitly false")
        api_server = platforms.get("api_server")
        if isinstance(api_server, dict) and api_server.get("host") not in LOOPBACK_HOSTS:
            errors.append("platforms.api_server.host must be loopback (e.g. 127.0.0.1)")

    # Bundled external platform plugins also deny-listed
    plugins = cfg.get("plugins")
    if not isinstance(plugins, dict):
        errors.append("managed config.yaml missing 'plugins' mapping")
    else:
        if plugins.get("auto_apply") is not False:
            errors.append("plugins.auto_apply must be false")
        disabled = plugins.get("disabled")
        if not isinstance(disabled, list):
            errors.append("plugins.disabled must be a list")
        else:
            missing_plugins = sorted(set(REQUIRED_DISABLED_PLATFORM_PLUGINS) - set(disabled))
            if missing_plugins:
                errors.append(
                    "plugins.disabled missing bundled external platform plugin(s): "
                    + ", ".join(missing_plugins)
                )

    # Kanban baseline
    kanban = cfg.get("kanban")
    if not isinstance(kanban, dict):
        errors.append("managed config.yaml missing 'kanban' mapping")
    else:
        if kanban.get("dispatch_in_gateway") is not True:
            errors.append("kanban.dispatch_in_gateway must be true")
        if kanban.get("auto_decompose") is not False:
            errors.append("kanban.auto_decompose must be false")
        if kanban.get("review_dispatch") is not False:
            errors.append("kanban.review_dispatch must be false")
        if kanban.get("notify_in_gateway") is not False:
            errors.append("kanban.notify_in_gateway must be false")
        if kanban.get("dispatch_profiles") != ["default"]:
            errors.append("kanban.dispatch_profiles must be ['default'] (single main profile)")
        if kanban.get("orchestrator_profile") != "default":
            errors.append("kanban.orchestrator_profile must be 'default'")
        if kanban.get("default_assignee") != "default":
            errors.append("kanban.default_assignee must be 'default'")

    # Security baseline
    security = cfg.get("security")
    if not isinstance(security, dict):
        errors.append("managed config.yaml missing 'security' mapping")
    else:
        if security.get("allow_lazy_installs") is not False:
            errors.append("security.allow_lazy_installs must be false")
        if security.get("redact_secrets") is not True:
            errors.append("security.redact_secrets must be true")
        if security.get("protected_instruction_files") is not True:
            errors.append("security.protected_instruction_files must be true")

    updates = cfg.get("updates")
    if not isinstance(updates, dict) or updates.get("check") is not False:
        errors.append("updates.check must be false (upgrades are pinned via hermes-version.lock)")

    # Managed read-only Koto Hub loopback MCP registration (ADR-0002, ADR-0003)
    mcp_servers = cfg.get("mcp_servers")
    if not isinstance(mcp_servers, dict):
        errors.append("managed config.yaml missing 'mcp_servers' mapping")
    else:
        koto_hub_mcp = mcp_servers.get("koto_hub")
        if not isinstance(koto_hub_mcp, dict):
            errors.append("managed config.yaml missing 'mcp_servers.koto_hub' mapping")
        else:
            mcp_url = koto_hub_mcp.get("url")
            valid_mcp_url = False
            if mcp_url == "${KOTO_HUB_MCP_URL}":
                valid_mcp_url = True
            elif isinstance(mcp_url, str):
                valid_mcp_url = _is_valid_loopback_http_url(mcp_url)
            if not valid_mcp_url:
                errors.append(
                    "mcp_servers.koto_hub.url must be '${KOTO_HUB_MCP_URL}' or a loopback http:// URL, "
                    f"got {mcp_url!r}"
                )

            transport = koto_hub_mcp.get("transport")
            if transport not in (None, "streamable_http"):
                errors.append(
                    f"mcp_servers.koto_hub.transport must be 'streamable_http', got {transport!r}"
                )

            headers = koto_hub_mcp.get("headers")
            auth_header = headers.get("Authorization") if isinstance(headers, dict) else None
            if auth_header != "Bearer ${KOTO_HUB_INTERNAL_TOKEN}":
                errors.append(
                    "mcp_servers.koto_hub.headers.Authorization must be "
                    "'Bearer ${KOTO_HUB_INTERNAL_TOKEN}' (never hardcode a static token)"
                )


def _validate_plugin(root: pathlib.Path, errors: list[str]) -> None:
    plugin_dir = root / "hermes" / "plugins" / "koto-context"
    manifest_path = plugin_dir / "plugin.yaml"
    if not manifest_path.is_file():
        errors.append(f"Missing Hermes plugin manifest: {manifest_path}")
        return
    if (plugin_dir / "plugin.json").exists():
        errors.append(
            "hermes/plugins/koto-context/plugin.json must not exist alongside plugin.yaml "
            "(Hermes v1.0.0 treats plugin.json as a portable Agent Plugin manifest)"
        )
    try:
        manifest = load_yaml_mapping(manifest_path)
    except Exception as exc:
        errors.append(f"Failed to parse {manifest_path}: {exc}")
        return
    if manifest.get("name") != "koto-context":
        errors.append("koto-context plugin.yaml name must be 'koto-context'")
    if not manifest.get("version"):
        errors.append("koto-context plugin.yaml missing version")
    if not manifest.get("description"):
        errors.append("koto-context plugin.yaml missing description")
    hooks = manifest.get("provides_hooks")
    if not isinstance(hooks, list) or "pre_llm_call" not in hooks:
        errors.append("koto-context plugin.yaml provides_hooks must include 'pre_llm_call'")


def _validate_preflight_vectors(
    root: pathlib.Path,
    errors: list[str],
    *,
    locked_release_tag: str | None = None,
) -> None:
    vectors_path = root / "hermes" / "contracts" / "preflight-vectors.json"
    if not vectors_path.is_file():
        errors.append(f"Missing preflight interaction vectors: {vectors_path}")
        return
    try:
        vectors = json.loads(vectors_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        errors.append(f"Invalid JSON in {vectors_path}: {exc}")
        return

    if vectors.get("schemaVersion") != 1:
        errors.append("preflight-vectors.json schemaVersion must be 1")
    vectors_release_tag = vectors.get("hermesReleaseTag")
    if not isinstance(vectors_release_tag, str) or not SEMVER_RELEASE_TAG_RE.fullmatch(
        vectors_release_tag
    ):
        errors.append(
            "preflight-vectors.json hermesReleaseTag must be a pinned semver tag matching ^v\\d+\\.\\d+\\.\\d+$"
        )
    elif locked_release_tag is not None and vectors_release_tag != locked_release_tag:
        errors.append(
            f"preflight-vectors.json hermesReleaseTag ({vectors_release_tag!r}) does not match "
            f"hermes-version.lock releaseTag ({locked_release_tag!r})"
        )

    auth_matrix = vectors.get("wsAuthMatrix")
    if not isinstance(auth_matrix, dict):
        errors.append("preflight-vectors.json missing wsAuthMatrix object")
    else:
        required_outcomes = {
            "gatewayWsWithInteractiveSubprotocol": True,
            "gatewayWsWithNativeHttpSubprotocol": False,
            "gatewayWsWithNativeHttpHeader": False,
            "kanbanRestWithNativeHttpHeader": True,
            "kanbanEventsWsWithNativeHttpHeader": True,
            "kanbanEventsWsWithNativeHttpHeaderAndOrigin": False,
            "kanbanEventsWsWithInteractiveHeader": False,
            "kanbanEventsWsWithoutCredential": False,
        }
        for case_name, expected_accepted in required_outcomes.items():
            entry = auth_matrix.get(case_name)
            if not isinstance(entry, dict) or entry.get("accepted") is not expected_accepted:
                errors.append(
                    f"preflight-vectors.json wsAuthMatrix.{case_name}.accepted must be "
                    f"{expected_accepted!r}"
                )

    kanban_schedule = vectors.get("kanbanScheduleAutoWake")
    if not isinstance(kanban_schedule, dict):
        errors.append("preflight-vectors.json missing kanbanScheduleAutoWake object")
    else:
        if kanban_schedule.get("builtInAutoWakeVerified") is not True:
            errors.append("preflight-vectors.json kanbanScheduleAutoWake.builtInAutoWakeVerified must be true")
        if kanban_schedule.get("eventParkRemainsScheduled") is not True:
            errors.append(
                "preflight-vectors.json kanbanScheduleAutoWake.eventParkRemainsScheduled must be true"
            )


def validate_hermes_baseline(repo_root: pathlib.Path) -> list[str]:
    """Return a list of validation errors; an empty list means all checks passed."""
    errors: list[str] = []
    lock = _validate_lock(repo_root, errors)
    locked_release_tag = (
        lock.get("releaseTag")
        if isinstance(lock, dict) and isinstance(lock.get("releaseTag"), str)
        else None
    )
    _validate_managed_config(repo_root, errors)
    _validate_plugin(repo_root, errors)
    _validate_preflight_vectors(repo_root, errors, locked_release_tag=locked_release_tag)
    return errors


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    repo_root = pathlib.Path(args[0]).resolve() if args else pathlib.Path(__file__).resolve().parents[2]
    errors = validate_hermes_baseline(repo_root)
    if errors:
        print("Hermes baseline validation FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    print("Hermes version lock, HERMES_MANAGED_DIR baseline, koto-context plugin, and preflight vectors validated.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
