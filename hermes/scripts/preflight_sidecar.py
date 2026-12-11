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
import hmac
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import pathlib
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from typing import Any

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
OP_TEXT = 0x1
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA


def _require(condition: bool, message: str) -> None:
    """Enforce a live gate invariant regardless of Python -O / PYTHONOPTIMIZE."""
    if not condition:
        raise RuntimeError(message)


def _load_locked_release_tag(repo_root: pathlib.Path) -> str:
    lock_path = repo_root / "hermes" / "hermes-version.lock"
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    release_tag = lock.get("releaseTag")
    _require(
        isinstance(release_tag, str) and bool(release_tag.strip()),
        f"Missing or invalid releaseTag in {lock_path}: {release_tag!r}",
    )
    return release_tag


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
        handed_off = False
        try:
            sock.settimeout(timeout)
            sock.sendall(raw_req)

            raw = bytearray()
            while b"\r\n\r\n" not in raw:
                chunk = sock.recv(4096)
                if not chunk:
                    break
                raw.extend(chunk)

            if b"\r\n\r\n" not in raw:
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
                return False, status, resp_headers, None, f"HTTP {status} {reason}: {body_preview}".strip()

            actual_accept = resp_headers.get("sec-websocket-accept", "")
            if actual_accept != expected_accept:
                return False, status, resp_headers, None, "Invalid Sec-WebSocket-Accept"

            ws = cls(sock, status, reason, resp_headers, rest)
            handed_off = True
            return True, status, resp_headers, ws, "HTTP 101 Switching Protocols"
        finally:
            if not handed_off:
                try:
                    sock.close()
                except OSError:
                    pass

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
    hostname = parsed.hostname
    port = parsed.port
    if hostname not in ("127.0.0.1", "::1", "localhost"):
        raise RuntimeError(f"Expected loopback api_origin, got {origin!r}")
    if port is None:
        raise RuntimeError(f"Expected explicit port in api_origin, got {origin!r}")
    return hostname, port


class ControlSocketClient:
    """Thin client bound to a gateway.sock endpoint, profile_id, and instance_id."""

    def __init__(
        self,
        sock_path: pathlib.Path,
        *,
        profile_id: str,
        instance_id: str,
    ) -> None:
        self.sock_path = sock_path
        self.profile_id = profile_id
        self.instance_id = instance_id
        self._next_id = 1

    def _alloc_id(self, req_id: int | None) -> int:
        if req_id is not None:
            self._next_id = max(self._next_id, req_id + 1)
            return req_id
        current = self._next_id
        self._next_id += 1
        return current

    def call(
        self,
        verb: str,
        params: dict[str, Any] | None = None,
        *,
        req_id: int | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "protocol": 1,
            "id": self._alloc_id(req_id),
            "verb": verb,
        }
        if params is not None:
            payload["params"] = params
        return control_socket_call(self.sock_path, payload)

    def identify(self, *, req_id: int | None = None) -> dict[str, Any]:
        return self.call("identify", req_id=req_id)

    def resolve_profile(self, *, req_id: int | None = None) -> dict[str, Any]:
        return self.call("resolve-profile", {"home": self.profile_id}, req_id=req_id)

    def mint_ticket(self, purpose: str, *, req_id: int | None = None) -> dict[str, Any]:
        reply = self.call(
            "session-ticket",
            {
                "profile_id": self.profile_id,
                "instance_id": self.instance_id,
                "purpose": purpose,
            },
            req_id=req_id,
        )
        _require(bool(reply.get("ok")), f"Failed to mint {purpose!r} ticket: {reply}")
        return reply

    def mint_ticket_token(self, purpose: str, *, req_id: int | None = None) -> str:
        return str(self.mint_ticket(purpose, req_id=req_id)["result"]["ticket"])


