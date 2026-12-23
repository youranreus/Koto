"""Zero-fork koto-context plugin for Hermes Mind sidecar (ADR-0002, ADR-0003).

Registers a lightweight ``pre_llm_call`` hook that fetches a compact live cross-machine
situation snapshot (online/offline Machines, active/attention/approval-pending Coding
Sessions, and review-pending Kanban Task count) from Koto Hub's loopback-only internal
endpoint and returns ``{"context": "..."}`` for ephemeral per-turn injection.

Security & resilience invariants:
- Standard library only (zero third-party runtime dependencies; host_ready safe).
- Strictly loopback-only HTTP URL (127.0.0.1 / ::1 / localhost); refuses external hosts.
- Bypasses HTTP(S)_PROXY via ``ProxyHandler({})`` so loopback calls never leave the host.
- Enforces strict timeout and bounded payload size; any failure degrades silently to ``None``
  so Mind Sessions are never blocked or broken.
"""

from __future__ import annotations

import json
import os
from typing import Any, Optional
import urllib.error
import urllib.parse
import urllib.request

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})
DEFAULT_TIMEOUT_SECONDS = 0.75
MIN_TIMEOUT_SECONDS = 0.05
MAX_TIMEOUT_SECONDS = 5.0
MAX_RESPONSE_BYTES = 65_536
MAX_CONTEXT_CHARS = 3_200


def _resolve_timeout_seconds() -> float:
    raw = os.environ.get("KOTO_HUB_CONTEXT_TIMEOUT_SECONDS", "").strip()
    if not raw:
        return DEFAULT_TIMEOUT_SECONDS
    try:
        parsed = float(raw)
    except ValueError:
        return DEFAULT_TIMEOUT_SECONDS
    if parsed != parsed:  # NaN guard
        return DEFAULT_TIMEOUT_SECONDS
    return max(MIN_TIMEOUT_SECONDS, min(MAX_TIMEOUT_SECONDS, parsed))


def _build_validated_loopback_url(base_url: str, session_id: str) -> Optional[str]:
    trimmed = base_url.strip()
    if not trimmed:
        return None
    try:
        parsed = urllib.parse.urlsplit(trimmed)
    except ValueError:
        return None
    if parsed.scheme.lower() != "http":
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    hostname = (parsed.hostname or "").lower()
    if hostname not in LOOPBACK_HOSTS:
        return None
    if not session_id:
        return trimmed
    existing_params = urllib.parse.parse_qsl(parsed.query, keep_blank_values=False)
    filtered = [(k, v) for k, v in existing_params if k != "sessionId"]
    filtered.append(("sessionId", session_id))
    query = urllib.parse.urlencode(filtered)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, query, ""))


def _format_machine_entry(machine: dict[str, Any]) -> str:
    name = str(machine.get("name") or machine.get("machineId") or "unknown")
    machine_id = str(machine.get("machineId") or "")
    if machine_id and machine_id != name:
        return f"{name} [{machine_id}]"
    return name


def _format_session_line(session: dict[str, Any]) -> str:
    status = str(session.get("status") or "unknown")
    title = str(session.get("title") or session.get("sessionId") or "untitled")
    if len(title) > 72:
        title = title[:69] + "..."
    machine_id = str(session.get("machineId") or "?")
    project_name = str(session.get("projectName") or session.get("projectId") or "?")
    branch = str(session.get("branch") or "")
    harness = str(session.get("harnessId") or "")
    uri = str(session.get("uri") or "")

    meta_parts = [f"{machine_id}/{project_name}"]
    if branch:
        meta_parts.append(f"branch:{branch}")
    if harness:
        meta_parts.append(harness)
    meta = ", ".join(meta_parts)
    if uri:
        return f'- [{status}] "{title}" ({meta}) {uri}'
    return f'- [{status}] "{title}" ({meta})'


