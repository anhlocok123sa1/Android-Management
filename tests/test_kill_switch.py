import json
import socketserver
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

from sgl_manager.kill_switch import KillSwitchGuard, KillSwitchStatus
from sgl_manager.lan_monitor import LanMonitorServer
from sgl_manager.webhook import WebhookClient
import scripts.cron_sync as cron_sync
import web_server


class TestKillSwitchGuardCore(unittest.TestCase):
    def test_allowed_when_cloud_reports_enabled(self):
        calls = []

        def fake_rpc(payload, timeout):
            calls.append(payload)
            return {
                "status": "ok",
                "system_enabled": True,
                "kill_switch": {
                    "enabled": False,
                    "message": "OK",
                    "updated_by": "admin",
                    "updated_at": "2026-12-23T06:00:00Z",
                },
            }

        guard = KillSwitchGuard(allowed_ttl_sec=10.0, rpc_post_fn=fake_rpc)
        st = guard.check()
        self.assertTrue(st.allowed)
        self.assertFalse(st.kill_switch_enabled)
        self.assertTrue(st.reachable)
        self.assertEqual(st.code, "OK")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["action"], "get_system_status")

        # Cached within TTL
        st2 = guard.check()
        self.assertTrue(st2.allowed)
        self.assertEqual(len(calls), 1)

    def test_blocked_when_kill_switch_enabled(self):
        def fake_rpc(payload, timeout):
            return {
                "status": "ok",
                "system_enabled": False,
                "kill_switch": {
                    "enabled": True,
                    "message": "Ngắt toàn hệ thống bảo trì",
                    "updated_by": "admin",
                    "updated_at": "2026-12-23T06:05:00Z",
                },
            }

        guard = KillSwitchGuard(rpc_post_fn=fake_rpc)
        st = guard.check(force=True)
        self.assertFalse(st.allowed)
        self.assertTrue(st.kill_switch_enabled)
        self.assertTrue(st.reachable)
        self.assertEqual(st.code, "SYSTEM_DISABLED")
        self.assertEqual(st.message, "Ngắt toàn hệ thống bảo trì")

    def test_fail_closed_when_cloud_unreachable_or_invalid_response(self):
        def failing_rpc(payload, timeout):
            raise urllib.error.URLError("Network unreachable")

        guard = KillSwitchGuard(rpc_post_fn=failing_rpc)
        st = guard.check(force=True)
        self.assertFalse(st.allowed)
        self.assertFalse(st.reachable)
        self.assertEqual(st.code, "CLOUD_UNREACHABLE")

        guard_bad = KillSwitchGuard(rpc_post_fn=lambda p, t: {"status": "error", "message": "boom"})
        st_bad = guard_bad.check(force=True)
        self.assertFalse(st_bad.allowed)
        self.assertEqual(st_bad.code, "CLOUD_UNREACHABLE")

    def test_set_kill_switch_calls_supabase_and_syncs_gas(self):
        sb_calls = []
        gas_calls = []

        def fake_sb(payload, timeout):
            sb_calls.append(payload)
            return {"status": "ok", "system_enabled": not payload["enabled"]}

        def fake_gas(payload, timeout):
            gas_calls.append(payload)
            return {"status": "ok"}

        guard = KillSwitchGuard(rpc_post_fn=fake_sb, gas_post_fn=fake_gas)
        res = guard.set_kill_switch(
            enabled=True,
            auth_token="sgl_svc_testtoken",
            message="Tắt khẩn cấp",
            sync_gas=True,
        )
        self.assertEqual(res["status"], "ok")
        self.assertEqual(len(sb_calls), 1)
        self.assertEqual(sb_calls[0]["action"], "set_system_kill_switch")
        self.assertEqual(sb_calls[0]["enabled"], True)
        self.assertEqual(sb_calls[0]["message"], "Tắt khẩn cấp")
        self.assertEqual(len(gas_calls), 1)
        self.assertEqual(gas_calls[0]["action"], "set_system_kill_switch")


class TestWebServerAndPcKillSwitchIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = 18089
        socketserver.TCPServer.allow_reuse_address = True
        cls.httpd = socketserver.TCPServer(("127.0.0.1", cls.port), web_server.SGLWebHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        time.sleep(0.2)

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def test_web_server_endpoints_return_503_when_system_disabled(self):
        disabled = KillSwitchStatus(
            allowed=False,
            kill_switch_enabled=True,
            reachable=True,
            code="SYSTEM_DISABLED",
            message="Hệ thống đã bị ngắt phích cắm",
        )
        with patch.object(web_server, "check_kill_switch_allowed", return_value=disabled):
            # POST /api/print_label -> 503
            req = urllib.request.Request(
                f"http://127.0.0.1:{self.port}/api/print_label",
                data=json.dumps({"anydesk_id": "123456789"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req, timeout=5)
            self.assertEqual(ctx.exception.code, 503)
            body = json.loads(ctx.exception.read().decode("utf-8"))
            self.assertEqual(body["code"], "SYSTEM_DISABLED")

            # GET /api/tunnel_info -> 503
            with self.assertRaises(urllib.error.HTTPError) as ctx2:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/tunnel_info", timeout=5)
            self.assertEqual(ctx2.exception.code, 503)

            # Background print queue worker pauses cleanly
            ok, state_str, delay = web_server.run_supabase_print_queue_once("usb_test", "PC Test")
            self.assertFalse(ok)
            self.assertEqual(state_str, "SYSTEM_DISABLED")
            self.assertGreaterEqual(delay, 10.0)

    def test_webhook_client_blocks_when_fail_closed_locked(self):
        unreachable = KillSwitchStatus(
            allowed=False,
            kill_switch_enabled=False,
            reachable=False,
            code="CLOUD_UNREACHABLE",
            message="Mất kết nối Cloud",
        )
        client = WebhookClient("https://script.google.com/macros/s/test/exec")
        with patch("sgl_manager.webhook.check_system_allowed", return_value=unreachable):
            res_post = client._post({"action": "register_device"})
            res_get = client._get({"action": "get_devices"})
        self.assertEqual(res_post["status"], "error")
        self.assertEqual(res_post["code"], "CLOUD_UNREACHABLE")
        self.assertEqual(res_get["status"], "error")
        self.assertEqual(res_get["code"], "CLOUD_UNREACHABLE")

    def test_lan_monitor_returns_503_when_locked(self):
        locked_flag = {"locked": True}
        srv = LanMonitorServer(
            lambda: {"devices": []},
            bind_host="127.0.0.1",
            port=0,
            is_locked_fn=lambda: locked_flag["locked"],
        )
        ok, _ = srv.start()
        self.assertTrue(ok)
        self.addCleanup(srv.stop)

        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(f"http://127.0.0.1:{srv.port}/api/devices", timeout=5)
        self.assertEqual(ctx.exception.code, 503)
        data = json.loads(ctx.exception.read().decode("utf-8"))
        self.assertEqual(data["code"], "SYSTEM_DISABLED")

        # Unlocking resumes 200 OK
        locked_flag["locked"] = False
        with urllib.request.urlopen(f"http://127.0.0.1:{srv.port}/api/devices", timeout=5) as resp:
            self.assertEqual(resp.status, 200)

    def test_cron_sync_exits_zero_cleanly_when_system_disabled(self):
        with (
            patch.object(cron_sync, "load_tokens", return_value=("sgl_svc_test", "")),
            patch.object(
                cron_sync,
                "post_supabase_rpc",
                return_value={
                    "status": "error",
                    "code": "SYSTEM_DISABLED",
                    "message": "Hệ thống đang tạm ngưng",
                },
            ),
            patch("sys.argv", ["cron_sync.py", "--mode", "qa-sync"]),
        ):
            rc = cron_sync.main()
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