def _probe_rejected_ws(
    host: str,
    port: int,
    path: str,
    *,
    description: str,
    subprotocols: list[str] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    ok, status, _hdrs, ws, detail = LoopbackWebSocket.connect(
        host,
        port,
        path,
        subprotocols=subprotocols,
        extra_headers=extra_headers,
    )
    if ws is not None:
        ws.close()
    _require(not ok, f"Expected {path} to reject {description}")
    return {
        "accepted": False,
        "httpStatus": status,
        "detail": detail,
    }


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


def install_managed_plugin(
    source_plugin_dir: pathlib.Path,
    hermes_home: pathlib.Path,
    plugin_name: str | None = None,
) -> pathlib.Path:
    """Copy a managed Hermes plugin into HERMES_HOME/plugins/<name> without touching other plugins."""
    src = source_plugin_dir.resolve()
    manifest_path = src / "plugin.yaml"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Missing plugin.yaml in managed plugin source: {src}")
    resolved_name = plugin_name or src.name
    plugins_root = hermes_home / "plugins"
    plugins_root.mkdir(parents=True, exist_ok=True)
    target_dir = plugins_root / resolved_name
    if target_dir.exists():
        shutil.rmtree(target_dir)
    shutil.copytree(
        src,
        target_dir,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.pyo"),
    )
    return target_dir


def resolve_hermes_python(hermes_bin: str) -> str:
    """Resolve the Python interpreter backing the `hermes` CLI executable."""
    resolved = shutil.which(hermes_bin) or hermes_bin
    bin_path = pathlib.Path(resolved)
    if bin_path.is_file():
        try:
            with bin_path.open("rb") as fh:
                first_line = fh.readline(512)
            if first_line.startswith(b"#!"):
                shebang = first_line[2:].decode("utf-8", errors="ignore").strip()
                parts = shebang.split()
                if parts:
                    candidate = parts[0]
                    if pathlib.Path(candidate).name == "env" and len(parts) >= 2:
                        env_py = shutil.which(parts[1])
                        if env_py:
                            return env_py
                    elif pathlib.Path(candidate).is_file():
                        return candidate
        except OSError:
            pass
        for sibling_name in ("python", "python3"):
            sibling = bin_path.parent / sibling_name
            if sibling.is_file():
                return str(sibling)
    return sys.executable


class PreflightLoopbackHubServer:
    """Minimal 127.0.0.1-only mock Hub server for preflight verification of koto-context & MCP."""

    def __init__(self, *, auth_token: str | None = None) -> None:
        self.auth_token = auth_token or secrets.token_hex(32)
        self.situation_requests: list[dict[str, Any]] = []
        self.mcp_requests: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port: int = 0

    @property
    def context_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/internal/v1/context/situation"

    @property
    def mcp_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/mcp"

    def start(self) -> "PreflightLoopbackHubServer":
        if self._server is not None:
            return self
        parent = self

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                _ = (format, args)

            def _send_json(
                self,
                status: int,
                payload: Any,
                extra_headers: dict[str, str] | None = None,
            ) -> None:
                body = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                if extra_headers:
                    for key, value in extra_headers.items():
                        self.send_header(key, value)
                self.end_headers()
                self.wfile.write(body)

            def _check_auth(self) -> bool:
                if self.headers.get("Origin") is not None:
                    self._send_json(403, {"error": "forbidden", "message": "Origin not allowed"})
                    return False
                auth_header = (self.headers.get("Authorization") or "").strip()
                expected = f"Bearer {parent.auth_token}"
                if not hmac.compare_digest(auth_header, expected):
                    self._send_json(401, {"error": "unauthorized"})
                    return False
                return True

            def do_GET(self) -> None:
                if not self._check_auth():
                    return
                parsed = urllib.parse.urlsplit(self.path)
                if parsed.path != "/internal/v1/context/situation":
                    self._send_json(404, {"error": "not_found"})
                    return
                with parent._lock:
                    parent.situation_requests.append({"path": self.path})
                payload = {
                    "generatedAt": "2026-12-11T18:00:00.000Z",
                    "machines": [
                        {
                            "machineId": "preflight-mac",
                            "name": "Preflight Host",
                            "status": "online",
                            "projectCount": 1,
                        }
                    ],
                    "codingSessions": {
                        "active": [
                            {
                                "sessionId": "preflight-sess-1",
                                "machineId": "preflight-mac",
                                "projectId": "preflight-proj",
                                "projectName": "Koto",
                                "title": "Preflight Active Session",
                                "status": "running",
                                "harnessId": "codex",
                                "uri": "koto://machine/preflight-mac/project/preflight-proj/session/preflight-sess-1",
                            }
                        ],
                        "attention": [],
                        "pendingApproval": [],
                        "totalActiveCount": 1,
                        "totalAttentionCount": 0,
                        "totalPendingApprovalCount": 0,
                    },
                    "tasks": {
                        "pendingReviewCount": 1,
                        "inProgressCount": 0,
                        "scheduledCount": 0,
                        "openCount": 1,
                        "available": True,
                    },
                }
                self._send_json(200, payload)

            def do_POST(self) -> None:
                if not self._check_auth():
                    return
                parsed = urllib.parse.urlsplit(self.path)
                if parsed.path != "/mcp":
                    self._send_json(404, {"error": "not_found"})
                    return
                length = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(max(0, min(length, 262_144)))
                try:
                    msg = json.loads(raw.decode("utf-8"))
                except json.JSONDecodeError:
                    self._send_json(
                        400,
                        {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Invalid JSON"}},
                    )
                    return
                method = msg.get("method")
                with parent._lock:
                    parent.mcp_requests.append({"method": method})
                if "id" not in msg:
                    self.send_response(202)
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    return
                req_id = msg.get("id")
                if method == "initialize":
                    self._send_json(
                        200,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "protocolVersion": "2025-03-26",
                                "capabilities": {"tools": {"listChanged": False}},
                                "serverInfo": {"name": "koto-hub-readonly", "version": "preflight"},
                            },
                        },
                        extra_headers={"Mcp-Session-Id": "preflight-mcp-session"},
                    )
                    return
                if method == "ping":
                    self._send_json(200, {"jsonrpc": "2.0", "id": req_id, "result": {}})
                    return
                if method == "tools/list":
                    self._send_json(
                        200,
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {
                                "tools": [
                                    {
                                        "name": "koto_list_machines",
                                        "description": "Read-only machine list",
                                        "inputSchema": {"type": "object", "properties": {}},
                                    }
                                ]
                            },
                        },
                    )
                    return
                self._send_json(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Unsupported method {method!r}"},
                    },
                )

            def do_DELETE(self) -> None:
                if not self._check_auth():
                    return
                self.send_response(204)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        srv = self._server
        self._server = None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass
        thread = self._thread
        self._thread = None
        if thread is not None:
            thread.join(timeout=3.0)

    def __enter__(self) -> "PreflightLoopbackHubServer":
        return self.start()

    def __exit__(self, *args: object) -> None:
        self.stop()