def _format_situation_snapshot(payload: dict[str, Any]) -> Optional[str]:
    if not isinstance(payload, dict):
        return None

    machines_raw = payload.get("machines")
    machines = [m for m in machines_raw if isinstance(m, dict)] if isinstance(machines_raw, list) else []

    online_machines = [m for m in machines if str(m.get("status", "")).lower() == "online"]
    offline_machines = [m for m in machines if str(m.get("status", "")).lower() != "online"]

    lines: list[str] = ["[Koto Live Situation]"]
    panic_block = payload.get("panic")
    if isinstance(panic_block, dict):
        global_active = bool(panic_block.get("globalActive", False))
        locked_raw = panic_block.get("lockedMachineIds")
        locked_ids = (
            [str(mid) for mid in locked_raw if isinstance(mid, str) and mid]
            if isinstance(locked_raw, list)
            else []
        )
        if global_active:
            reason = str(panic_block.get("globalReason") or "").strip()
            reason_suffix = f" ({reason})" if reason else ""
            lines.append(
                f"Panic Stop: GLOBAL ACTIVE{reason_suffix} — all cross-machine writes locked to read-only"
            )
        elif locked_ids:
            listed = ", ".join(locked_ids[:8])
            suffix = f" +{len(locked_ids) - 8} more" if len(locked_ids) > 8 else ""
            lines.append(
                f"Panic Stop: active on machines ({listed}{suffix}) — writes locked to read-only"
            )

    if machines:
        machine_segments: list[str] = []
        if online_machines:
            names = ", ".join(_format_machine_entry(m) for m in online_machines[:8])
            suffix = f" +{len(online_machines) - 8} more" if len(online_machines) > 8 else ""
            machine_segments.append(f"{len(online_machines)} online ({names}{suffix})")
        else:
            machine_segments.append("0 online")
        if offline_machines:
            names = ", ".join(_format_machine_entry(m) for m in offline_machines[:8])
            suffix = f" +{len(offline_machines) - 8} more" if len(offline_machines) > 8 else ""
            machine_segments.append(f"{len(offline_machines)} offline ({names}{suffix})")
        lines.append("Machines: " + "; ".join(machine_segments))
    else:
        lines.append("Machines: none enrolled yet")

    sessions_block = payload.get("codingSessions")
    if isinstance(sessions_block, dict):
        pending_raw = sessions_block.get("pendingApproval")
        attention_raw = sessions_block.get("attention")
        active_raw = sessions_block.get("active")

        pending = [s for s in pending_raw if isinstance(s, dict)] if isinstance(pending_raw, list) else []
        attention = [s for s in attention_raw if isinstance(s, dict)] if isinstance(attention_raw, list) else []
        active = [s for s in active_raw if isinstance(s, dict)] if isinstance(active_raw, list) else []

        total_pending = int(sessions_block.get("totalPendingApprovalCount", len(pending)) or 0)
        total_attention = int(sessions_block.get("totalAttentionCount", len(attention)) or 0)
        total_active = int(sessions_block.get("totalActiveCount", len(active)) or 0)

        lines.append(
            f"Coding Sessions: {total_active} active, {total_pending} awaiting approval, "
            f"{total_attention} needs attention"
        )
        # Prioritize awaiting_approval -> attention -> active, bounded cleanly
        seen_ids: set[str] = set()
        highlighted: list[dict[str, Any]] = []
        for group in (pending[:5], attention[:5], active[:6]):
            for item in group:
                sid = str(item.get("sessionId") or "")
                if sid and sid in seen_ids:
                    continue
                if sid:
                    seen_ids.add(sid)
                highlighted.append(item)
                if len(highlighted) >= 10:
                    break
            if len(highlighted) >= 10:
                break
        for item in highlighted:
            lines.append(_format_session_line(item))

    proposals_block = payload.get("dispatchProposals")
    if isinstance(proposals_block, dict):
        pending_proposals_raw = proposals_block.get("pending")
        pending_proposals = (
            [p for p in pending_proposals_raw if isinstance(p, dict)]
            if isinstance(pending_proposals_raw, list)
            else []
        )
        pending_proposal_count = int(
            proposals_block.get("pendingCount", len(pending_proposals)) or 0
        )
        lines.append(f"Dispatch Proposals: {pending_proposal_count} pending approval")
        for item in pending_proposals[:5]:
            pid = str(item.get("proposalId") or "?")
            action = str(item.get("action") or "dispatch")
            machine_name = str(item.get("targetMachineName") or item.get("targetMachineId") or "?")
            project_name = str(item.get("targetProjectName") or item.get("targetProjectId") or "?")
            lines.append(f"- [{action}] {machine_name}/{project_name} ({pid})")

    tasks_block = payload.get("tasks")
    if isinstance(tasks_block, dict):
        pending_review = int(tasks_block.get("pendingReviewCount", 0) or 0)
        in_progress = int(tasks_block.get("inProgressCount", 0) or 0)
        scheduled = int(tasks_block.get("scheduledCount", 0) or 0)
        available = tasks_block.get("available", True)
        if available:
            lines.append(
                f"Tasks (Kanban): {pending_review} pending review, "
                f"{in_progress} in progress, {scheduled} scheduled"
            )
        else:
            lines.append("Tasks (Kanban): summary temporarily unavailable")

    lines.append(
        "Tip: Use Koto Hub MCP tools for cross-machine search, transcripts, diffs, "
        "live project files/git status, and the 4 managed Coding Session dispatch primitives."
    )

    rendered = "\n".join(lines).strip()
    if len(rendered) > MAX_CONTEXT_CHARS:
        rendered = rendered[: MAX_CONTEXT_CHARS - 3] + "..."
    return rendered if rendered else None


