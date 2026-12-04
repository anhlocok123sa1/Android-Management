import unittest
from unittest.mock import patch
import json
import os
import urllib.request
import urllib.error
import threading
import socketserver
import time

from web_server import SGLWebHandler, is_valid_gas_webhook_url

ALLOWED_ORIGIN = "https://anhlocok123sa1.github.io"


class TestWebServerPrintEndpoint(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["SGL_MOCK_PRINT"] = "1"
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

if __name__ == "__main__":
    unittest.main()
