"""Unit tests for Koto's Hermes v1.0.0 PoC Gate scripts, managed baseline, and contract diffing."""

from __future__ import annotations

import ast
import importlib.util
import json
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "hermes" / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import check_baseline  # noqa: E402
import check_contracts  # noqa: E402
import preflight_sidecar  # noqa: E402


def _copy_hermes_tree(dest_root: pathlib.Path) -> pathlib.Path:
    shutil.copytree(REPO_ROOT / "hermes", dest_root / "hermes")
    return dest_root


class TestBaselineValidation(unittest.TestCase):
    def test_repo_baseline_passes_and_pins_v1_0_0(self) -> None:
        errors = check_baseline.validate_hermes_baseline(REPO_ROOT)
        self.assertEqual(errors, [])
        lock = json.loads((REPO_ROOT / "hermes" / "hermes-version.lock").read_text(encoding="utf-8"))
        self.assertEqual(lock["releaseTag"], "v1.0.0")

    def test_fallback_yaml_parser_matches_managed_config(self) -> None:
        config_path = REPO_ROOT / "hermes" / "managed" / "config.yaml"
        parsed_with_lib = check_baseline.load_yaml_mapping(config_path)
        parsed_fallback = check_baseline._fallback_parse_yaml(
            config_path.read_text(encoding="utf-8")
        )
        self.assertEqual(parsed_fallback, parsed_with_lib)

    def test_fallback_yaml_parser_strips_inline_comments_outside_quotes(self) -> None:
        doc = """
        gateway: # parent comment
          allow_all_users: false # trailing bool comment
          label: "keep # inside double quotes" # outside comment
          single: 'keep # inside single quotes' # outside comment
          unquoted_hash: foo#bar # trailing comment
          items: # sequence comment
            - alpha # item comment
            - "beta # hash" # quoted item comment
        """
        parsed = check_baseline._fallback_parse_yaml(doc.lstrip("\n").replace("\n        ", "\n").lstrip(" "))
        self.assertEqual(
            parsed,
            {
                "gateway": {
                    "allow_all_users": False,
                    "label": "keep # inside double quotes",
                    "single": "keep # inside single quotes",
                    "unquoted_hash": "foo#bar",
                    "items": ["alpha", "beta # hash"],
                }
            },
        )

    def test_fallback_yaml_parser_rejects_malformed_trailing_lines(self) -> None:
        malformed_indented_root = "  gateway:\n    enabled: false\n"
        with self.assertRaises(ValueError):
            check_baseline._fallback_parse_yaml(malformed_indented_root)

        malformed_extra_indent = "gateway:\n  enabled: false\n    stray: true\n"
        with self.assertRaises(ValueError):
            check_baseline._fallback_parse_yaml(malformed_extra_indent)

        malformed_sequence_tail = "plugins:\n  disabled:\n    - slack-platform\n      stray-item\n"
        with self.assertRaises(ValueError):
            check_baseline._fallback_parse_yaml(malformed_sequence_tail)

    def test_detects_non_semver_release_tag_and_non_hex_commit_sha(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            lock_path = root / "hermes" / "hermes-version.lock"
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            lock["releaseTag"] = "main"
            lock["commitSha"] = "z" * 40
            lock_path.write_text(json.dumps(lock), encoding="utf-8")

            vectors_path = root / "hermes" / "contracts" / "preflight-vectors.json"
            vectors = json.loads(vectors_path.read_text(encoding="utf-8"))
            vectors["hermesReleaseTag"] = "main"
            vectors_path.write_text(json.dumps(vectors), encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("releaseTag" in e for e in errors), errors)
            self.assertTrue(any("commitSha" in e for e in errors), errors)
            self.assertTrue(any("hermesReleaseTag" in e for e in errors), errors)

    def test_detects_drifted_release_tag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            lock_path = root / "hermes" / "hermes-version.lock"
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            lock["releaseTag"] = "v1.0.1"
            lock_path.write_text(json.dumps(lock), encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("releaseTag" in e for e in errors), errors)

    def test_detects_enabled_auto_decompose_and_review_dispatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            cfg_path = root / "hermes" / "managed" / "config.yaml"
            text = cfg_path.read_text(encoding="utf-8")
            text = text.replace("auto_decompose: false", "auto_decompose: true")
            text = text.replace("review_dispatch: false", "review_dispatch: true")
            cfg_path.write_text(text, encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("auto_decompose" in e for e in errors), errors)
            self.assertTrue(any("review_dispatch" in e for e in errors), errors)

    def test_detects_non_loopback_listener_and_external_im_channel(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            cfg_path = root / "hermes" / "managed" / "config.yaml"
            text = cfg_path.read_text(encoding="utf-8")
            text = text.replace('host: "127.0.0.1"', 'host: "0.0.0.0"', 1)
            text = text.replace("  telegram:\n    enabled: false", "  telegram:\n    enabled: true")
            cfg_path.write_text(text, encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("webapp.host" in e for e in errors), errors)
            self.assertTrue(any("platforms.telegram.enabled" in e for e in errors), errors)

    def test_detects_retired_multiplex_profiles_false(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            cfg_path = root / "hermes" / "managed" / "config.yaml"
            text = cfg_path.read_text(encoding="utf-8").replace(
                "  auto_multiplex_migration: false",
                "  auto_multiplex_migration: false\n  multiplex_profiles: false",
            )
            cfg_path.write_text(text, encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("multiplex_profiles" in e for e in errors), errors)

    def test_detects_pinned_contract_checksum_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            vectors = root / "hermes" / "contracts" / "control-socket.vectors.json"
            vectors.write_text(vectors.read_text(encoding="utf-8") + "\n", encoding="utf-8")

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("sha256 mismatch" in e for e in errors), errors)

    def test_rejects_portable_plugin_json_alongside_plugin_yaml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp))
            (root / "hermes" / "plugins" / "koto-context" / "plugin.json").write_text(
                '{"name": "koto-context"}', encoding="utf-8"
            )

            errors = check_baseline.validate_hermes_baseline(root)
            self.assertTrue(any("plugin.json" in e for e in errors), errors)


