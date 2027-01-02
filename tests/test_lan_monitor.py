import json
import os
import re
import socket
import tempfile
import time
import tkinter as tk
import unittest
import urllib.error
import urllib.request
from unittest.mock import MagicMock, patch

import LAM_MASS_INSTALLER_1_v2 as lam
from sgl_manager.kill_switch import KillSwitchStatus, get_global_guard
from sgl_manager.lan_monitor import (
    LanMonitorServer,
    build_monitor_snapshot,
    normalize_mac_display,
    render_monitor_html,
)


def _http_request(url: str, method: str = "GET", headers: dict | None = None):
    req = urllib.request.Request(url, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, dict(resp.headers.items()), resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        return err.code, dict(err.headers.items()), body


class TestLanMonitorSnapshot(unittest.TestCase):
    def test_normalize_mac_display(self):
        self.assertEqual(normalize_mac_display("90:0e:b3:d6:bf:2c"), "900EB3D6BF2C")
        self.assertEqual(normalize_mac_display("90-0e-b3-d6-bf-2c"), "900EB3D6BF2C")
        self.assertEqual(normalize_mac_display("  900eb3d6bf2c "), "900EB3D6BF2C")
        self.assertEqual(normalize_mac_display("KHÔNG_RÕ_MAC"), "KHÔNG_RÕ_MAC")

    def test_snapshot_sorting_stats_and_no_secrets(self):
        devices = {
            "192.168.1.20": {
                "stt": "01",
                "mac": "aa:bb:cc:dd:ee:01",
                "anydesk": "111111111",
                "state": "skipped",
                "status": "Đã có AnyDesk",
                "updated_at": 100.0,
            },
            "192.168.1.21": {
                "stt": "02",
                "mac": "aa:bb:cc:dd:ee:02",
                "anydesk": "222222222",
                "state": "ready",
                "status": "Chờ chọn",
                "updated_at": 110.0,
            },
            "192.168.1.22": {
                "stt": "03",
                "mac": "aa:bb:cc:dd:ee:03",
                "anydesk": "333333333",
                "state": "running",
                "status": "Đang cài APK...",
                "updated_at": 120.0,
            },
            "192.168.1.23": {
                "stt": "04",
                "mac": "aa:bb:cc:dd:ee:04",
                "anydesk": "444444444",
                "state": "done",
                "status": "Xong",
                "done_at": 130.0,
                "updated_at": 130.0,
            },
            "192.168.1.24": {
                "stt": "05",
                "mac": "90:0e:b3:00:00:01",
                "anydesk": "555555555",
                "state": "done",
                "status": "Xong",
                "done_at": 140.0,
                "printed_at": 145.0,
                "print_seq": 1,
                "print_count": 1,
                "print_status": "ok",
                "updated_at": 145.0,
            },
            "192.168.1.25": {
                "stt": "06",
                "mac": "90:0e:b3:00:00:02",
                "anydesk": "666666666",
                "state": "done",
                "status": "Xong",
                "done_at": 150.0,
                "printed_at": 155.0,
                "print_seq": 2,
                "print_count": 1,
                "print_status": "ok",
                "updated_at": 155.0,
            },
        }
        history = [
            {
                "seq": 1,
                "timestamp": 145.0,
                "ip": "192.168.1.24",
                "mac": "90:0e:b3:00:00:01",
                "anydesk": "555555555",
                "mode": "auto",
                "ok": True,
                "message": "OK 1",
            },
            {
                "seq": 2,
                "timestamp": 155.0,
                "ip": "192.168.1.25",
                "mac": "90:0e:b3:00:00:02",
                "anydesk": "666666666",
                "mode": "auto",
                "ok": True,
                "message": "OK 2",
            },
        ]

        snap = build_monitor_snapshot(
            devices,
            print_history=history,
            active_installing_ips={"192.168.1.22"},
            scan_mode="AUTO_INSTALL",
            subnet="192.168.1",
            printer_name="AiYin_D11",
            host_urls=["http://192.168.1.100:8088"],
        )

        self.assertEqual(
            [d["ip"] for d in snap["devices"]],
            [
                "192.168.1.25",
                "192.168.1.24",
                "192.168.1.23",
                "192.168.1.22",
                "192.168.1.21",
                "192.168.1.20",
            ],
        )
        self.assertEqual(snap["devices"][0]["mac"], "900EB3000002")
        self.assertEqual(snap["devices"][0]["mac_tail"], "000002")
        self.assertEqual([ev["seq"] for ev in snap["print_history"]], [2, 1])
        self.assertEqual(
            snap["stats"],
            {
                "total": 6,
                "done": 3,
                "installing": 1,
                "ready": 1,
                "skipped": 1,
                "error": 0,
                "printed": 2,
            },
        )
        serialized = json.dumps(snap, ensure_ascii=False).lower()
        for forbidden in ("auth_token", "legacy_token", "password", "webhook"):
            self.assertNotIn(forbidden, serialized)


class TestLanMonitorHTTPServer(unittest.TestCase):
    def test_http_endpoints_security_headers_and_readonly(self):
        sample_snap = build_monitor_snapshot(
            {
                "192.168.1.50": {
                    "stt": "01",
                    "mac": "90:0e:b3:d6:bf:2c",
                    "anydesk": "1028753707",
                    "state": "done",
                    "status": "Hoàn tất",
                    "done_at": 10.0,
                    "printed_at": 11.0,
                    "print_seq": 1,
                }
            },
            subnet="192.168.1",
        )
        srv = LanMonitorServer(lambda: sample_snap, bind_host="127.0.0.1", port=0)
        ok, _ = srv.start()
        self.assertTrue(ok)
        self.addCleanup(srv.stop)

        base = f"http://127.0.0.1:{srv.port}"

        status, hdrs, html_body = _http_request(f"{base}/")
        self.assertEqual(status, 200)
        lower_hdrs = {k.lower(): v for k, v in hdrs.items()}
        self.assertEqual(lower_hdrs.get("x-frame-options"), "DENY")
        self.assertEqual(lower_hdrs.get("x-content-type-options"), "nosniff")
        self.assertEqual(lower_hdrs.get("cross-origin-resource-policy"), "same-origin")
        self.assertEqual(lower_hdrs.get("cache-control"), "no-store")
        csp = lower_hdrs.get("content-security-policy", "")
        m_nonce = re.search(r"script-src 'nonce-([^']+)'", csp)
        self.assertIsNotNone(m_nonce, f"Missing CSP script nonce in {csp!r}")
        self.assertIn(f'<script nonce="{m_nonce.group(1)}">', html_body)
        self.assertNotIn("innerHTML", html_body)
        self.assertNotIn("outerHTML", html_body)
        self.assertNotIn("document.write", html_body)

        st_api, hdr_api, json_body = _http_request(f"{base}/api/devices")
        self.assertEqual(st_api, 200)
        self.assertEqual({k.lower(): v for k, v in hdr_api.items()}.get("cache-control"), "no-store")
        parsed = json.loads(json_body)
        self.assertEqual(parsed["devices"][0]["mac"], "900EB3D6BF2C")
        self.assertEqual(parsed["devices"][0]["anydesk"], "1028753707")

        st_health, _, health_body = _http_request(f"{base}/api/health")
        self.assertEqual(st_health, 200)
        health_json = json.loads(health_body)
        self.assertEqual(health_json["status"], "ok")
        self.assertEqual(health_json["port"], srv.port)

        st_404, _, _ = _http_request(f"{base}/unknown-route")
        self.assertEqual(st_404, 404)

        st_405, hdr_405, _ = _http_request(f"{base}/api/devices", method="POST")
        self.assertEqual(st_405, 405)
        self.assertEqual({k.lower(): v for k, v in hdr_405.items()}.get("allow"), "GET, HEAD")

    def test_render_html_sanitizes_nonce(self):
        rendered = render_monitor_html("abc'\"<script>123")
        self.assertNotIn("<script>123", rendered)
        self.assertIn('<script nonce="abcscript123">', rendered)

    def test_port_fallback_when_port_occupied(self):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen(1)
        busy_port = sock.getsockname()[1]
        self.addCleanup(sock.close)

        srv = LanMonitorServer(
            lambda: {"devices": []},
            bind_host="127.0.0.1",
            port=busy_port,
            port_scan_range=5,
        )
        ok, _ = srv.start()
        self.assertTrue(ok)
        self.addCleanup(srv.stop)
        self.assertGreater(srv.port, busy_port)

    def test_optional_monitor_token_auth(self):
        with patch.dict(os.environ, {"SGL_LAN_MONITOR_TOKEN": "tok-lan-secret", "SGL_LAN_MONITOR_BIND": "127.0.0.1"}):
            srv = LanMonitorServer(lambda: {"devices": []}, port=0)
            self.assertEqual(srv.bind_host, "127.0.0.1")
            ok, _ = srv.start()
            self.assertTrue(ok)
            self.addCleanup(srv.stop)

            base = f"http://127.0.0.1:{srv.port}"
            st_no_tok, _, _ = _http_request(f"{base}/api/devices")
            self.assertEqual(st_no_tok, 401)

            st_bad_tok, _, _ = _http_request(f"{base}/api/devices", headers={"X-SGL-Monitor-Token": "wrong"})
            self.assertEqual(st_bad_tok, 401)

            st_non_ascii, _, _ = _http_request(f"{base}/api/devices?token=m%E1%BA%ADt-kh%E1%BA%A9u")
            self.assertEqual(st_non_ascii, 401)

            st_hdr_ok, _, body_hdr = _http_request(
                f"{base}/api/devices", headers={"X-SGL-Monitor-Token": "tok-lan-secret"}
            )
            self.assertEqual(st_hdr_ok, 200)
            self.assertEqual(json.loads(body_hdr).get("devices"), [])

            st_qs_ok, _, body_qs = _http_request(f"{base}/api/devices?token=tok-lan-secret")
            self.assertEqual(st_qs_ok, 200)
            self.assertEqual(json.loads(body_qs).get("devices"), [])

            st_html_ok, _, html_body = _http_request(f"{base}/?token=tok-lan-secret")
            self.assertEqual(st_html_ok, 200)
            self.assertIn("X-SGL-Monitor-Token", html_body)


class TestLanInstallerMonitorIntegration(unittest.TestCase):
    def setUp(self):
        self._prev_mock_print = os.environ.get("SGL_MOCK_PRINT")
        self._prev_port = os.environ.get("SGL_LAN_MONITOR_PORT")
        os.environ["SGL_MOCK_PRINT"] = "1"
        os.environ["SGL_LAN_MONITOR_PORT"] = "0"

        self._tmp_dir = tempfile.TemporaryDirectory()
        self._tmp_log = os.path.join(self._tmp_dir.name, "test_lan_monitor_debug.log")

        self._patches = [
            patch.object(lam, "DEBUG_LOG_FILE", self._tmp_log),
            patch.object(lam.subprocess, "run", return_value=MagicMock(returncode=0, stdout="", stderr="")),
            patch.object(
                get_global_guard(),
                "check",
                return_value=KillSwitchStatus(
                    allowed=True,
                    kill_switch_enabled=False,
                    reachable=True,
                    code="OK",
                    message="OK",
                ),
            ),
        ]
        for p in self._patches:
            p.start()

        self.root = tk.Tk()
        self.root.withdraw()
        self.app = lam.LanMassInstallerApp(self.root)
        self.root.update_idletasks()
        self.root.update()

    def tearDown(self):
        try:
            self.app.stop_lan_monitor()
        except Exception:
            pass
        try:
            if self.root.winfo_exists():
                for aid in self.root.tk.call("after", "info"):
                    try:
                        self.root.after_cancel(aid)
                    except Exception:
                        pass
                self.root.destroy()
        except Exception:
            pass
        for p in reversed(self._patches):
            p.stop()
        self._tmp_dir.cleanup()
        if self._prev_mock_print is None:
            os.environ.pop("SGL_MOCK_PRINT", None)
        else:
            os.environ["SGL_MOCK_PRINT"] = self._prev_mock_print
        if self._prev_port is None:
            os.environ.pop("SGL_LAN_MONITOR_PORT", None)
        else:
            os.environ["SGL_LAN_MONITOR_PORT"] = self._prev_port

    def test_monitor_serves_devices_print_seq_and_resets_cleanly(self):
        self.assertIsNotNone(self.app.lan_monitor)
        self.assertGreater(self.app.lan_monitor.port, 0)
        self.root.update_idletasks()
        self.assertLessEqual(self.app.btn_frame.winfo_reqwidth(), 1100)

        self.app.upsert_device_row(
            "192.168.1.44",
            mac="90:0e:b3:d6:bf:2c",
            anydesk="1028753707",
            selected=False,
            state="done",
            status="🎉 Xong GĐ1!",
        )
        self.root.update()

        self.app.tree.selection_set("192.168.1.44")
        with patch.object(lam, "print_anydesk_only_label", return_value=(True, "Mock OK")):
            t = self.app.print_anydesk_action()
            self.assertIsNotNone(t)
            deadline = time.time() + 5.0
            while (t.is_alive() or self.app.is_manual_printing) and time.time() < deadline:
                self.root.update()
                time.sleep(0.02)
            self.root.update()

        st, _, body = _http_request(f"http://127.0.0.1:{self.app.lan_monitor.port}/api/devices")
        self.assertEqual(st, 200)
        snap = json.loads(body)
        self.assertEqual(len(snap["devices"]), 1)
        dev = snap["devices"][0]
        self.assertEqual(dev["mac"], "900EB3D6BF2C")
        self.assertEqual(dev["mac_tail"], "D6BF2C")
        self.assertEqual(dev["anydesk"], "1028753707")
        self.assertEqual(dev["print_seq"], 1)
        self.assertTrue(dev["printed_time"])
        self.assertEqual(len(snap["print_history"]), 1)
        self.assertEqual(snap["print_history"][0]["seq"], 1)

        self.app.reset_for_new_batch()
        self.root.update()
        snap_after = self.app.get_lan_monitor_snapshot()
        self.assertEqual(snap_after["devices"], [])
        self.assertEqual(snap_after["print_history"], [])


if __name__ == "__main__":
    unittest.main()
