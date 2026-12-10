"""Zero-fork koto-context plugin scaffold for Hermes Sidecar (ADR-0003)."""

from __future__ import annotations

from typing import Any


def pre_llm_call(context: dict[str, Any]) -> dict[str, Any]:
    """Placeholder hook for injecting compact cross-machine status into Mind turns."""
    return context
