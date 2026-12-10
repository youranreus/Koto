"""Zero-fork koto-context plugin for Hermes Mind sidecar (ADR-0003).

Registers a lightweight ``pre_llm_call`` hook that will inject compact cross-machine
situation snapshots (online/offline Machines, active/pending Coding Sessions, and
pending review Tasks) supplied by Koto Hub in M3 without modifying Hermes core.
"""

from __future__ import annotations

from typing import Any, Optional


def _on_pre_llm_call(
    session_id: str = "",
    user_message: str = "",
    conversation_history: Optional[list[dict[str, Any]]] = None,
    is_first_turn: bool = False,
    model: str = "",
    platform: str = "",
    **_: Any,
) -> Optional[dict[str, Any]]:
    """Return optional per-turn context payload to append to the user turn.

    In M0 this hook is a verified no-op (returns ``None``) so Hermes plugin admission
    and lifecycle wiring are validated ahead of M3 Hub integration.
    """
    _ = (session_id, user_message, conversation_history, is_first_turn, model, platform)
    return None


def register(ctx: Any) -> None:
    """Hermes plugin entry point called by PluginManager on load."""
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
