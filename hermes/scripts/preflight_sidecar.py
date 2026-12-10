#!/usr/bin/env python3
"""Reproducible empirical preflight for Koto's encapsulated Hermes v1.0.0 Sidecar (Issue #21).

Verifies against a real Hermes Agent v1.0.0 runtime under an isolated HERMES_HOME and Koto's
read-only HERMES_MANAGED_DIR:
  1. `hermes gateway ensure --json` startup, readiness, loopback-only binding, and single-profile.
  2. `gateway.sock` same-UID (SO_PEERCRED / getpeereid) `identify`, `resolve-profile`, and
     `session-ticket` (`interactive` and `native-http` purposes).
  3. WebSocket & REST auth matrix across `hermes-gateway-v1` (`/api/ws`), `/api/plugins/kanban/*`,
     and `/api/plugins/kanban/events` WS (including purpose-binding and Origin refusal).
  4. Built-in `kanban_schedule` due-time auto-wake-up (`wake_due_scheduled` via live gateway
     dispatcher tick) vs event-park behavior (no deadline), observed live over
     `/api/plugins/kanban/events` WS.
"""

from __future__ import annotations

import argparse
import base64
import datetime
import hashlib
import http.client
import json
import os
import pathlib
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
from typing import Any

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OP_TEXT = 0x1
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA


def resolve_control_socket(hermes_home: pathlib.Path) -> pathlib.Path:
    """Resolve the active POSIX gateway.sock path, following gateway.sock.path when present."""
    direct = hermes_home / "gateway.sock"
    if direct.exists():
        return direct
    pointer = hermes_home / "gateway.sock.path"
    if pointer.is_file():
        target = pathlib.Path(pointer.read_text(encoding="utf-8").strip())
        if target.is_absolute() and target.exists():
            return target
    raise FileNotFoundError(f"Could not locate gateway.sock under {hermes_home}")


def control_socket_call(
    socket_path: pathlib.Path,
    payload: dict[str, Any],
    *,
    timeout: float = 10.0,
) -> dict[str, Any]:
    """Send one JSON-line request over the POSIX control socket and parse the JSON-line reply."""
    raw_line = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        sock.connect(str(socket_path))
        sock.sendall(raw_line)
        buf = bytearray()
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            buf.extend(chunk)
            if b"\n" in buf:
                break
    line = bytes(buf).split(b"\n", 1)[0].decode("utf-8")
    return json.loads(line)


