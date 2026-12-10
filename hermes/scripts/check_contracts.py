#!/usr/bin/env python3
"""Compare pinned Hermes upstream contract snapshots against the locked Release Tag."""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import pathlib
import sys
import urllib.error
import urllib.request
from typing import Any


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


def _diff_openrpc(pinned: dict[str, Any], upstream: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    p_info = pinned.get("info", {}) if isinstance(pinned.get("info"), dict) else {}
    u_info = upstream.get("info", {}) if isinstance(upstream.get("info"), dict) else {}
    if p_info.get("version") != u_info.get("version"):
        lines.append(f"OpenRPC info.version changed: {p_info.get('version')!r} -> {u_info.get('version')!r}")

    p_methods = {
        m["name"]: m
        for m in pinned.get("methods", [])
        if isinstance(m, dict) and isinstance(m.get("name"), str)
    }
    u_methods = {
        m["name"]: m
        for m in upstream.get("methods", [])
        if isinstance(m, dict) and isinstance(m.get("name"), str)
    }

    added = sorted(set(u_methods) - set(p_methods))
    removed = sorted(set(p_methods) - set(u_methods))
    changed = sorted(
        name for name in (set(p_methods) & set(u_methods)) if p_methods[name] != u_methods[name]
    )
    if added:
        lines.append(f"OpenRPC methods added ({len(added)}): {', '.join(added[:10])}")
    if removed:
        lines.append(f"OpenRPC methods removed ({len(removed)}): {', '.join(removed[:10])}")
    if changed:
        lines.append(f"OpenRPC methods modified ({len(changed)}): {', '.join(changed[:10])}")
    if not lines:
        lines.append("OpenRPC payload differs outside top-level methods/info (e.g. components/schemas or formatting)")
    return lines


def _diff_control_socket_vectors(pinned: dict[str, Any], upstream: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    if pinned.get("format") != upstream.get("format"):
        lines.append(f"control-socket format changed: {pinned.get('format')!r} -> {upstream.get('format')!r}")

    p_vectors = {
        v["name"]: v
        for v in pinned.get("vectors", [])
        if isinstance(v, dict) and isinstance(v.get("name"), str)
    }
    u_vectors = {
        v["name"]: v
        for v in upstream.get("vectors", [])
        if isinstance(v, dict) and isinstance(v.get("name"), str)
    }

    added = sorted(set(u_vectors) - set(p_vectors))
    removed = sorted(set(p_vectors) - set(u_vectors))
    changed = sorted(
        name for name in (set(p_vectors) & set(u_vectors)) if p_vectors[name] != u_vectors[name]
    )
    if added:
        lines.append(f"Control-socket vectors added ({len(added)}): {', '.join(added[:10])}")
    if removed:
        lines.append(f"Control-socket vectors removed ({len(removed)}): {', '.join(removed[:10])}")
    if changed:
        lines.append(f"Control-socket vectors modified ({len(changed)}): {', '.join(changed[:10])}")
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
    repository = str(lock["repository"])
    release_tag = str(lock["releaseTag"])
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

    source_label = str(upstream_dir) if upstream_dir is not None else f"github:{repository}@{release_tag}"

    for name, meta in contract_sources.items():
        upstream_rel = meta["upstreamPath"]
        expected_sha = meta["sha256"]
        pinned_path = repo_root / "hermes" / "contracts" / name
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
                upstream_file = upstream_dir / upstream_rel
                if not upstream_file.is_file():
                    errors.append(f"Missing upstream contract file: {upstream_file}")
                    continue
                upstream_bytes = upstream_file.read_bytes()
            else:
                upstream_bytes = _fetch_raw_github(repository, release_tag, upstream_rel)
        except (OSError, urllib.error.URLError) as exc:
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
        help="Fetch raw upstream contract files from GitHub at the locked releaseTag.",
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
