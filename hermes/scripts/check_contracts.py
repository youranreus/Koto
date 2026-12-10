#!/usr/bin/env python3
"""Compare pinned Hermes upstream contract snapshots against the locked Release Tag."""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import pathlib
import re
import sys
import urllib.error
import urllib.request
from typing import Any

HEX_SHA1_RE = re.compile(r"^[0-9a-f]{40}$")
GITHUB_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


@dataclasses.dataclass
class ContractComparison:
    name: str
    matched: bool
    pinned_sha256: str
    upstream_sha256: str
    summary: list[str]


@dataclasses.dataclass
class ContractDiffReport:
    ok: bool
    release_tag: str
    source: str
    comparisons: list[ContractComparison]
    errors: list[str]


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _validate_relative_path(
    raw: Any,
    *,
    label: str,
    allow_subdirs: bool,
) -> pathlib.PurePosixPath:
    if not isinstance(raw, str) or not raw:
        raise ValueError(f"Invalid {label}: must be a non-empty relative path string")
    if "\x00" in raw or "\\" in raw:
        raise ValueError(f"Invalid {label} {raw!r}: contains disallowed characters")
    posix = pathlib.PurePosixPath(raw)
    if posix.is_absolute() or pathlib.Path(raw).is_absolute():
        raise ValueError(f"Invalid {label} {raw!r}: absolute paths are not allowed")
    parts = posix.parts
    if not parts or any(part in ("", ".", "..") for part in parts):
        raise ValueError(f"Invalid {label} {raw!r}: path traversal segments are not allowed")
    if not allow_subdirs and len(parts) != 1:
        raise ValueError(f"Invalid {label} {raw!r}: must be a single filename without directories")
    return posix


def _resolve_contained_path(
    base_dir: pathlib.Path,
    raw: Any,
    *,
    label: str,
    allow_subdirs: bool,
) -> pathlib.Path:
    posix = _validate_relative_path(raw, label=label, allow_subdirs=allow_subdirs)
    base_resolved = base_dir.resolve()
    candidate = (base_resolved.joinpath(*posix.parts)).resolve()
    if candidate == base_resolved or not candidate.is_relative_to(base_resolved):
        raise ValueError(f"Invalid {label} {raw!r}: resolves outside {base_resolved}")
    return candidate


def _diff_named_items(
    pinned_items: Any,
    upstream_items: Any,
    *,
    label: str,
) -> list[str]:
    p_map = {
        item["name"]: item
        for item in (pinned_items if isinstance(pinned_items, list) else [])
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    }
    u_map = {
        item["name"]: item
        for item in (upstream_items if isinstance(upstream_items, list) else [])
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    }

    added = sorted(set(u_map) - set(p_map))
    removed = sorted(set(p_map) - set(u_map))
    changed = sorted(name for name in (set(p_map) & set(u_map)) if p_map[name] != u_map[name])

    lines: list[str] = []
    if added:
        lines.append(f"{label} added ({len(added)}): {', '.join(added[:10])}")
    if removed:
        lines.append(f"{label} removed ({len(removed)}): {', '.join(removed[:10])}")
    if changed:
        lines.append(f"{label} modified ({len(changed)}): {', '.join(changed[:10])}")
    return lines