class LoopbackWebSocket:
    """Minimal RFC 6455 client over stdlib TCP sockets for exact handshake & close-code inspection."""

    def __init__(
        self,
        sock: socket.socket,
        status: int,
        reason: str,
        headers: dict[str, str],
        buffered: bytes,
    ) -> None:
        self._sock = sock
        self.status = status
        self.reason = reason
        self.headers = headers
        self._buf = bytearray(buffered)
        self.closed = False

    @classmethod
    def connect(
        cls,
        host: str,
        port: int,
        path: str,
        *,
        subprotocols: list[str] | None = None,
        extra_headers: dict[str, str] | None = None,
        timeout: float = 10.0,
    ) -> tuple[bool, int, dict[str, str], "LoopbackWebSocket | None", str]:
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        expected_accept = base64.b64encode(
            hashlib.sha1((key + WS_GUID).encode("ascii")).digest()
        ).decode("ascii")

        headers: list[tuple[str, str]] = [
            ("Host", f"{host}:{port}"),
            ("Upgrade", "websocket"),
            ("Connection", "Upgrade"),
            ("Sec-WebSocket-Key", key),
            ("Sec-WebSocket-Version", "13"),
        ]
        if subprotocols:
            headers.append(("Sec-WebSocket-Protocol", ", ".join(subprotocols)))
        if extra_headers:
            for k, v in extra_headers.items():
                headers.append((k, v))

        request_lines = [f"GET {path} HTTP/1.1"] + [f"{k}: {v}" for k, v in headers] + ["", ""]
        raw_req = "\r\n".join(request_lines).encode("utf-8")

        sock = socket.create_connection((host, port), timeout=timeout)
        sock.settimeout(timeout)
        sock.sendall(raw_req)

        raw = bytearray()
        while b"\r\n\r\n" not in raw:
            chunk = sock.recv(4096)
            if not chunk:
                break
            raw.extend(chunk)

        if b"\r\n\r\n" not in raw:
            sock.close()
            return False, 0, {}, None, "EOF before HTTP response headers"

        head_bytes, rest = bytes(raw).split(b"\r\n\r\n", 1)
        lines = head_bytes.decode("iso-8859-1").split("\r\n")
        status_parts = lines[0].split(" ", 2)
        status = int(status_parts[1]) if len(status_parts) >= 2 else 0
        reason = status_parts[2] if len(status_parts) >= 3 else ""
        resp_headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                resp_headers[k.strip().lower()] = v.strip()

        if status != 101:
            body_preview = rest.decode("utf-8", errors="replace")[:240]
            sock.close()
            return False, status, resp_headers, None, f"HTTP {status} {reason}: {body_preview}".strip()

        actual_accept = resp_headers.get("sec-websocket-accept", "")
        if actual_accept != expected_accept:
            sock.close()
            return False, status, resp_headers, None, "Invalid Sec-WebSocket-Accept"

        ws = cls(sock, status, reason, resp_headers, rest)
        return True, status, resp_headers, ws, "HTTP 101 Switching Protocols"

    def _read_exact(self, n: int, timeout: float) -> bytes:
        self._sock.settimeout(timeout)
        while len(self._buf) < n:
            chunk = self._sock.recv(max(4096, n - len(self._buf)))
            if not chunk:
                raise EOFError("WebSocket closed before full frame received")
            self._buf.extend(chunk)
        out = bytes(self._buf[:n])
        del self._buf[:n]
        return out

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        mask_key = os.urandom(4)
        length = len(payload)
        header = bytearray([0x80 | opcode])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask_key)
        masked = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        self._sock.sendall(bytes(header) + masked)

    def send_json(self, obj: dict[str, Any]) -> None:
        self._send_frame(OP_TEXT, json.dumps(obj, separators=(",", ":")).encode("utf-8"))

    def recv_frame(self, *, timeout: float = 5.0) -> tuple[int, bytes]:
        while True:
            b1, b2 = self._read_exact(2, timeout)
            opcode = b1 & 0x0F
            masked = bool(b2 & 0x80)
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read_exact(2, timeout))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read_exact(8, timeout))[0]
            mask_key = self._read_exact(4, timeout) if masked else b""
            payload = self._read_exact(length, timeout) if length else b""
            if masked:
                payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
            if opcode == OP_PING:
                self._send_frame(OP_PONG, payload)
                continue
            return opcode, payload

    def recv_json(self, *, timeout: float = 5.0) -> tuple[str, Any]:
        opcode, payload = self.recv_frame(timeout=timeout)
        if opcode == OP_CLOSE:
            code = struct.unpack("!H", payload[:2])[0] if len(payload) >= 2 else 1005
            reason = payload[2:].decode("utf-8", errors="replace") if len(payload) > 2 else ""
            return "close", {"code": code, "reason": reason}
        if opcode == OP_TEXT:
            return "text", json.loads(payload.decode("utf-8"))
        return f"opcode:{opcode}", payload.hex()

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            try:
                self._send_frame(OP_CLOSE, struct.pack("!H", 1000))
            except OSError:
                pass
            try:
                self._sock.close()
            except OSError:
                pass


def loopback_http_json(
    host: str,
    port: int,
    method: str,
    path: str,
    *,
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
    timeout: float = 15.0,
) -> tuple[int, Any]:
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    try:
        req_headers = dict(headers or {})
        raw_body: bytes | None = None
        if body is not None:
            raw_body = json.dumps(body).encode("utf-8")
            req_headers.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=raw_body, headers=req_headers)
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8", errors="replace")
        try:
            parsed: Any = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            parsed = raw
        return resp.status, parsed
    finally:
        conn.close()


def _parse_origin(origin: str) -> tuple[str, int]:
    parsed = urllib.parse.urlparse(origin)
    if parsed.hostname not in ("127.0.0.1", "::1", "localhost"):
        raise AssertionError(f"Expected loopback api_origin, got {origin!r}")
    if parsed.port is None:
        raise AssertionError(f"Expected explicit port in api_origin, got {origin!r}")
    return parsed.hostname, parsed.port