class TestContractDiffGate(unittest.TestCase):
    def _build_fake_upstream(self, base: pathlib.Path) -> pathlib.Path:
        lock = json.loads((REPO_ROOT / "hermes" / "hermes-version.lock").read_text(encoding="utf-8"))
        for name, meta in lock["contractSources"].items():
            target = base / meta["upstreamPath"]
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(REPO_ROOT / "hermes" / "contracts" / name, target)
        return base

    def test_matching_upstream_contracts_pass(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            upstream = self._build_fake_upstream(pathlib.Path(tmp) / "upstream")
            report = check_contracts.compare_contracts(REPO_ROOT, upstream_dir=upstream)
            self.assertTrue(report.ok, report.errors)
            self.assertEqual(len(report.comparisons), 2)
            self.assertTrue(all(c.matched for c in report.comparisons))

    def test_openrpc_method_drift_fails_with_actionable_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            upstream = self._build_fake_upstream(pathlib.Path(tmp) / "upstream")
            openrpc_path = upstream / "apps" / "shared" / "src" / "gateway-contract.openrpc.json"
            doc = json.loads(openrpc_path.read_text(encoding="utf-8"))
            doc["methods"].append({"name": "session.synthetic_new_method", "params": []})
            openrpc_path.write_text(json.dumps(doc), encoding="utf-8")

            report = check_contracts.compare_contracts(REPO_ROOT, upstream_dir=upstream)
            self.assertFalse(report.ok)
            self.assertTrue(
                any("session.synthetic_new_method" in err for err in report.errors),
                report.errors,
            )

    def test_control_socket_vector_drift_fails_with_actionable_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            upstream = self._build_fake_upstream(pathlib.Path(tmp) / "upstream")
            vec_path = upstream / "apps" / "shared" / "src" / "node" / "control-socket.vectors.json"
            doc = json.loads(vec_path.read_text(encoding="utf-8"))
            removed_name = doc["vectors"].pop(0)["name"]
            vec_path.write_text(json.dumps(doc), encoding="utf-8")

            report = check_contracts.compare_contracts(REPO_ROOT, upstream_dir=upstream)
            self.assertFalse(report.ok)
            self.assertTrue(any(removed_name in err for err in report.errors), report.errors)

    def test_rejects_path_traversal_in_contract_name_and_upstream_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = _copy_hermes_tree(pathlib.Path(tmp) / "repo")
            upstream = self._build_fake_upstream(pathlib.Path(tmp) / "upstream")
            lock_path = root / "hermes" / "hermes-version.lock"
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            lock["contractSources"] = {
                "../hermes-version.lock": {
                    "upstreamPath": "apps/shared/src/gateway-contract.openrpc.json",
                    "sha256": "0" * 64,
                },
                "gateway-contract.openrpc.json": {
                    "upstreamPath": "../../etc/passwd",
                    "sha256": lock["contractSources"]["gateway-contract.openrpc.json"]["sha256"],
                },
                "control-socket.vectors.json": {
                    "upstreamPath": "/etc/passwd",
                    "sha256": lock["contractSources"]["control-socket.vectors.json"]["sha256"],
                },
            }
            lock_path.write_text(json.dumps(lock), encoding="utf-8")

            report = check_contracts.compare_contracts(root, upstream_dir=upstream)
            self.assertFalse(report.ok)
            self.assertEqual(len(report.comparisons), 0)
            self.assertTrue(any("path traversal" in e for e in report.errors), report.errors)
            self.assertTrue(any("absolute paths" in e for e in report.errors), report.errors)

    def test_fetch_upstream_uses_immutable_commit_sha_in_github_url(self) -> None:
        lock = json.loads((REPO_ROOT / "hermes" / "hermes-version.lock").read_text(encoding="utf-8"))
        expected_sha = lock["commitSha"]
        expected_tag = lock["releaseTag"]
        requested_urls: list[str] = []

        class FakeResponse:
            def __init__(self, body: bytes) -> None:
                self._body = body

            def read(self) -> bytes:
                return self._body

            def __enter__(self) -> "FakeResponse":
                return self

            def __exit__(self, *args: object) -> None:
                return None

        def fake_urlopen(req: object, timeout: float = 30.0) -> FakeResponse:
            _ = timeout
            url = getattr(req, "full_url", str(req))
            requested_urls.append(url)
            for name, meta in lock["contractSources"].items():
                if url.endswith("/" + meta["upstreamPath"]):
                    return FakeResponse((REPO_ROOT / "hermes" / "contracts" / name).read_bytes())
            raise AssertionError(f"Unexpected URL: {url}")

        with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
            report = check_contracts.compare_contracts(REPO_ROOT, fetch_upstream=True)

        self.assertTrue(report.ok, report.errors)
        self.assertEqual(len(requested_urls), 2)
        self.assertIn(expected_sha, report.source)
        for url in requested_urls:
            self.assertIn(f"/{expected_sha}/", url)
            self.assertNotIn(f"/{expected_tag}/", url)


class TestPreflightHelpersAndPlugin(unittest.TestCase):
    def test_sanitize_value_scrubs_ephemeral_fields(self) -> None:
        raw = {
            "ticket": "super-secret-256-bit-ticket",
            "pid": 12345,
            "start_time": 987654321,
            "code_sha": "abcdef1234",
            "api_origin": "http://127.0.0.1:54321",
            "profile_id": "/tmp/kh-abc",
            "nested": {"deadline": 1700000000, "task_id": "t_999"},
        }
        cleaned = preflight_sidecar.sanitize_value(
            raw,
            replacements=[
                ("/tmp/kh-abc", "$HERMES_HOME"),
                (":54321", ":$PORT"),
                ("t_999", "$TASK_ID"),
            ],
        )
        self.assertEqual(cleaned["ticket"], "$TICKET")
        self.assertEqual(cleaned["pid"], "$PID")
        self.assertEqual(cleaned["start_time"], "$START_TIME")
        self.assertEqual(cleaned["code_sha"], "$CODE_SHA")
        self.assertEqual(cleaned["api_origin"], "http://127.0.0.1:$PORT")
        self.assertEqual(cleaned["profile_id"], "$HERMES_HOME")
        self.assertEqual(cleaned["nested"], {"deadline": "$EPOCH", "task_id": "$TASK_ID"})

    def test_control_socket_roundtrip_and_pointer_resolution(self) -> None:
        with tempfile.TemporaryDirectory(prefix="kh-t-", dir="/tmp") as tmp:
            home = pathlib.Path(tmp)
            real_sock = home / "actual.sock"
            (home / "gateway.sock.path").write_text(str(real_sock) + "\n", encoding="utf-8")

            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(str(real_sock))
            server.listen(1)

            def serve_once() -> None:
                conn, _ = server.accept()
                with conn:
                    data = conn.recv(4096)
                    req = json.loads(data.decode("utf-8").strip())
                    reply = {"ok": True, "protocol": 1, "id": req["id"], "result": {"verb": req["verb"]}}
                    conn.sendall((json.dumps(reply) + "\n").encode("utf-8"))

            t = threading.Thread(target=serve_once, daemon=True)
            t.start()
            try:
                resolved = preflight_sidecar.resolve_control_socket(home)
                self.assertEqual(resolved, real_sock)
                reply = preflight_sidecar.control_socket_call(
                    resolved, {"protocol": 1, "id": 7, "verb": "identify"}
                )
                self.assertEqual(reply, {"ok": True, "protocol": 1, "id": 7, "result": {"verb": "identify"}})
            finally:
                t.join(timeout=2)
                server.close()

    def test_koto_context_plugin_registers_pre_llm_call_hook(self) -> None:
        plugin_path = REPO_ROOT / "hermes" / "plugins" / "koto-context" / "__init__.py"
        spec = importlib.util.spec_from_file_location("koto_context_test", plugin_path)
        self.assertIsNotNone(spec)
        if spec is None or spec.loader is None:
            self.fail("Failed to load koto-context module spec")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)

        registered: list[tuple[str, object]] = []

        class StubCtx:
            def register_hook(self, name: str, callback: object) -> None:
                registered.append((name, callback))

        module.register(StubCtx())
        self.assertEqual([name for name, _ in registered], ["pre_llm_call"])
        hook_fn = registered[0][1]
        self.assertTrue(callable(hook_fn))
        self.assertIsNone(hook_fn(session_id="s1", user_message="hello", is_first_turn=True))

    def test_preflight_gate_has_no_assert_reliance_and_fails_under_python_O(self) -> None:
        for script_name in ("preflight_sidecar.py", "check_baseline.py", "check_contracts.py"):
            source = (SCRIPTS_DIR / script_name).read_text(encoding="utf-8")
            tree = ast.parse(source, filename=script_name)
            asserts = [node.lineno for node in ast.walk(tree) if isinstance(node, ast.Assert)]
            self.assertEqual(asserts, [], f"{script_name} must not rely on bare assert statements: {asserts}")

        probe = (
            f"import sys; sys.path.insert(0, {str(SCRIPTS_DIR)!r}); "
            "import preflight_sidecar; "
            "preflight_sidecar._require(False, 'gate-invariant-failed')"
        )
        proc = subprocess.run(
            [sys.executable, "-O", "-c", probe],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("RuntimeError: gate-invariant-failed", proc.stderr)

    def test_loopback_websocket_connect_closes_socket_on_handshake_error(self) -> None:
        fake_sock = mock.MagicMock()
        fake_sock.recv.side_effect = socket.timeout("handshake timed out")
        with mock.patch("socket.create_connection", return_value=fake_sock):
            with self.assertRaises(socket.timeout):
                preflight_sidecar.LoopbackWebSocket.connect("127.0.0.1", 9999, "/api/ws")
        fake_sock.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