def _fetch_situation_snapshot(url: str, token: str, timeout_seconds: float) -> Optional[dict[str, Any]]:
    headers = {
        "Accept": "application/json",
        "Cache-Control": "no-store",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    request = urllib.request.Request(url, headers=headers, method="GET")
    # Explicitly disable proxies so loopback calls never route through HTTP_PROXY/HTTPS_PROXY.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=timeout_seconds) as response:
        status = getattr(response, "status", 200)
        if status != 200:
            return None
        raw_bytes = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw_bytes) > MAX_RESPONSE_BYTES:
            return None
        decoded = json.loads(raw_bytes.decode("utf-8"))
        return decoded if isinstance(decoded, dict) else None


def _on_pre_llm_call(
    session_id: str = "",
    user_message: str = "",
    conversation_history: Optional[list[dict[str, Any]]] = None,
    is_first_turn: bool = False,
    model: str = "",
    platform: str = "",
    **_: Any,
) -> Optional[dict[str, Any]]:
    """Fetch compact Koto Hub situation snapshot and return ephemeral turn context.

    Returns ``{"context": "..."}`` per Hermes Agent's ``pre_llm_call`` hook contract,
    or ``None`` on unconfigured/timeout/unreachable/error states so Mind never blocks.
    """
    _ = (user_message, conversation_history, is_first_turn, model, platform)
    base_url = os.environ.get("KOTO_HUB_CONTEXT_URL", "")
    token = os.environ.get("KOTO_HUB_INTERNAL_TOKEN", "").strip()
    url = _build_validated_loopback_url(base_url, session_id or "")
    if url is None:
        return None

    timeout_seconds = _resolve_timeout_seconds()
    try:
        payload = _fetch_situation_snapshot(url, token, timeout_seconds)
        if payload is None:
            return None
        rendered = _format_situation_snapshot(payload)
        if not rendered:
            return None
        return {"context": rendered + """

Use the native clarify tool when you need an answer during this turn.
Never repeat a clarify request in your final reply. For an asynchronous
question that the user can answer after the turn ends, append exactly one
<koto-question> JSON block on its own line at the end of your final reply.
Keep any introductory context outside it. Don't repeat questions as plain text.
Use unique IDs and distinct option values. Omit options for free text.
Example:
<koto-question>{"dismissible":false,"questions":[{"id":"route","header":"路线","question":"去哪儿？","options":[{"label":"海边","description":"看日出","value":"sea"},{"label":"山区","description":"徒步","value":"hill"}],"multiSelect":false,"required":true,"allowCustom":true}]}</koto-question>
"""}
    except Exception:
        # Strict graceful degradation: never block or fail a Mind turn.
        return None


def register(ctx: Any) -> None:
    """Hermes plugin entry point called by PluginManager on load."""
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