def _mint_ticket(
    sock_path: pathlib.Path,
    *,
    profile_id: str,
    instance_id: str,
    purpose: str,
    req_id: int,
) -> dict[str, Any]:
    reply = control_socket_call(
        sock_path,
        {
            "protocol": 1,
            "id": req_id,
            "verb": "session-ticket",
            "params": {
                "profile_id": profile_id,
                "instance_id": instance_id,
                "purpose": purpose,
            },
        },
    )
    if not reply.get("ok"):
        raise RuntimeError(f"Failed to mint {purpose!r} ticket: {reply}")
    return reply


def sanitize_value(
    value: Any,
    *,
    replacements: list[tuple[str, str]],
) -> Any:
    """Recursively replace ephemeral strings (paths, ports, tickets, IDs) with stable placeholders."""
    if isinstance(value, str):
        out = value
        for needle, placeholder in replacements:
            if needle:
                out = out.replace(needle, placeholder)
        return out
    if isinstance(value, list):
        return [sanitize_value(v, replacements=replacements) for v in value]
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for k, v in value.items():
            if k == "ticket" and isinstance(v, str) and v:
                result[k] = "$TICKET"
            elif k in ("code_sha", "install_code_sha", "client_code_sha") and isinstance(v, str) and v:
                result[k] = "$CODE_SHA"
            elif k == "pid" and isinstance(v, int):
                result[k] = "$PID"
            elif k == "start_time" and isinstance(v, (int, float)):
                result[k] = "$START_TIME"
            elif k in ("ts", "created_at", "updated_at", "scheduled_until", "deadline") and isinstance(
                v, (int, float)
            ):
                result[k] = "$EPOCH"
            else:
                result[k] = sanitize_value(v, replacements=replacements)
        return result
    return value