def _diff_openrpc(pinned: dict[str, Any], upstream: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    p_info = pinned.get("info", {}) if isinstance(pinned.get("info"), dict) else {}
    u_info = upstream.get("info", {}) if isinstance(upstream.get("info"), dict) else {}
    if p_info.get("version") != u_info.get("version"):
        lines.append(f"OpenRPC info.version changed: {p_info.get('version')!r} -> {u_info.get('version')!r}")

    lines.extend(
        _diff_named_items(
            pinned.get("methods", []),
            upstream.get("methods", []),
            label="OpenRPC methods",
        )
    )
    if not lines:
        lines.append("OpenRPC payload differs outside top-level methods/info (e.g. components/schemas or formatting)")
    return lines


def _diff_control_socket_vectors(pinned: dict[str, Any], upstream: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    if pinned.get("format") != upstream.get("format"):
        lines.append(f"control-socket format changed: {pinned.get('format')!r} -> {upstream.get('format')!r}")

    lines.extend(
        _diff_named_items(
            pinned.get("vectors", []),
            upstream.get("vectors", []),
            label="Control-socket vectors",
        )
    )
    if not lines:
        lines.append("control-socket.vectors.json differs in metadata or formatting")
    return lines


def summarize_contract_drift(name: str, pinned_bytes: bytes, upstream_bytes: bytes) -> list[str]:
    try:
        pinned_obj = json.loads(pinned_bytes.decode("utf-8"))
        upstream_obj = json.loads(upstream_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return [f"Unable to parse JSON for structural diff: {exc}"]

    if name == "gateway-contract.openrpc.json" and isinstance(pinned_obj, dict) and isinstance(upstream_obj, dict):
        return _diff_openrpc(pinned_obj, upstream_obj)
    if name == "control-socket.vectors.json" and isinstance(pinned_obj, dict) and isinstance(upstream_obj, dict):
        return _diff_control_socket_vectors(pinned_obj, upstream_obj)
    return ["Contract content differs from pinned snapshot"]


def _fetch_raw_github(repository: str, ref: str, upstream_path: str, timeout: float = 30.0) -> bytes:
    url = f"https://raw.githubusercontent.com/{repository}/{ref}/{upstream_path}"
    req = urllib.request.Request(url, headers={"User-Agent": "koto-hermes-contract-gate/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def compare_contracts(
    repo_root: pathlib.Path,
    *,
    upstream_dir: pathlib.Path | None = None,
    fetch_upstream: bool = False,
) -> ContractDiffReport:
    lock_path = repo_root / "hermes" / "hermes-version.lock"
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    repository = str(lock.get("repository", ""))
    release_tag = str(lock.get("releaseTag", ""))
    commit_sha = str(lock.get("commitSha", ""))
    contract_sources = lock["contractSources"]

    errors: list[str] = []
    comparisons: list[ContractComparison] = []

    if upstream_dir is None and not fetch_upstream:
        errors.append("Must pass either upstream_dir or fetch_upstream=True")
        return ContractDiffReport(
            ok=False,
            release_tag=release_tag,
            source="none",
            comparisons=[],
            errors=errors,
        )

    if upstream_dir is None:
        if not GITHUB_REPO_RE.fullmatch(repository):
            errors.append(f"Invalid repository in hermes-version.lock: {repository!r}")
        if not HEX_SHA1_RE.fullmatch(commit_sha):
            errors.append(
                f"Invalid commitSha in hermes-version.lock (expected 40-char lowercase hex): {commit_sha!r}"
            )
        if errors:
            return ContractDiffReport(
                ok=False,
                release_tag=release_tag,
                source=f"github:{repository}@{commit_sha}",
                comparisons=[],
                errors=errors,
            )

    source_label = str(upstream_dir) if upstream_dir is not None else f"github:{repository}@{commit_sha}"
    contracts_dir = repo_root / "hermes" / "contracts"

    for name, meta in contract_sources.items():
        upstream_rel = meta.get("upstreamPath")
        expected_sha = meta.get("sha256")
        try:
            pinned_path = _resolve_contained_path(
                contracts_dir,
                name,
                label="contract name",
                allow_subdirs=False,
            )
            upstream_posix = _validate_relative_path(
                upstream_rel,
                label=f"upstreamPath for {name!r}",
                allow_subdirs=True,
            )
        except ValueError as exc:
            errors.append(str(exc))
            continue

        if not pinned_path.is_file():
            errors.append(f"Missing pinned contract file: {pinned_path}")
            continue
        pinned_bytes = pinned_path.read_bytes()
        pinned_sha = _sha256_bytes(pinned_bytes)
        if pinned_sha != expected_sha:
            errors.append(
                f"Pinned {name} sha256 ({pinned_sha}) does not match hermes-version.lock ({expected_sha})"
            )

        try:
            if upstream_dir is not None:
                upstream_file = _resolve_contained_path(
                    upstream_dir,
                    upstream_rel,
                    label=f"upstreamPath for {name!r}",
                    allow_subdirs=True,
                )
                if not upstream_file.is_file():
                    errors.append(f"Missing upstream contract file: {upstream_file}")
                    continue
                upstream_bytes = upstream_file.read_bytes()
            else:
                upstream_bytes = _fetch_raw_github(repository, commit_sha, upstream_posix.as_posix())
        except (OSError, ValueError, urllib.error.URLError) as exc:
            errors.append(f"Failed to load upstream {name} ({upstream_rel}): {exc}")
            continue

        upstream_sha = _sha256_bytes(upstream_bytes)
        matched = pinned_bytes == upstream_bytes
        summary = [] if matched else summarize_contract_drift(name, pinned_bytes, upstream_bytes)
        comparisons.append(
            ContractComparison(
                name=name,
                matched=matched,
                pinned_sha256=pinned_sha,
                upstream_sha256=upstream_sha,
                summary=summary,
            )
        )
        if not matched:
            errors.append(f"Contract drift detected in {name}: {'; '.join(summary)}")

    ok = len(errors) == 0 and len(comparisons) == len(contract_sources)
    return ContractDiffReport(
        ok=ok,
        release_tag=release_tag,
        source=source_label,
        comparisons=comparisons,
        errors=errors,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify pinned Hermes contracts match upstream.")
    parser.add_argument(
        "--repo-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[2],
        help="Path to the Koto repository root.",
    )
    parser.add_argument(
        "--upstream-dir",
        type=pathlib.Path,
        default=None,
        help="Path to a local checkout of NousResearch/hermes-agent at the locked release tag.",
    )
    parser.add_argument(
        "--fetch-upstream",
        action="store_true",
        help="Fetch raw upstream contract files from GitHub at the locked immutable commitSha.",
    )
    args = parser.parse_args(argv)

    report = compare_contracts(
        args.repo_root.resolve(),
        upstream_dir=args.upstream_dir.resolve() if args.upstream_dir else None,
        fetch_upstream=args.fetch_upstream,
    )
    for cmp in report.comparisons:
        status = "MATCH" if cmp.matched else "DRIFT"
        print(f"[{status}] {cmp.name} (pinned={cmp.pinned_sha256[:12]} upstream={cmp.upstream_sha256[:12]})")
        for line in cmp.summary:
            print(f"    {line}")
    if not report.ok:
        for err in report.errors:
            print(f"ERROR: {err}", file=sys.stderr)
        return 1
    print(f"All pinned Hermes contracts match {report.source} ({report.release_tag}).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