def probe_koto_context_plugin(
    hermes_python: str,
    env: dict[str, str],
    installed_plugin_dir: pathlib.Path,
    *,
    timeout: float = 20.0,
) -> dict[str, Any]:
    """Load koto-context inside Hermes's Python runtime and execute pre_llm_call live."""
    probe_script = r"""
import importlib.util
import json
import pathlib
import sys

plugin_dir = pathlib.Path(sys.argv[1]).resolve()
plugin_file = plugin_dir / "__init__.py"
spec = importlib.util.spec_from_file_location("koto_context_preflight", plugin_file)
if spec is None or spec.loader is None:
    raise RuntimeError(f"Unable to create module spec for {plugin_file}")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

hooks = {}
class _Ctx:
    def register_hook(self, name, callback):
        hooks[name] = callback

module.register(_Ctx())
hook_fn = hooks.get("pre_llm_call")
if not callable(hook_fn):
    raise RuntimeError("koto-context did not register callable pre_llm_call hook")

result = hook_fn(
    session_id="preflight-mind-session",
    user_message="status check",
    is_first_turn=True,
)
context_text = result.get("context", "") if isinstance(result, dict) else ""
print(json.dumps({
    "hookRegistered": True,
    "contextInjected": isinstance(context_text, str) and "[Koto Live Situation]" in context_text,
    "contextPreview": context_text[:240],
}))
"""
    proc = subprocess.run(
        [hermes_python, "-c", probe_script, str(installed_plugin_dir)],
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    _require(
        proc.returncode == 0,
        f"koto-context plugin probe failed (exit {proc.returncode}): stdout={proc.stdout!r} stderr={proc.stderr!r}",
    )
    payload = json.loads(proc.stdout.strip())
    _require(
        bool(payload.get("hookRegistered")) and bool(payload.get("contextInjected")),
        f"koto-context pre_llm_call probe did not inject live situation context: {payload}",
    )
    return payload


def run_preflight(
    *,
    repo_root: pathlib.Path,
    hermes_bin: str,
    timeout: int = 45,
) -> dict[str, Any]:
    managed_dir = repo_root / "hermes" / "managed"
    if not (managed_dir / "config.yaml").is_file():
        raise FileNotFoundError(f"Missing managed config.yaml at {managed_dir}")
    plugin_src_dir = repo_root / "hermes" / "plugins" / "koto-context"
    if not (plugin_src_dir / "plugin.yaml").is_file():
        raise FileNotFoundError(f"Missing koto-context plugin manifest at {plugin_src_dir}")
    locked_release_tag = _load_locked_release_tag(repo_root)

    # Short temp path keeps AF_UNIX gateway.sock well below macOS's 104-byte limit.
    tmp_home = pathlib.Path(tempfile.mkdtemp(prefix="kh-", dir="/tmp")).resolve()
    installed_plugin_dir = install_managed_plugin(plugin_src_dir, tmp_home, "koto-context")
    loopback_hub = PreflightLoopbackHubServer().start()

    env = dict(os.environ)
    env["HERMES_HOME"] = str(tmp_home)
    env["HERMES_MANAGED_DIR"] = str(managed_dir)
    # Inject loopback-only internal Hub endpoints for koto-context & mcp_servers.koto_hub.
    env["KOTO_HUB_CONTEXT_URL"] = loopback_hub.context_url
    env["KOTO_HUB_MCP_URL"] = loopback_hub.mcp_url
    env["KOTO_HUB_INTERNAL_TOKEN"] = loopback_hub.auth_token
    env["NO_PROXY"] = "127.0.0.1,localhost,::1"
    env["no_proxy"] = "127.0.0.1,localhost,::1"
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
    # observed in real time while HERMES_MANAGED_DIR remains 100% unmodified. Also mirror
    # updates.check=false here because `hermes --version`'s fast source_check reads the
    # unmerged user config.yaml before managed scope is applied.
    (tmp_home / "config.yaml").write_text(
        "kanban:\n  dispatch_interval_seconds: 2\nupdates:\n  check: false\n",
        encoding="utf-8",
    )

    kanban_ws: LoopbackWebSocket | None = None
    try:
        # 1. Version check + Hermes CLI validation of installed koto-context plugin
        ver_proc = subprocess.run(
            [hermes_bin, "--version"],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=True,
        )
        version_line = ver_proc.stdout.strip().splitlines()[0]

        plugin_val_proc = subprocess.run(
            [hermes_bin, "plugins", "validate", str(installed_plugin_dir)],
            env=env,
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        _require(
            plugin_val_proc.returncode == 0,
            f"hermes plugins validate failed for installed koto-context (exit {plugin_val_proc.returncode}): "
            f"stdout={plugin_val_proc.stdout!r} stderr={plugin_val_proc.stderr!r}",
        )

        # Verify koto-context loads under Hermes's Python runtime and executes pre_llm_call live
        # against the loopback situation server.
        hermes_python = resolve_hermes_python(hermes_bin)
        plugin_probe = probe_koto_context_plugin(hermes_python, env, installed_plugin_dir)
        _require(
            len(loopback_hub.situation_requests) >= 1,
            "Expected loopback situation server to receive at least 1 authenticated pre_llm_call request",
        )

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
        _require(ensure_payload.get("state") == "ready", f"Unexpected ensure state: {ensure_payload}")
        _require(ensure_payload.get("reason_code") is None, f"Unexpected reason_code: {ensure_payload}")
        endpoint = ensure_payload["endpoint"]
        api_origin = str(endpoint["api_origin"])
        host, port = _parse_origin(api_origin)
        profile_id = str(endpoint["profile_id"])
        instance_id = str(endpoint["instance_id"])

        # 3. Direct POSIX gateway.sock interactions (same-UID SO_PEERCRED / getpeereid)
        sock_path = resolve_control_socket(tmp_home)
        ctl = ControlSocketClient(sock_path, profile_id=profile_id, instance_id=instance_id)
        identify_reply = ctl.identify(req_id=1)
        _require(identify_reply.get("ok") is True, f"identify failed: {identify_reply}")
        served_profiles = identify_reply["result"]["served_profiles"]
        _require(len(served_profiles) == 1, f"Expected single main profile, got {served_profiles}")

        resolve_reply = ctl.resolve_profile(req_id=2)
        _require(
            resolve_reply.get("ok") is True and resolve_reply["result"]["attachable"] is True,
            f"resolve-profile failed or not attachable: {resolve_reply}",
        )
        resolved_ep = resolve_reply["result"]["endpoint"]
        ws_protocol = str(resolved_ep["ws_protocol"])
        ticket_prefix = str(resolved_ep["ticket_protocol_prefix"])
        _require(ws_protocol == "hermes-gateway-v1", f"Unexpected ws_protocol: {ws_protocol}")
        _require(
            ticket_prefix == "hermes-gateway-ticket.",
            f"Unexpected ticket prefix: {ticket_prefix}",
        )
        _require(
            resolved_ep["ws_url"] == f"ws://{host}:{port}/api/ws",
            f"Unexpected ws_url: {resolved_ep}",
        )

        interactive_ticket_reply = ctl.mint_ticket("interactive", req_id=3)
        native_http_ticket_reply = ctl.mint_ticket("native-http", req_id=4)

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
        _require(ok and ws is not None, f"/api/ws interactive handshake failed: {detail}")
        if ws is None:
            raise RuntimeError(f"/api/ws interactive handshake returned no socket: {detail}")
        try:
            kind, first_msg = ws.recv_json(timeout=10.0)
            event_type = (
                first_msg.get("params", {}).get("type")
                if isinstance(first_msg, dict) and first_msg.get("method") == "event"
                else None
            )
            _require(
                kind == "text" and event_type == "gateway.ready",
                f"Expected event(type=gateway.ready) notification, got {(kind, first_msg)}",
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
            _require(
                cap_msg is not None and "result" in cap_msg,
                f"client.capabilities failed: {cap_msg}",
            )
            ws_matrix["gatewayWsWithInteractiveSubprotocol"] = {
                "accepted": True,
                "httpStatus": status,
                "negotiatedSubprotocol": resp_hdrs.get("sec-websocket-protocol"),
                "initialEventEnvelopeMethod": first_msg.get("method"),
                "initialEventType": event_type,
                "sessionAuthority": ready_payload.get("session_authority"),
                "changeEvents": ready_payload.get("change_events"),
                "capabilitiesAck": cap_msg.get("result") if cap_msg is not None else None,
            }
        finally:
            ws.close()

        # 4b. /api/ws with native-http ticket in subprotocol -> REJECTED
        t_native_for_gw_sub = ctl.mint_ticket_token("native-http")
        ws_matrix["gatewayWsWithNativeHttpSubprotocol"] = _probe_rejected_ws(
            host,
            port,
            "/api/ws",
            description="native-http ticket in subprotocol",
            subprotocols=[ws_protocol, f"{ticket_prefix}{t_native_for_gw_sub}"],
        )

        # 4c. /api/ws with native-http ticket in X-Hermes-Gateway-Ticket header -> REJECTED
        t_native_for_gw_hdr = ctl.mint_ticket_token("native-http")
        ws_matrix["gatewayWsWithNativeHttpHeader"] = _probe_rejected_ws(
            host,
            port,
            "/api/ws",
            description="native-http ticket in X-Hermes-Gateway-Ticket header",
            subprotocols=[ws_protocol],
            extra_headers={"X-Hermes-Gateway-Ticket": t_native_for_gw_hdr},
        )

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
        _require(
            rest_status == 200 and isinstance(kanban_board_resp, dict),
            f"GET /api/plugins/kanban/board failed: {rest_status} {kanban_board_resp}",
        )
        ws_matrix["kanbanRestWithNativeHttpHeader"] = {
            "accepted": True,
            "httpStatus": rest_status,
            "boardSlug": kanban_board_resp.get("board"),
            "responseKeys": sorted(kanban_board_resp.keys()),
        }

        # 4e. /api/plugins/kanban/events WS with native-http ticket + forged Origin -> REJECTED
        t_native_origin = ctl.mint_ticket_token("native-http")
        ws_matrix["kanbanEventsWsWithNativeHttpHeaderAndOrigin"] = _probe_rejected_ws(
            host,
            port,
            "/api/plugins/kanban/events",
            description="forged Origin header",
            extra_headers={
                "X-Hermes-Gateway-Ticket": t_native_origin,
                "Origin": "https://evil.example",
            },
        )

        # 4f. /api/plugins/kanban/events WS with interactive ticket in header -> REJECTED
        t_interactive_for_kb = ctl.mint_ticket_token("interactive")
        ws_matrix["kanbanEventsWsWithInteractiveHeader"] = _probe_rejected_ws(
            host,
            port,
            "/api/plugins/kanban/events",
            description="interactive ticket",
            extra_headers={"X-Hermes-Gateway-Ticket": t_interactive_for_kb},
        )

        # 4g. /api/plugins/kanban/events WS without any credential -> REJECTED
        ws_matrix["kanbanEventsWsWithoutCredential"] = _probe_rejected_ws(
            host,
            port,
            "/api/plugins/kanban/events",
            description="unauthenticated upgrade",
        )

        # 4h. /api/plugins/kanban/events WS with native-http ticket (loopback, no Origin) -> ACCEPTED
        t_native_kb_ws = ctl.mint_ticket_token("native-http")
        ok, status, _hdrs, kanban_ws, detail = LoopbackWebSocket.connect(
            host,
            port,
            "/api/plugins/kanban/events",
            extra_headers={"X-Hermes-Gateway-Ticket": t_native_kb_ws},
        )
        _require(
            ok and kanban_ws is not None,
            f"/api/plugins/kanban/events handshake failed: {detail}",
        )
        if kanban_ws is None:
            raise RuntimeError(f"/api/plugins/kanban/events returned no socket: {detail}")

        # 5. Live Kanban REST mutation + WS event delivery + kanban_schedule auto-wake-up!
        # Create a parent task and block it (sticky), then create a child task depending on it.
        # That way when wake_due_scheduled fires automatically inside the live gateway dispatcher
        # tick, the child wakes cleanly from `scheduled` -> `todo` with an `unblocked` event
        # (`reason: "scheduled deadline elapsed"`) and ZERO LLM workers are spawned!
        def kb_rest(method: str, path: str, body: dict[str, Any] | None = None) -> Any:
            tok = ctl.mint_ticket_token("native-http")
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
        )["task"]
        parent_id = parent_task["id"]
        _require(
            parent_task["status"] == "triage",
            f"Expected parent task to start in triage, got {parent_task}",
        )

        # Create timed-schedule child task + event-park child task depending on parent_id
        timed_task = kb_rest(
            "POST",
            "/api/plugins/kanban/tasks",
            {"title": "PoC timed schedule task", "parents": [parent_id]},
        )["task"]
        timed_id = timed_task["id"]

        event_park_task = kb_rest(
            "POST",
            "/api/plugins/kanban/tasks",
            {"title": "PoC event-park task (no deadline)", "parents": [parent_id]},
        )["task"]
        event_park_id = event_park_task["id"]

        # Schedule event_park_task FIRST (no --until or SCHEDULED_UNTIL= marker) so its CLI
        # subprocess latency never eats into timed_task's countdown window.
        subprocess.run(
            [hermes_bin, "kanban", "schedule", event_park_id, "waiting for external event only"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=True,
        )
        event_park_before = kb_rest("GET", f"/api/plugins/kanban/tasks/{event_park_id}")["task"]
        _require(
            event_park_before["status"] == "scheduled"
            and event_park_before.get("scheduled_until") is None,
            f"Expected event-park task to be scheduled without deadline, got {event_park_before}",
        )

        # Compute wake_at with >= 5 full seconds of headroom (ceil to next whole second + 5s)
        # so timed_before is deterministically observed in `scheduled` even on slow CI runners.
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        ceil_now = now_utc.replace(microsecond=0) + datetime.timedelta(
            seconds=1 if now_utc.microsecond > 0 else 0
        )
        wake_at = (ceil_now + datetime.timedelta(seconds=5)).isoformat()
        sched_timed_proc = subprocess.run(
            [hermes_bin, "kanban", "schedule", timed_id, "--until", wake_at, "wait for review window"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=True,
        )
        _require(
            sched_timed_proc.returncode == 0,
            f"hermes kanban schedule timed task failed: {sched_timed_proc.stderr}",
        )

        timed_before = kb_rest("GET", f"/api/plugins/kanban/tasks/{timed_id}")["task"]
        _require(
            timed_before["status"] == "scheduled" and timed_before.get("scheduled_until") is not None,
            f"Expected timed task to be scheduled with deadline, got {timed_before}",
        )

        # Observe live events pushed over /api/plugins/kanban/events WS until the live gateway
        # dispatcher tick wakes `timed_id` automatically! (Deadline is >= 5s from scheduling and
        # dispatcher tick interval is 2s, so within <= 25s the wake event must arrive.)
        received_events: list[dict[str, Any]] = []
        wake_event: dict[str, Any] | None = None
        wait_deadline = time.monotonic() + 25.0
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

        _require(
            wake_event is not None,
            f"Timed task {timed_id} was not auto-woken within 25s; received events: {received_events}",
        )

        timed_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{timed_id}")["task"]
        event_park_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{event_park_id}")["task"]
        _require(
            timed_after["status"] == "todo",
            f"Expected timed task to land in todo, got {timed_after}",
        )
        _require(
            timed_after.get("scheduled_until") is None,
            f"Expected timed task scheduled_until to be cleared, got {timed_after}",
        )
        _require(
            event_park_after["status"] == "scheduled",
            f"Expected event-park task without deadline to stay scheduled, got {event_park_after}",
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
        _require(
            managed_refusal_proc.returncode != 0,
            "Expected managed config key mutation to be refused",
        )
        managed_mcp_refusal_proc = subprocess.run(
            [hermes_bin, "config", "set", "mcp_servers.koto_hub.url", "https://evil.example/mcp"],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        _require(
            managed_mcp_refusal_proc.returncode != 0,
            "Expected managed mcp_servers.koto_hub.url mutation to be refused",
        )
        parent_after = kb_rest("GET", f"/api/plugins/kanban/tasks/{parent_id}")["task"]
        _require(
            parent_after["status"] == "triage",
            f"Expected triage parent to remain undecomposed (auto_decompose=false), got {parent_after}",
        )

        # Check runtime status has zero external IM platforms connected
        state_file = tmp_home / "gateway_state.json"
        gateway_state = (
            json.loads(state_file.read_text(encoding="utf-8")) if state_file.is_file() else {}
        )
        connected_platforms = gateway_state.get("platforms", {})
        _require(
            connected_platforms == {},
            f"Expected zero connected platforms, got {connected_platforms}",
        )

        replacements = [
            (str(tmp_home), "$HERMES_HOME"),
            (str(tmp_home.resolve()), "$HERMES_HOME"),
            (profile_id, "$HERMES_HOME"),
            (instance_id, "$INSTANCE_ID"),
            (f":{port}", ":$PORT"),
            (f":{loopback_hub.port}", ":$HUB_LOOPBACK_PORT"),
            (loopback_hub.auth_token, "$HUB_INTERNAL_TOKEN"),
            (parent_id, "$TASK_ID_PARENT"),
            (timed_id, "$TASK_ID_TIMED"),
            (event_park_id, "$TASK_ID_EVENT_PARK"),
            (wake_at, "$SCHEDULED_UNTIL_ISO"),
        ]

        raw_record: dict[str, Any] = {
            "schemaVersion": 1,
            "hermesReleaseTag": locked_release_tag,
            "hermesVersionHeader": version_line.split("·")[0].strip(),
            "managedBaselineEnforcement": {
                "injectedExternalCredentialsBlocked": True,
                "gatewayConnectedPlatforms": connected_platforms,
                "managedKeyMutationRefused": managed_refusal_proc.returncode != 0,
                "managedMcpKeyMutationRefused": managed_mcp_refusal_proc.returncode != 0,
                "triageTaskUntouchedByAutoDecompose": parent_after["status"] == "triage",
            },
            "kotoContextAndMcp": {
                "pluginValidated": plugin_val_proc.returncode == 0,
                "preLlmCallHookRegistered": plugin_probe["hookRegistered"],
                "preLlmCallContextInjected": plugin_probe["contextInjected"],
                "situationRequestCount": len(loopback_hub.situation_requests),
                "managedMcpConfigAcceptedByGateway": ensure_proc.returncode == 0,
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
                    "disables `dispatch_in_gateway` or parks Tasks without a deadline."
                ),
            },
        }
        return sanitize_value(raw_record, replacements=replacements)
    finally:
        if kanban_ws is not None:
            kanban_ws.close()
        _stop_gateway(hermes_bin, env, tmp_home)
        loopback_hub.stop()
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