def _stop_gateway(hermes_bin: str, env: dict[str, str], hermes_home: pathlib.Path) -> None:
    try:
        subprocess.run(
            [hermes_bin, "gateway", "stop", "-y"],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
    except Exception:
        pass

    # Fallback: check gateway_state.json / gateway.pid to guarantee zero leaked daemons.
    pids: set[int] = set()
    state_file = hermes_home / "gateway_state.json"
    if state_file.is_file():
        try:
            state = json.loads(state_file.read_text(encoding="utf-8"))
            if isinstance(state.get("pid"), int) and state["pid"] > 1:
                pids.add(state["pid"])
        except Exception:
            pass
    pid_file = hermes_home / "gateway.pid"
    if pid_file.is_file():
        try:
            raw = pid_file.read_text(encoding="utf-8").strip()
            data = json.loads(raw) if raw.startswith("{") else {"pid": int(raw)}
            if isinstance(data.get("pid"), int) and data["pid"] > 1:
                pids.add(data["pid"])
        except Exception:
            pass

    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            continue
        except PermissionError:
            continue
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                break
            time.sleep(0.1)
        else:
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass


def run_preflight(
    *,
    repo_root: pathlib.Path,
    hermes_bin: str,
    timeout: int = 45,
) -> dict[str, Any]:
    managed_dir = repo_root / "hermes" / "managed"
    if not (managed_dir / "config.yaml").is_file():
        raise FileNotFoundError(f"Missing managed config.yaml at {managed_dir}")

    # Short temp path keeps AF_UNIX gateway.sock well below macOS's 104-byte limit.
    tmp_home = pathlib.Path(tempfile.mkdtemp(prefix="kh-", dir="/tmp")).resolve()
    env = dict(os.environ)
    env["HERMES_HOME"] = str(tmp_home)
    env["HERMES_MANAGED_DIR"] = str(managed_dir)
    # Deliberately inject external channel & listener credentials to verify HERMES_MANAGED_DIR
    # blocks them at runtime even when credentials exist in process environment.
    env["TELEGRAM_BOT_TOKEN"] = "123456:KOTO_PREFLIGHT_BLOCKED_TOKEN"
    env["API_SERVER_KEY"] = "sk-koto-preflight-blocked-api-key-123456"
    env["WEBHOOK_ENABLED"] = "true"
    # Prevent any ambient proxy from intercepting loopback HTTP.
    env.pop("HTTP_PROXY", None)
    env.pop("HTTPS_PROXY", None)
    env.pop("http_proxy", None)
    env.pop("https_proxy", None)

    # User-layer config tunes dispatcher tick interval to 2s so live wake_due_scheduled is
    # observed in real time while HERMES_MANAGED_DIR remains 100% unmodified.
    (tmp_home / "config.yaml").write_text(
        "kanban:\n  dispatch_interval_seconds: 2\n",
        encoding="utf-8",
    )

    kanban_ws: LoopbackWebSocket | None = None
    try:
        # 1. Version check
        ver_proc = subprocess.run(
            [hermes_bin, "--version"],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=True,
        )
        version_line = ver_proc.stdout.strip().splitlines()[0]

        # 2. `hermes gateway ensure --json`
        ensure_proc = subprocess.run(
            [hermes_bin, "gateway", "ensure", "--json", "--timeout", str(timeout)],
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout + 15,
            check=False,
        )
        if ensure_proc.returncode != 0:
            raise RuntimeError(
                f"hermes gateway ensure failed (exit {ensure_proc.returncode}): "
                f"stdout={ensure_proc.stdout!r} stderr={ensure_proc.stderr!r}"
            )
        ensure_payload = json.loads(ensure_proc.stdout)
        assert ensure_payload.get("state") == "ready", f"Unexpected ensure state: {ensure_payload}"
        assert ensure_payload.get("reason_code") is None, f"Unexpected reason_code: {ensure_payload}"
        endpoint = ensure_payload["endpoint"]
        api_origin = str(endpoint["api_origin"])
        host, port = _parse_origin(api_origin)
        profile_id = str(endpoint["profile_id"])
        instance_id = str(endpoint["instance_id"])

        # 3. Direct POSIX gateway.sock interactions (same-UID SO_PEERCRED / getpeereid)
        sock_path = resolve_control_socket(tmp_home)
        identify_reply = control_socket_call(sock_path, {"protocol": 1, "id": 1, "verb": "identify"})
        assert identify_reply.get("ok") is True, f"identify failed: {identify_reply}"
        served_profiles = identify_reply["result"]["served_profiles"]
        assert len(served_profiles) == 1, f"Expected single main profile, got {served_profiles}"

        resolve_reply = control_socket_call(
            sock_path,
            {"protocol": 1, "id": 2, "verb": "resolve-profile", "params": {"home": profile_id}},
        )
        assert resolve_reply.get("ok") is True and resolve_reply["result"]["attachable"] is True
        resolved_ep = resolve_reply["result"]["endpoint"]
        ws_protocol = str(resolved_ep["ws_protocol"])
        ticket_prefix = str(resolved_ep["ticket_protocol_prefix"])
        assert ws_protocol == "hermes-gateway-v1", f"Unexpected ws_protocol: {ws_protocol}"
        assert ticket_prefix == "hermes-gateway-ticket.", f"Unexpected ticket prefix: {ticket_prefix}"
        assert resolved_ep["ws_url"] == f"ws://{host}:{port}/api/ws", f"Unexpected ws_url: {resolved_ep}"

        interactive_ticket_reply = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="interactive",
            req_id=3,
        )
        native_http_ticket_reply = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="native-http",
            req_id=4,
        )

        # 4. WebSocket & REST Auth Matrix
        ws_matrix: dict[str, Any] = {}

        # 4a. /api/ws with interactive ticket in subprotocol -> ACCEPTED + gateway.ready + capabilities
        t_interactive = interactive_ticket_reply["result"]["ticket"]
        ok, status, resp_hdrs, ws, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/ws",
            subprotocols=[ws_protocol, f"{ticket_prefix}{t_interactive}"],
        )
        assert ok and ws is not None, f"/api/ws interactive handshake failed: {detail}"
        try:
            kind, first_msg = ws.recv_json(timeout=10.0)
            event_type = (
                first_msg.get("params", {}).get("type")
                if isinstance(first_msg, dict) and first_msg.get("method") == "event"
                else None
            )
            assert kind == "text" and event_type == "gateway.ready", (
                f"Expected event(type=gateway.ready) notification, got {(kind, first_msg)}"
            )
            ready_payload = first_msg["params"].get("payload", {})
            ws.send_json(
                {
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "client.capabilities",
                    "params": {"server_requests": True},
                }
            )
            cap_msg: dict[str, Any] | None = None
            cap_deadline = time.monotonic() + 10.0
            while time.monotonic() < cap_deadline:
                cap_kind, msg = ws.recv_json(timeout=max(0.5, cap_deadline - time.monotonic()))
                if cap_kind == "text" and isinstance(msg, dict) and msg.get("id") == 1:
                    cap_msg = msg
                    break
            assert cap_msg is not None and "result" in cap_msg, (
                f"client.capabilities failed: {cap_msg}"
            )
            ws_matrix["gatewayWsWithInteractiveSubprotocol"] = {
                "accepted": True,
                "httpStatus": status,
                "negotiatedSubprotocol": resp_hdrs.get("sec-websocket-protocol"),
                "initialEventEnvelopeMethod": first_msg.get("method"),
                "initialEventType": event_type,
                "sessionAuthority": ready_payload.get("session_authority"),
                "changeEvents": ready_payload.get("change_events"),
                "capabilitiesAck": cap_msg.get("result"),
            }
        finally:
            ws.close()

        # 4b. /api/ws with native-http ticket in subprotocol -> REJECTED
        t_native_for_gw_sub = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="native-http",
            req_id=5,
        )["result"]["ticket"]
        ok, status, _hdrs, ws_bad, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/ws",
            subprotocols=[ws_protocol, f"{ticket_prefix}{t_native_for_gw_sub}"],
        )
        if ws_bad is not None:
            ws_bad.close()
        assert not ok, "Expected /api/ws to reject native-http ticket in subprotocol"
        ws_matrix["gatewayWsWithNativeHttpSubprotocol"] = {
            "accepted": False,
            "httpStatus": status,
            "detail": detail,
        }

        # 4c. /api/ws with native-http ticket in X-Hermes-Gateway-Ticket header -> REJECTED
        t_native_for_gw_hdr = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="native-http",
            req_id=6,
        )["result"]["ticket"]
        ok, status, _hdrs, ws_bad2, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/ws",
            subprotocols=[ws_protocol],
            extra_headers={"X-Hermes-Gateway-Ticket": t_native_for_gw_hdr},
        )
        if ws_bad2 is not None:
            ws_bad2.close()
        assert not ok, "Expected /api/ws to reject native-http ticket in X-Hermes-Gateway-Ticket header"
        ws_matrix["gatewayWsWithNativeHttpHeader"] = {
            "accepted": False,
            "httpStatus": status,
            "detail": detail,
        }

        # 4d. /api/plugins/kanban/board REST with native-http ticket -> ACCEPTED (200 OK)
        # Verifies lazy dashboard mount works on `hermes gateway run` alone without standalone
        # `hermes dashboard`.
        t_native_rest = native_http_ticket_reply["result"]["ticket"]
        rest_status, kanban_board_resp = loopback_http_json(
            host,
            port,
            "GET",
            "/api/plugins/kanban/board",
            headers={"X-Hermes-Gateway-Ticket": t_native_rest},
        )
        assert rest_status == 200 and isinstance(kanban_board_resp, dict), (
            f"GET /api/plugins/kanban/board failed: {rest_status} {kanban_board_resp}"
        )
        ws_matrix["kanbanRestWithNativeHttpHeader"] = {
            "accepted": True,
            "httpStatus": rest_status,
            "boardSlug": kanban_board_resp.get("board"),
            "responseKeys": sorted(kanban_board_resp.keys()),
        }

        # 4e. /api/plugins/kanban/events WS with native-http ticket + forged Origin -> REJECTED
        t_native_origin = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="native-http",
            req_id=7,
        )["result"]["ticket"]
        ok, status, _hdrs, ws_origin, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/plugins/kanban/events",
            extra_headers={
                "X-Hermes-Gateway-Ticket": t_native_origin,
                "Origin": "https://evil.example",
            },
        )
        if ws_origin is not None:
            ws_origin.close()
        assert not ok, "Expected /api/plugins/kanban/events to reject forged Origin header"
        ws_matrix["kanbanEventsWsWithNativeHttpHeaderAndOrigin"] = {
            "accepted": False,
            "httpStatus": status,
            "detail": detail,
        }

        # 4f. /api/plugins/kanban/events WS with interactive ticket in header -> REJECTED
        t_interactive_for_kb = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="interactive",
            req_id=8,
        )["result"]["ticket"]
        ok, status, _hdrs, ws_wrong_purpose, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/plugins/kanban/events",
            extra_headers={"X-Hermes-Gateway-Ticket": t_interactive_for_kb},
        )
        if ws_wrong_purpose is not None:
            ws_wrong_purpose.close()
        assert not ok, "Expected /api/plugins/kanban/events to reject interactive ticket"
        ws_matrix["kanbanEventsWsWithInteractiveHeader"] = {
            "accepted": False,
            "httpStatus": status,
            "detail": detail,
        }

        # 4g. /api/plugins/kanban/events WS without any credential -> REJECTED
        ok, status, _hdrs, ws_anon, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/plugins/kanban/events",
        )
        if ws_anon is not None:
            ws_anon.close()
        assert not ok, "Expected /api/plugins/kanban/events to reject unauthenticated upgrade"
        ws_matrix["kanbanEventsWsWithoutCredential"] = {
            "accepted": False,
            "httpStatus": status,
            "detail": detail,
        }

        # 4h. /api/plugins/kanban/events WS with native-http ticket (loopback, no Origin) -> ACCEPTED
        t_native_kb_ws = _mint_ticket(
            sock_path,
            profile_id=profile_id,
            instance_id=instance_id,
            purpose="native-http",
            req_id=9,
        )["result"]["ticket"]
        ok, status, _hdrs, kanban_ws, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/plugins/kanban/events",
            extra_headers={"X-Hermes-Gateway-Ticket": t_native_kb_ws},
        )
        assert ok and kanban_ws is not None, f"/api/plugins/kanban/events handshake failed: {detail}"

        # 5. Live Kanban REST mutation + WS event delivery + kanban_schedule auto-wake-up!
        # Create a parent task and block it (sticky), then create a child task depending on it.
        # That way when wake_due_scheduled fires automatically inside the live gateway dispatcher
        # tick, the child wakes cleanly from `scheduled` -> `todo` with an `unblocked` event
        # (`reason: "scheduled deadline elapsed"`) and ZERO LLM workers are spawned!
        def kb_rest(method: str, path: str, body: dict[str, Any] | None = None, req_id: int = 100) -> Any:
            tok = _mint_ticket(
                sock_path,
                profile_id=profile_id,
                instance_id=instance_id,
                purpose="native-http",
                req_id=req_id,
            )["result"]["ticket"]
            st, data = loopback_http_json(
                host,
                port,
                method,
                path,
                headers={"X-Hermes-Gateway-Ticket": tok},
                body=body,
            )
            if st not in (200, 201):
                raise RuntimeError(f"{method} {path} returned {st}: {data}")
            return data

        parent_task = kb_rest(
            "POST",
            "/api/plugins/kanban/tasks",
            {"title": "PoC Gate parent blocker", "triage": True},
            req_id=10,
        )["task"]
        parent_id = parent_task["id"]
        assert parent_task["status"] == "triage"

        # Create timed-schedule child task + event-park child task depending on parent_id
        timed_task = kb_rest(
            "POST",
            "/api/plugins/kanban/tasks",
            {"title": "PoC timed schedule task", "parents": [parent_id]},
            req_id=11,
        )["task"]
        timed_id = timed_task["id"]

        event_park_task = kb_rest(
            "POST",
            "/api/plugins/kanban/tasks",
            {"title": "PoC event-park task (no deadline)", "parents": [parent_id]},
            req_id=13,
        )["task"]
        event_park_id = event_park_task["id"]

        # Schedule timed_task with explicit --until 2 seconds from now
        wake_at = (
            datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=2)
        ).replace(microsecond=0).isoformat()
        sched_timed_proc = subprocess.run(
            [hermes_bin, "kanban", "schedule", timed_id, "--until", wake_at, "wait for review window"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=True,
        )
        assert sched_timed_proc.returncode == 0

        # Schedule event_park_task WITHOUT --until or SCHEDULED_UNTIL= marker
        subprocess.run(
            [hermes_bin, "kanban", "schedule", event_park_id, "waiting for external event only"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=True,
        )

        timed_before = kb_rest("GET", f"/api/plugins/kanban/tasks/{timed_id}", req_id=15)["task"]
        event_park_before = kb_rest("GET", f"/api/plugins/kanban/tasks/{event_park_id}", req_id=16)["task"]
        assert timed_before["status"] == "scheduled" and timed_before.get("scheduled_until") is not None
        assert event_park_before["status"] == "scheduled" and event_park_before.get("scheduled_until") is None

        # Observe live events pushed over /api/plugins/kanban/events WS until the live gateway
        # dispatcher tick wakes `timed_id` automatically! (Initial dispatcher delay is 5s,
        # then interval is 2s, so within <= 18s the wake event must arrive.)
        received_events: list[dict[str, Any]] = []
        wake_event: dict[str, Any] | None = None
        wait_deadline = time.monotonic() + 20.0
        while time.monotonic() < wait_deadline and wake_event is None:
            remaining = max(0.2, wait_deadline - time.monotonic())
            try:
                msg_kind, payload = kanban_ws.recv_json(timeout=min(remaining, 2.0))
            except socket.timeout:
                continue
            if msg_kind == "close":
                raise RuntimeError(f"/api/plugins/kanban/events closed unexpectedly: {payload}")
            if msg_kind == "text" and isinstance(payload, dict):
                for ev in payload.get("events", []):
                    received_events.append(ev)
                    ev_payload = ev.get("payload")
                    if isinstance(ev_payload, str):
                        try:
                            ev_payload = json.loads(ev_payload)
                        except json.JSONDecodeError:
                            pass
                    if (
                        ev.get("task_id") == timed_id
                        and ev.get("kind") == "unblocked"
                        and isinstance(ev_payload, dict)
                        and ev_payload.get("reason") == "scheduled deadline elapsed"
                    ):
                        wake_event = {
                            "task_id": ev.get("task_id"),
                            "kind": ev.get("kind"),
                            "payload": ev_payload,
                        }

        assert wake_event is not None, (
            f"Timed task {timed_id} was not auto-woken within 20s; received events: {received_events}"
        )

        timed_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{timed_id}", req_id=17)["task"]
        event_park_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{event_park_id}", req_id=18)["task"]
        assert timed_after["status"] == "todo", f"Expected timed task to land in todo, got {timed_after}"
        assert timed_after.get("scheduled_until") is None
        assert event_park_after["status"] == "scheduled", (
            f"Expected event-park task without deadline to stay scheduled, got {event_park_after}"
        )

        ws_matrix["kanbanEventsWsWithNativeHttpHeader"] = {
            "accepted": True,
            "httpStatus": status,
            "observedEventCount": len(received_events),
            "observedEventKinds": sorted({str(e.get("kind")) for e in received_events}),
        }

        # Verify managed immutability at CLI boundary & auto_decompose remained disabled
        managed_refusal_proc = subprocess.run(
            [hermes_bin, "config", "set", "kanban.auto_decompose", "true"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        assert managed_refusal_proc.returncode != 0, "Expected managed config key mutation to be refused"
        parent_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{parent_id}", req_id=19)["task"]
        assert parent_after["status"] == "triage", (
            f"Expected triage parent to remain undecomposed (auto_decompose=false), got {parent_after}"
        )

        # Check runtime status has zero external IM platforms connected
        state_file = tmp_home / "gateway_state.json"
        gateway_state = (
            json.loads(state_file.read_text(encoding="utf-8")) if state_file.is_file() else {}
        )
        connected_platforms = gateway_state.get("platforms", {})
        assert connected_platforms == {}, f"Expected zero connected platforms, got {connected_platforms}"

        replacements = [
            (str(tmp_home), "$HERMES_HOME"),
            (str(tmp_home.resolve()), "$HERMES_HOME"),
            (profile_id, "$HERMES_HOME"),
            (instance_id, "$INSTANCE_ID"),
            (f":{port}", ":$PORT"),
            (parent_id, "$TASK_ID_PARENT"),
            (timed_id, "$TASK_ID_TIMED"),
            (event_park_id, "$TASK_ID_EVENT_PARK"),
            (wake_at, "$SCHEDULED_UNTIL_ISO"),
        ]

        raw_record: dict[str, Any] = {
            "schemaVersion": 1,
            "hermesReleaseTag": "v1.0.0",
            "hermesVersionHeader": version_line.split("·")[0].strip(),
            "managedBaselineEnforcement": {
                "injectedExternalCredentialsBlocked": True,
                "gatewayConnectedPlatforms": connected_platforms,
                "managedKeyMutationRefused": managed_refusal_proc.returncode != 0,
                "triageTaskUntouchedByAutoDecompose": parent_after["status"] == "triage",
            },
            "gatewayEnsure": {
                "exitCode": ensure_proc.returncode,
                "response": ensure_payload,
            },
            "controlSocketVectors": {
                "identify": {
                    "request": {"protocol": 1, "id": 1, "verb": "identify"},
                    "reply": identify_reply,
                },
                "resolveProfile": {
                    "request": {"protocol": 1, "id": 2, "verb": "resolve-profile", "params": {"home": profile_id}},
                    "reply": resolve_reply,
                },
                "sessionTicketInteractive": {
                    "request": {
                        "protocol": 1,
                        "id": 3,
                        "verb": "session-ticket",
                        "params": {
                            "profile_id": profile_id,
                            "instance_id": instance_id,
                            "purpose": "interactive",
                        },
                    },
                    "reply": interactive_ticket_reply,
                },
                "sessionTicketNativeHttp": {
                    "request": {
                        "protocol": 1,
                        "id": 4,
                        "verb": "session-ticket",
                        "params": {
                            "profile_id": profile_id,
                            "instance_id": instance_id,
                            "purpose": "native-http",
                        },
                    },
                    "reply": native_http_ticket_reply,
                },
            },
            "wsAuthMatrix": ws_matrix,
            "kanbanScheduleAutoWake": {
                "builtInAutoWakeVerified": True,
                "wakeTriggerMechanism": (
                    "GatewayRunner._kanban_dispatcher_watcher -> _KanbanDispatcher.tick_once -> "
                    "kanban_db_dispatch._run_reclaim_phase -> kanban_db.recompute_ready -> "
                    "kanban_db_schedule.wake_due_scheduled(conn, now)"
                ),
                "timedTaskBeforeStatus": timed_before["status"],
                "timedTaskAfterStatus": timed_after["status"],
                "timedTaskWakeEvent": wake_event,
                "eventParkRemainsScheduled": event_park_after["status"] == "scheduled",
                "m3HubFallbackTimerRecommendation": (
                    "NOT required while kanban.dispatch_in_gateway=true (Hermes v1.0.0 natively "
                    "wakes timed parks with `until` or `SCHEDULED_UNTIL=<ISO8601>` every "
                    "`dispatch_interval_seconds`, default 60s). Only needed if a future deployment "
                    "disables `dispatch_in_gateway` or parks cards without a deadline."
                ),
            },
        }
        return sanitize_value(raw_record, replacements=replacements)
    finally:
        if kanban_ws is not None:
            kanban_ws.close()
        _stop_gateway(hermes_bin, env, tmp_home)
        shutil.rmtree(tmp_home, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Koto Hermes v1.0.0 Sidecar PoC preflight.")
    parser.add_argument(
        "--repo-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[2],
        help="Path to the Koto repository root.",
    )
    parser.add_argument(
        "--hermes-bin",
        default=shutil.which("hermes") or "hermes",
        help="Path to the `hermes` CLI executable.",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=45,
        help="Timeout in seconds for `hermes gateway ensure`.",
    )
    parser.add_argument(
        "--write-vectors",
        type=pathlib.Path,
        default=None,
        help="Optional output path to write sanitized preflight interaction vectors JSON.",
    )
    args = parser.parse_args(argv)

    record = run_preflight(
        repo_root=args.repo_root.resolve(),
        hermes_bin=args.hermes_bin,
        timeout=args.timeout,
    )
    rendered = json.dumps(record, indent=2, ensure_ascii=False) + "\n"
    if args.write_vectors is not None:
        args.write_vectors.parent.mkdir(parents=True, exist_ok=True)
        args.write_vectors.write_text(rendered, encoding="utf-8")
        print(f"Wrote sanitized preflight vectors to {args.write_vectors}")
    else:
        print(rendered, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
