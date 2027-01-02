import unittest
from unittest.mock import patch
import json
import os
import urllib.request
import urllib.error
import threading
import socketserver
import time

import web_server
from sgl_manager.kill_switch import KillSwitchStatus
from web_server import (
    SGLWebHandler,
    _REMOTE_AUTH_CACHE,
    is_valid_gas_webhook_url,
    verify_remote_print_auth,
)

ALLOWED_ORIGIN = "https://anhlocok123sa1.github.io"
_MOCK_SYSTEM_OK = KillSwitchStatus(
    allowed=True,
    kill_switch_enabled=False,
    reachable=True,
    code="OK",
    message="OK",
)


class TestWebServerPrintEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["SGL_MOCK_PRINT"] = "1"
        cls._ks_patch = patch.object(web_server, "check_kill_switch_allowed", return_value=_MOCK_SYSTEM_OK)
        cls._ks_patch.start()
        cls.port = 18081
        socketserver.TCPServer.allow_reuse_address = True
        cls.httpd = socketserver.TCPServer(("127.0.0.1", cls.port), SGLWebHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        time.sleep(0.3)

    @classmethod
    def tearDownClass(cls):
        os.environ.pop("SGL_MOCK_PRINT", None)
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls._ks_patch.stop()

    def test_options_cors_preflight(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            headers={"Origin": ALLOWED_ORIGIN},
            method="OPTIONS",
        )
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN)
            self.assertIn("POST", resp.headers.get("Access-Control-Allow-Methods", ""))

    def test_options_disallowed_origin_rejected(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            headers={"Origin": "https://evil.example"},
            method="OPTIONS",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req)
        self.assertEqual(ctx.exception.code, 403)
        self.assertIsNone(ctx.exception.headers.get("Access-Control-Allow-Origin"))

    @patch("web_server.print_box_label", return_value=(True, "Mock test print OK"))
    def test_post_print_label_success(self, mock_print):
        payload = json.dumps({"anydesk_id": "1233589246", "iot_id": "11250"}).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload,
            headers={"Content-Type": "application/json", "Origin": ALLOWED_ORIGIN},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), ALLOWED_ORIGIN)
            data = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(data.get("status"), "ok")
        self.assertTrue(mock_print.called)

    def test_proxied_sync_and_anydesk_rejected(self):
        for ep, body in (
            ("/api/sync_admin_token", {"auth_token": "x"}),
            ("/api/open_anydesk", {"anydesk_id": "123456789"}),
        ):
            req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}{ep}",
                data=json.dumps(body).encode("utf-8"),
                headers={"Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req)
            self.assertEqual(ctx.exception.code, 403)

    def test_proxied_print_requires_auth(self):
        payload = json.dumps({"anydesk_id": "1233589246", "iot_id": "11250"}).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload,
            headers={"Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req)
        self.assertIn(ctx.exception.code, (401, 403))

    @patch("web_server.verify_remote_print_auth", return_value=(True, "ok"))
    @patch("web_server.print_box_label", return_value=(True, "Remote print OK"))
    def test_proxied_print_with_valid_auth_succeeds(self, mock_print, mock_auth):
        payload = json.dumps({
            "anydesk_id": "1233589246",
            "iot_id": "11250",
            "auth_token": "sgl_sess_valid",
        }).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload,
            headers={"Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(data.get("status"), "ok")
        self.assertTrue(mock_auth.called)
        self.assertTrue(mock_print.called)

    def test_invalid_and_oversized_content_length(self):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.putrequest("POST", "/api/print_label")
        conn.putheader("Content-Type", "application/json")
        conn.putheader("Content-Length", "9999999")
        conn.endheaders()
        resp = conn.getresponse()
        self.assertEqual(resp.status, 413)
        conn.close()

        conn2 = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn2.putrequest("POST", "/api/print_label")
        conn2.putheader("Content-Type", "application/json")
        conn2.putheader("Content-Length", "not-a-number")
        conn2.endheaders()
        resp2 = conn2.getresponse()
        self.assertEqual(resp2.status, 400)
        conn2.close()

    def test_gas_webhook_url_validation(self):
        self.assertFalse(is_valid_gas_webhook_url("https://evil.example/script.google.com"))
        self.assertFalse(is_valid_gas_webhook_url("http://script.google.com/macros/s/abc/exec"))
        self.assertTrue(is_valid_gas_webhook_url("https://script.google.com/macros/s/abc/exec"))

    def test_verify_remote_print_auth_uses_verify_auth_action(self):
        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        _REMOTE_AUTH_CACHE.clear()
        try:
            seen_actions = []

            def _fake_urlopen(req, timeout=10):
                body = json.loads(req.data.decode("utf-8"))
                seen_actions.append(body.get("payload", {}).get("action"))
                tok = body.get("payload", {}).get("auth_token")
                if tok == "sgl_sess_tech":
                    return _FakeResp({
                        "status": "ok",
                        "user": {"role": "technician", "permissions": ["devices.print"]},
                    })
                if tok == "sgl_sess_viewer":
                    return _FakeResp({
                        "status": "ok",
                        "user": {"role": "viewer", "permissions": ["devices.view"]},
                    })
                return _FakeResp({"status": "error", "message": "UNAUTHORIZED"})

            with patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen):
                ok_tech, msg_tech = verify_remote_print_auth("sgl_sess_tech")
                self.assertTrue(ok_tech)
                self.assertEqual(msg_tech, "ok")

                ok_viewer, _ = verify_remote_print_auth("sgl_sess_viewer")
                self.assertFalse(ok_viewer)

                ok_bad, _ = verify_remote_print_auth("sgl_sess_bad")
                self.assertFalse(ok_bad)

            self.assertEqual(seen_actions, ["verify_auth", "verify_auth", "verify_auth"])
        finally:
            _REMOTE_AUTH_CACHE.clear()

    def test_open_anydesk_session_uses_shownormal_startupinfo(self):
        from sgl_manager import config as sgl_config

        class _FakeStdin:
            def __init__(self):
                self.buf = b""
                self.closed = False

            def write(self, data):
                self.buf += data

            def flush(self):
                pass

            def close(self):
                self.closed = True

        class _FakeProc:
            def __init__(self):
                self.stdin = _FakeStdin()

        captured = {}

        def _fake_popen(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["kwargs"] = kwargs
            return _FakeProc()

        with patch.object(sgl_config, "get_anydesk_exe", return_value=r"C:\Program Files (x86)\AnyDesk\AnyDesk.exe"), \
             patch.object(sgl_config.subprocess, "Popen", side_effect=_fake_popen):
            ok, msg = sgl_config.open_anydesk_session("123 456 789", password="pw", clipboard_fn=lambda _: None)

        self.assertTrue(ok, msg)
        self.assertEqual(captured["cmd"][1:], ["123456789", "--with-password"])
        if os.name == "nt":
            si = captured["kwargs"].get("startupinfo")
            self.assertIsNotNone(si)
            self.assertEqual(si.wShowWindow, 1)

    def test_run_supabase_print_queue_once_claims_and_completes_job(self):
        from web_server import run_supabase_print_queue_once

        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        rpc_requests = []

        def _fake_urlopen(req, timeout=12):
            body = json.loads(req.data.decode("utf-8"))
            payload = body.get("payload", {})
            rpc_requests.append(payload)
            act = payload.get("action")
            if act == "print_host_heartbeat":
                return _FakeResp({
                    "status": "ok",
                    "pending_count": 0,
                    "job": {
                        "job_id": "PRT_PY_1",
                        "anydesk_id": "1138372093",
                        "iot_id": "13872",
                        "label_type": "box_15x40",
                        "requested_by": "kythuat01",
                    },
                })
            if act == "complete_print_job":
                return _FakeResp({"status": "ok", "job_id": "PRT_PY_1"})
            return _FakeResp({"status": "error"})

        with patch("web_server.load_local_admin_tokens", return_value={"auth_token": "sgl_sess_admin"}), \
             patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen), \
             patch("web_server.print_box_label", return_value=(True, "Printed OK")) as mock_print:
            ok, state_str, delay = run_supabase_print_queue_once("usb_host_test", "PC-Xuong (USB PC)")

        self.assertTrue(ok)
        self.assertEqual(state_str, "printed")
        self.assertEqual(delay, 2.5)
        mock_print.assert_called_once_with("1138372093", "13872")
        self.assertEqual([r.get("action") for r in rpc_requests], ["print_host_heartbeat", "complete_print_job"])
        self.assertEqual(rpc_requests[0].get("transport"), "local")
        self.assertEqual(rpc_requests[1].get("job_id"), "PRT_PY_1")
        self.assertTrue(rpc_requests[1].get("success"))

    def test_render_anydesk_barcode_label_15x40_and_raster(self):
        from sgl_manager.printer_engine import (
            build_d11_raster_payload,
            render_anydesk_barcode_label_15x40,
        )

        img = render_anydesk_barcode_label_15x40("1233589246")
        self.assertEqual(img.size, (96, 320))
        self.assertEqual(img.mode, "L")
        self.assertTrue(any(px < 128 for px in img.getdata()))
        raw = build_d11_raster_payload(img)
        self.assertEqual(len(raw), 3869)

    @patch("web_server.print_anydesk_barcode_label", return_value=(True, "Barcode OK"))
    def test_post_print_label_anydesk_barcode(self, mock_print):
        payload = json.dumps({
            "anydesk_id": "1233589246",
            "iot_id": "",
            "label_type": "anydesk_barcode",
        }).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload,
            headers={"Content-Type": "application/json", "Origin": ALLOWED_ORIGIN},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(resp.status, 200)
            data = json.loads(resp.read().decode("utf-8"))
            self.assertEqual(data.get("status"), "ok")
        mock_print.assert_called_once_with("1233589246")

    def test_supabase_print_queue_worker_anydesk_barcode(self):
        from web_server import run_supabase_print_queue_once

        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        def _fake_urlopen(req, timeout=12):
            body = json.loads(req.data.decode("utf-8"))
            act = body.get("payload", {}).get("action")
            if act == "print_host_heartbeat":
                return _FakeResp({
                    "status": "ok",
                    "pending_count": 0,
                    "job": {
                        "job_id": "PRT_PY_BC_1",
                        "anydesk_id": "1233589246",
                        "iot_id": "",
                        "label_type": "anydesk_barcode",
                        "requested_by": "kythuat01",
                    },
                })
            return _FakeResp({"status": "ok"})

        with patch("web_server.load_local_admin_tokens", return_value={"auth_token": "sgl_sess_admin"}), \
             patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen), \
             patch("web_server.print_anydesk_barcode_label", return_value=(True, "Printed OK")) as mock_print:
            ok, state_str, _ = run_supabase_print_queue_once("usb_host_test", "PC-Xuong (USB PC)")

        self.assertTrue(ok)
        self.assertEqual(state_str, "printed")
        mock_print.assert_called_once_with("1233589246")

    def test_save_local_admin_tokens_preserves_service_token(self):
        import tempfile
        import web_server as ws

        with tempfile.TemporaryDirectory() as td:
            tok_path = os.path.join(td, ".sgl_local_token")
            with patch.object(ws, "BASE_DIR", td), patch.object(ws, "TOKEN_FILE", tok_path):
                # 1. Saving a service token clears legacy_token
                self.assertTrue(
                    ws.save_local_admin_tokens("sgl_svc_machine_123", legacy_token="old_leg")
                )
                saved = ws.load_local_admin_tokens()
                self.assertEqual(saved.get("auth_token"), "sgl_svc_machine_123")
                self.assertEqual(saved.get("legacy_token"), "")

                # 2. A browser session token must NOT overwrite an existing service token
                self.assertTrue(
                    ws.save_local_admin_tokens("sgl_sess_browser_7d", legacy_token="old_leg")
                )
                saved_after_sess = ws.load_local_admin_tokens()
                self.assertEqual(saved_after_sess.get("auth_token"), "sgl_svc_machine_123")
                self.assertEqual(saved_after_sess.get("legacy_token"), "")

                # 3. force_replace=True allows rotating to a new service token
                self.assertTrue(
                    ws.save_local_admin_tokens("sgl_svc_machine_456", force_replace=True)
                )
                saved_rotated = ws.load_local_admin_tokens()
                self.assertEqual(saved_rotated.get("auth_token"), "sgl_svc_machine_456")
                self.assertEqual(saved_rotated.get("legacy_token"), "")

    def test_verify_remote_print_auth_service_token_scopes(self):
        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        _REMOTE_AUTH_CACHE.clear()
        try:
            def _fake_urlopen(req, timeout=10):
                body = json.loads(req.data.decode("utf-8"))
                tok = body.get("payload", {}).get("auth_token")
                if tok == "sgl_svc_print_ok":
                    return _FakeResp({
                        "status": "ok",
                        "user": {"role": "service", "permissions": ["devices.print_host", "devices.print", "devices.view"]},
                    })
                if tok == "sgl_svc_cron_only":
                    return _FakeResp({
                        "status": "ok",
                        "user": {"role": "service", "permissions": ["settings.manage", "qa.view", "devices.view"]},
                    })
                return _FakeResp({"status": "error", "message": "UNAUTHORIZED"})

            with patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen):
                ok_print, _ = verify_remote_print_auth("sgl_svc_print_ok")
                self.assertTrue(ok_print)

                ok_cron, _ = verify_remote_print_auth("sgl_svc_cron_only")
                self.assertFalse(ok_cron)
        finally:
            _REMOTE_AUTH_CACHE.clear()

    def test_token_store_dpapi_encrypts_at_rest(self):
        import tempfile
        import web_server as ws
        from sgl_manager.token_store import DPAPI_FORMAT_TAG

        secret_tok = "sgl_svc_dpapi_test_secret_987654"
        with tempfile.TemporaryDirectory() as td:
            tok_path = os.path.join(td, ".sgl_local_token")
            with patch.object(ws, "BASE_DIR", td), patch.object(ws, "TOKEN_FILE", tok_path):
                self.assertTrue(ws.save_local_admin_tokens(secret_tok))
                with open(tok_path, "r", encoding="utf-8") as f:
                    raw_text = f.read()
                if os.name == "nt":
                    parsed = json.loads(raw_text)
                    self.assertEqual(parsed.get("format"), DPAPI_FORMAT_TAG)
                    self.assertTrue(parsed.get("protected_b64"))
                    self.assertNotIn(secret_tok, raw_text)
                loaded = ws.load_local_admin_tokens()
                self.assertEqual(loaded.get("auth_token"), secret_tok)
                self.assertEqual(loaded.get("legacy_token"), "")

    def test_token_store_migrates_legacy_plaintext_json(self):
        import tempfile
        from sgl_manager.token_store import DPAPI_FORMAT_TAG, load_token_dict

        legacy_tok = "sgl_sess_legacy_plain_123456"
        with tempfile.TemporaryDirectory() as td:
            tok_path = os.path.join(td, ".sgl_local_token")
            with open(tok_path, "w", encoding="utf-8") as f:
                json.dump({"auth_token": legacy_tok, "legacy_token": ""}, f)

            loaded = load_token_dict(tok_path, migrate_plaintext=True)
            self.assertEqual(loaded.get("auth_token"), legacy_tok)

            if os.name == "nt":
                with open(tok_path, "r", encoding="utf-8") as f:
                    migrated_raw = f.read()
                migrated_obj = json.loads(migrated_raw)
                self.assertEqual(migrated_obj.get("format"), DPAPI_FORMAT_TAG)
                self.assertNotIn(legacy_tok, migrated_raw)
                reloaded = load_token_dict(tok_path, migrate_plaintext=False)
                self.assertEqual(reloaded.get("auth_token"), legacy_tok)

    def test_token_store_corrupt_dpapi_returns_empty(self):
        import tempfile
        from sgl_manager.token_store import DPAPI_FORMAT_TAG, load_token_dict

        with tempfile.TemporaryDirectory() as td:
            tok_path = os.path.join(td, ".sgl_local_token")
            with open(tok_path, "w", encoding="utf-8") as f:
                json.dump({"format": DPAPI_FORMAT_TAG, "protected_b64": "!!!not-base64!!!"}, f)
            self.assertEqual(load_token_dict(tok_path), {})

    def test_safe_print_handles_cp1252_stdout(self):
        import io
        import sys
        import web_server as ws

        buf = io.BytesIO()
        strict_cp1252 = io.TextIOWrapper(buf, encoding="cp1252", errors="strict")
        with patch.object(sys, "stdout", strict_cp1252):
            ws._safe_print("  🖨️ [USB Queue] Đã in tem")
        strict_cp1252.flush()
        out = buf.getvalue().decode("cp1252")
        self.assertIn("[USB Queue]", out)

    def test_detect_active_local_bridge_matches_running_server(self):
        info = web_server.detect_active_local_bridge(port=self.port, timeout=1.0)
        self.assertIsInstance(info, dict)
        self.assertEqual(info.get("status"), "ok")
        self.assertIsNone(web_server.detect_active_local_bridge(port=9, timeout=0.2))

    def test_verify_remote_print_auth_with_print_ticket(self):
        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        _REMOTE_AUTH_CACHE.clear()
        try:
            seen_actions = []
            valid_ticket = "sgl_prtk_" + ("a" * 64)
            expired_ticket = "sgl_prtk_" + ("b" * 64)

            def _fake_urlopen(req, timeout=10):
                body = json.loads(req.data.decode("utf-8"))
                payload = body.get("payload", {})
                seen_actions.append(payload.get("action"))
                if payload.get("print_ticket") == valid_ticket:
                    return _FakeResp({"status": "ok", "allowed": True, "username": "kythuat01"})
                if payload.get("auth_token") == "sgl_sess_tech_cache":
                    return _FakeResp({"status": "ok", "user": {"role": "technician", "permissions": ["devices.print"]}})
                return _FakeResp({"status": "error", "code": "UNAUTHORIZED", "allowed": False, "message": "expired"})

            with patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen):
                ok_valid, msg_valid = verify_remote_print_auth("", "", valid_ticket)
                self.assertTrue(ok_valid)
                self.assertEqual(msg_valid, "ok")

                ok_expired, _ = verify_remote_print_auth("", "", expired_ticket)
                self.assertFalse(ok_expired)

                ok_malformed, _ = verify_remote_print_auth("", "", "sgl_prtk_bad")
                self.assertFalse(ok_malformed)

                ok_bad_prefix, _ = verify_remote_print_auth("", "", "bad_prefix")
                self.assertFalse(ok_bad_prefix)

                ok_auth, _ = verify_remote_print_auth("sgl_sess_tech_cache")
                self.assertTrue(ok_auth)

            self.assertEqual(seen_actions, ["verify_print_ticket", "verify_print_ticket", "verify_auth"])
            self.assertTrue(any(k.startswith("ticket:") for k in _REMOTE_AUTH_CACHE))
            self.assertTrue(any(k.startswith("auth:") for k in _REMOTE_AUTH_CACHE))

            # Bounded cache cap (<= 500)
            with patch("web_server.urllib.request.urlopen", side_effect=_fake_urlopen):
                for i in range(520):
                    verify_remote_print_auth(f"bulk_tok_{i}")
            self.assertLessEqual(len(_REMOTE_AUTH_CACHE), 500)
        finally:
            _REMOTE_AUTH_CACHE.clear()

    def test_origin_tightening_and_non_localhost_static_blocked(self):
        # Localhost origin tightening
        for bad_origin in ("http://localhost:9999", "http://127.0.0.1:3000", "http://localhost:18500"):
            req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/print_label",
                headers={"Origin": bad_origin},
                method="OPTIONS",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req)
            self.assertEqual(ctx.exception.code, 403, f"Expected 403 for {bad_origin}")

        ok_req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            headers={"Origin": "http://localhost:18480"},
            method="OPTIONS",
        )
        with urllib.request.urlopen(ok_req) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://localhost:18480")

        # Non-localhost GET / must return 404 JSON + security headers
        proxied_get = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/",
            headers={"CF-Connecting-IP": "1.2.3.4"},
            method="GET",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(proxied_get)
        self.assertEqual(ctx.exception.code, 404)
        self.assertEqual(ctx.exception.headers.get("X-Content-Type-Options"), "nosniff")
        self.assertEqual(ctx.exception.headers.get("X-Frame-Options"), "DENY")
        self.assertEqual(ctx.exception.headers.get("Cache-Control"), "no-store")
        err_body = json.loads(ctx.exception.read().decode("utf-8"))
        self.assertEqual(err_body.get("status"), "error")

        # Local static GET / returns 200 with security headers
        local_get = urllib.request.Request(f"http://127.0.0.1:{self.port}/", method="GET")
        with urllib.request.urlopen(local_get) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("X-Content-Type-Options"), "nosniff")
            self.assertEqual(resp.headers.get("X-Frame-Options"), "DENY")
            self.assertEqual(resp.headers.get("Cache-Control"), "no-store")

    def test_list_directory_returns_403(self):
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            with patch.object(web_server, "WEB_DIR", td):
                req = urllib.request.Request(f"http://127.0.0.1:{self.port}/", method="GET")
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req)
                self.assertEqual(ctx.exception.code, 403)
                body = json.loads(ctx.exception.read().decode("utf-8"))
                self.assertEqual(body.get("status"), "error")

    def test_sync_admin_token_overwrite_requires_print_host_auth(self):
        def _fake_rpc(payload, timeout=10):
            tok = payload.get("auth_token")
            if tok == "valid_host_tok":
                return {"status": "ok", "user": {"role": "technician", "permissions": ["devices.print_host"]}}
            if tok == "viewer_tok":
                return {"status": "ok", "user": {"role": "viewer", "permissions": ["devices.view"]}}
            return {"status": "error", "message": "UNAUTHORIZED"}

        with patch.object(web_server, "load_local_admin_tokens", return_value={"auth_token": "sgl_svc_existing"}), \
             patch.object(web_server, "post_supabase_rpc", side_effect=_fake_rpc), \
             patch.object(web_server, "save_local_admin_tokens", return_value=True) as mock_save:
            for body, expected_status in (
                ({"auth_token": "invalid_tok", "force_replace": True}, 401),
                ({"auth_token": "viewer_tok", "force_replace": True}, 403),
                ({"auth_token": "different_unauth_tok"}, 401),
            ):
                req = urllib.request.Request(
                    f"http://127.0.0.1:{self.port}/api/sync_admin_token",
                    data=json.dumps(body).encode("utf-8"),
                    headers={"Content-Type": "application/json", "Origin": "http://localhost:18480"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req)
                self.assertEqual(ctx.exception.code, expected_status)
            mock_save.assert_not_called()

            ok_req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/sync_admin_token",
                data=json.dumps({"auth_token": "valid_host_tok", "force_replace": True}).encode("utf-8"),
                headers={"Content-Type": "application/json", "Origin": "http://localhost:18480"},
                method="POST",
            )
            with urllib.request.urlopen(ok_req) as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(json.loads(resp.read().decode("utf-8")).get("status"), "ok")
            mock_save.assert_called_once()

    @patch("web_server.print_iot_barcode_label", return_value=(True, "IoT OK"))
    @patch("web_server.print_anydesk_barcode_label", return_value=(True, "Barcode OK"))
    def test_post_print_label_strict_iot_vs_anydesk_barcode(self, mock_ad, mock_iot):
        payload_ad = json.dumps({
            "anydesk_id": "1233589246",
            "iot_id": "10211",
            "label_type": "anydesk_barcode",
        }).encode("utf-8")
        req_ad = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload_ad,
            headers={"Content-Type": "application/json", "Origin": ALLOWED_ORIGIN},
            method="POST",
        )
        with urllib.request.urlopen(req_ad) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(json.loads(resp.read().decode("utf-8")).get("status"), "ok")
        mock_ad.assert_called_once_with("1233589246")
        mock_iot.assert_not_called()

        mock_ad.reset_mock()
        mock_iot.reset_mock()
        payload_iot = json.dumps({
            "anydesk_id": "",
            "iot_id": "10211",
            "label_type": "iot_barcode",
        }).encode("utf-8")
        req_iot = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/print_label",
            data=payload_iot,
            headers={"Content-Type": "application/json", "Origin": ALLOWED_ORIGIN},
            method="POST",
        )
        with urllib.request.urlopen(req_iot) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(json.loads(resp.read().decode("utf-8")).get("status"), "ok")
        mock_iot.assert_called_once_with("10211")
        mock_ad.assert_not_called()

    def test_supabase_print_queue_worker_strict_iot_vs_anydesk_barcode(self):
        from web_server import run_supabase_print_queue_once

        class _FakeResp:
            def __init__(self, body_dict):
                self._raw = json.dumps(body_dict).encode("utf-8")

            def read(self):
                return self._raw

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc, tb):
                return False

        def _make_urlopen(job_obj):
            def _fake_urlopen(req, timeout=12):
                body = json.loads(req.data.decode("utf-8"))
                act = body.get("payload", {}).get("action")
                if act == "print_host_heartbeat":
                    return _FakeResp({"status": "ok", "pending_count": 0, "job": job_obj})
                return _FakeResp({"status": "ok"})
            return _fake_urlopen

        ad_job = {
            "job_id": "PRT_PY_AD_IOT",
            "anydesk_id": "1233589246",
            "iot_id": "10211",
            "label_type": "anydesk_barcode",
            "requested_by": "kythuat01",
        }
        with patch("web_server.load_local_admin_tokens", return_value={"auth_token": "sgl_sess_admin"}), \
             patch("web_server.urllib.request.urlopen", side_effect=_make_urlopen(ad_job)), \
             patch("web_server.print_anydesk_barcode_label", return_value=(True, "Printed OK")) as mock_ad, \
             patch("web_server.print_iot_barcode_label", return_value=(True, "IoT OK")) as mock_iot:
            ok, state_str, _ = run_supabase_print_queue_once("usb_host_test", "PC-Xuong (USB PC)")
        self.assertTrue(ok)
        self.assertEqual(state_str, "printed")
        mock_ad.assert_called_once_with("1233589246")
        mock_iot.assert_not_called()

        iot_job = {
            "job_id": "PRT_PY_IOT_1",
            "anydesk_id": "10211",
            "iot_id": "10211",
            "label_type": "iot_barcode",
            "requested_by": "kythuat01",
        }
        with patch("web_server.load_local_admin_tokens", return_value={"auth_token": "sgl_sess_admin"}), \
             patch("web_server.urllib.request.urlopen", side_effect=_make_urlopen(iot_job)), \
             patch("web_server.print_anydesk_barcode_label", return_value=(True, "Printed OK")) as mock_ad, \
             patch("web_server.print_iot_barcode_label", return_value=(True, "IoT OK")) as mock_iot:
            ok, state_str, _ = run_supabase_print_queue_once("usb_host_test", "PC-Xuong (USB PC)")
        self.assertTrue(ok)
        self.assertEqual(state_str, "printed")
        mock_iot.assert_called_once_with("10211")
        mock_ad.assert_not_called()

if __name__ == "__main__":
    unittest.main()
