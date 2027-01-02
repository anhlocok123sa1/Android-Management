"""RED regression tests for ADB session reuse and streaming LAN discovery."""

import os
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import MagicMock, Mock, call, patch


# Both production modules consult these values during import. Keep imports from
# probing the local secret files while providing a harmless test password.
_real_isfile = os.path.isfile


def _is_allowed_import_file(path):
    path_text = os.fspath(path).lower()
    if path_text.endswith((".env", ".sgl_local_secret", ".sgl_local_token")):
        return False
    return _real_isfile(path)


with (
    patch.dict(os.environ, {"SGL_ANYDESK_PASS": "unit-test-password"}),
    patch.object(os.path, "isfile", side_effect=_is_allowed_import_file),
):
    import LAM_MASS_INSTALLER_1_v2 as lam
    from sgl_manager import adb_engine


IP = "192.168.1.50"
TARGET = f"{IP}:{adb_engine.ADB_PORT}"
ONLINE_DEVICES = f"List of devices attached\n{TARGET}\tdevice product:test\n"


class TestAdbEnginePerformance(unittest.TestCase):
    def setUp(self):
        self.mock_run = self.enterContext(
            patch.object(adb_engine.subprocess, "run", side_effect=self._adb_reply)
        )
        self.enterContext(patch.object(adb_engine.AdbEngine, "write_debug"))
        self.enterContext(patch.object(adb_engine.time, "sleep"))
        with patch.object(threading.Thread, "start"):
            self.engine = adb_engine.AdbEngine(adb_bin="adb", log_callback=Mock())

    def _adb_reply(self, command, **kwargs):
        if command[1:] in (["devices", "-l"], ["devices"]):
            stdout = ONLINE_DEVICES
        elif "input" in kwargs:
            stdout = "uid=0(root) gid=0(root)\n"
        else:
            stdout = "ok\n"
        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")

    def _mark_online(self):
        # Accept either supported way of establishing the online session.
        marker = getattr(self.engine, "mark_target_online", None)
        if callable(marker):
            marker(IP)
        else:
            self.assertTrue(self.engine.ensure_device_online(IP))
        self.mock_run.reset_mock()

    def test_confirmed_session_skips_devices_listing_for_repeated_commands(self):
        self.assertTrue(self.engine.ensure_device_online(IP))
        self.assertEqual(self.mock_run.call_count, 1)
        self.assertEqual(self.mock_run.call_args.args[0][1:], ["devices", "-l"])
        self.mock_run.reset_mock()

        for _ in range(3):
            self.assertEqual(self.engine.run_adb(IP, ["shell", "echo ok"]), "ok")
            self.assertIn("uid=0", self.engine.run_adb_root(IP, "id"))

        device_listings = [
            invocation.args[0]
            for invocation in self.mock_run.call_args_list
            if invocation.args[0][1:2] == ["devices"]
        ]
        self.assertEqual(
            device_listings,
            [],
            "An online session must serve all six commands without listing devices again",
        )

    def test_offline_commands_reconnect_before_retry_and_reuse_recovered_session(self):
        operations = (
            ("shell", lambda: self.engine.run_adb(IP, ["shell", "echo ok"]), "ok"),
            ("root", lambda: self.engine.run_adb_root(IP, "id"), "uid=0"),
        )
        for operation_name, operation, expected in operations:
            for error_stream in ("stdout", "stderr"):
                with self.subTest(command=operation_name, error_stream=error_stream):
                    self.mock_run.side_effect = self._adb_reply
                    self._mark_online()
                    command_attempts = 0

                    def fail_first_command(command, **kwargs):
                        nonlocal command_attempts
                        if command[1:4] == ["-s", TARGET, "shell"]:
                            command_attempts += 1
                            if command_attempts == 1:
                                return subprocess.CompletedProcess(
                                    command,
                                    1,
                                    stdout="error: device offline" if error_stream == "stdout" else "",
                                    stderr="error: device offline" if error_stream == "stderr" else "",
                                )
                        return self._adb_reply(command, **kwargs)

                    self.mock_run.side_effect = fail_first_command
                    result = operation()
                    self.assertIn(expected, result)
                    commands = [
                        invocation.args[0][1:]
                        for invocation in self.mock_run.call_args_list
                    ]
                    attempt_indexes = [
                        index
                        for index, command in enumerate(commands)
                        if command[:3] == ["-s", TARGET, "shell"]
                    ]
                    self.assertEqual(len(attempt_indexes), 2, "Retry the failed command once")
                    self.assertIn(["disconnect", TARGET], commands)
                    self.assertIn(["connect", TARGET], commands)
                    disconnect_index = commands.index(["disconnect", TARGET])
                    connect_index = commands.index(["connect", TARGET])
                    self.assertLess(attempt_indexes[0], disconnect_index)
                    self.assertLess(disconnect_index, connect_index)
                    self.assertLess(connect_index, attempt_indexes[1])

                    self.mock_run.reset_mock()
                    self.assertIn(expected, operation())
                    device_listings = [
                        invocation.args[0]
                        for invocation in self.mock_run.call_args_list
                        if invocation.args[0][1:2] == ["devices"]
                    ]
                    self.assertEqual(
                        device_listings, [], "The recovered connection must be cached again"
                    )

    def _assert_batched_anydesk_probe(self, stdout, expected):
        self._mark_online()

        def probe_reply(command, **kwargs):
            if command[1:4] == ["-s", TARGET, "shell"]:
                return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
            return self._adb_reply(command, **kwargs)

        self.mock_run.side_effect = probe_reply
        self.assertEqual(self.engine.check_anydesk_installed(IP), expected)
        self.assertLessEqual(
            self.mock_run.call_count,
            1,
            "Package detection and the AnyDesk ID lookup must share one adb subprocess",
        )
        self.assertEqual(self.mock_run.call_count, 1)
        invocation = self.mock_run.call_args
        script = " ".join(invocation.args[0]) + "\n" + invocation.kwargs.get("input", "")
        self.assertIn("pm ", script)
        self.assertIn("com.anydesk.anydeskandroid", script)
        self.assertIn("ad.anynet.id=", script)

    def test_batched_anydesk_probe_returns_id(self):
        self._assert_batched_anydesk_probe(
            "package:com.anydesk.anydeskandroid\nad.anynet.id=123456789\n",
            (True, "123456789"),
        )

    def test_batched_anydesk_probe_returns_installed_without_id(self):
        self._assert_batched_anydesk_probe(
            "package:com.anydesk.anydeskandroid\n", (True, "Đã cài APK")
        )

    def test_batched_anydesk_probe_returns_absent(self):
        self._assert_batched_anydesk_probe("", (False, ""))

    def test_shell_install_fallback_reuses_the_single_apk_push(self):
        self._mark_online()
        apk_path = os.path.join(lam.BASE_DIR, "unit-test.apk")

        def install_reply(command, **kwargs):
            if command[1:4] == ["-s", TARGET, "push"]:
                return subprocess.CompletedProcess(
                    command, 0, stdout="1 file pushed\n", stderr=""
                )
            if command[1:4] == ["-s", TARGET, "shell"] and "pm install" in " ".join(command):
                return subprocess.CompletedProcess(command, 0, stdout="Success\n", stderr="")
            return self._adb_reply(command, **kwargs)

        self.mock_run.side_effect = install_reply
        with (
            patch.object(self.engine, "get_apk_full_path", return_value=apk_path),
            patch.object(adb_engine.os.path, "isfile", return_value=True),
            patch.object(adb_engine.os.path, "getsize", return_value=1024),
            patch.object(
                self.engine,
                "run_adb_root",
                return_value="Failure [INSTALL_FAILED_INTERNAL_ERROR]",
            ) as root_install,
        ):
            result = self.engine.install_apk_safe(IP, apk_path)

        self.assertIn("Success", result)
        root_install.assert_called_once()
        self.assertIn("pm install", root_install.call_args.args[1])
        commands = [invocation.args[0] for invocation in self.mock_run.call_args_list]
        shell_installs = [
            command
            for command in commands
            if command[1:4] == ["-s", TARGET, "shell"] and "pm install" in " ".join(command)
        ]
        self.assertEqual(len(shell_installs), 1, "The shell fallback must actually run")
        pushes = [command for command in commands if command[1:4] == ["-s", TARGET, "push"]]
        self.assertEqual(
            len(pushes), 1, "A root installation failure must not push the same APK a second time"
        )
        self.assertEqual(pushes[0][4], apk_path)

    def test_get_apk_full_path_never_uses_debug_or_unsigned_apk(self):
        with tempfile.TemporaryDirectory() as tmp:
            debug_apk = os.path.join(
                tmp, "android_agent", "app", "build", "outputs", "apk", "debug", "app-debug.apk"
            )
            unsigned_apk = os.path.join(
                tmp, "android_agent", "app", "build", "outputs", "apk", "release", "app-release-unsigned.apk"
            )
            release_apk = os.path.join(
                tmp, "android_agent", "app", "build", "outputs", "apk", "release", "app-release.apk"
            )
            os.makedirs(os.path.dirname(debug_apk), exist_ok=True)
            os.makedirs(os.path.dirname(unsigned_apk), exist_ok=True)
            with open(debug_apk, "wb") as f:
                f.write(b"debug")
            with open(unsigned_apk, "wb") as f:
                f.write(b"unsigned")

            expected_candidate = os.path.join(tmp, "00_AutoSetup.apk")
            with patch.object(adb_engine, "BASE_DIR", tmp):
                resolved = self.engine.get_apk_full_path("00_AutoSetup.apk")
                self.assertEqual(resolved, expected_candidate)
                self.assertFalse(
                    os.path.exists(expected_candidate),
                    "Must never copy app-debug.apk or app-release-unsigned.apk into 00_AutoSetup.apk",
                )

                with open(release_apk, "wb") as f:
                    f.write(b"signed-release")
                resolved_release = self.engine.get_apk_full_path("00_AutoSetup.apk")
                self.assertEqual(resolved_release, expected_candidate)
                self.assertTrue(os.path.isfile(expected_candidate))
                with open(expected_candidate, "rb") as f:
                    self.assertEqual(f.read(), b"signed-release")


class TestLanMassInstallerPerformance(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            patch.object(
                lam.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(
                    ["adb"], 0, stdout=ONLINE_DEVICES, stderr=""
                ),
            )
        )
        self.enterContext(patch.object(adb_engine.AdbEngine, "write_debug"))
        with (
            patch.object(threading.Thread, "start"),
            patch.object(lam, "TkSystemLockGuard"),
            patch.multiple(
                lam.LanMassInstallerApp,
                setup_styles=Mock(),
                setup_ui=Mock(),
                auto_detect_subnet=Mock(),
                start_lan_monitor=Mock(),
                tick_hud_clock=Mock(),
                write_debug_file=Mock(),
            ),
        ):
            self.app = lam.LanMassInstallerApp(MagicMock())
        self.addCleanup(self.app.install_executor.shutdown, wait=True)
        self.app.log = Mock()
        self.app.write_debug_file = Mock()
        self.app.upsert_device_row = Mock()

    def test_constructor_initializes_a_shared_adb_engine(self):
        self.assertIsInstance(getattr(self.app, "adb_engine", None), adb_engine.AdbEngine)

    def test_run_adb_delegates_to_shared_engine(self):
        engine = Mock(spec=adb_engine.AdbEngine)
        engine.run_adb.return_value = "engine command output"
        self.app.adb_engine = engine

        result = self.app.run_adb(
            IP, ["shell", "echo ok"], timeout=7, step_name="PERF_TEST"
        )

        engine.run_adb.assert_called_once_with(
            IP, ["shell", "echo ok"], timeout=7, step_name="PERF_TEST"
        )
        self.assertEqual(result, "engine command output")

    def test_check_anydesk_installed_delegates_to_shared_engine(self):
        engine = Mock(spec=adb_engine.AdbEngine)
        engine.check_anydesk_installed.return_value = (True, "123456789")
        self.app.adb_engine = engine

        result = self.app.check_anydesk_installed(IP)

        engine.check_anydesk_installed.assert_called_once_with(IP)
        self.assertEqual(result, (True, "123456789"))

    def test_scan_dispatches_fast_device_before_slow_probe_finishes(self):
        fast_ip = "192.168.1.2"
        slow_ip = "192.168.1.200"
        release_slow_probe = threading.Event()
        slow_probe_timed_out = threading.Event()
        dispatched_before_timeout = []

        def probe(ip, auto_trigger_install):
            if ip == fast_ip:
                return (fast_ip, "AABBCCDDEEFF", False, "")
            if ip == slow_ip:
                if not release_slow_probe.wait(timeout=2):
                    slow_probe_timed_out.set()
            return None

        def dispatch(ip):
            if ip == fast_ip:
                dispatched_before_timeout.append(not slow_probe_timed_out.is_set())
                # This is deliberately the only place that releases the slow IP.
                release_slow_probe.set()

        with (
            patch.object(self.app, "_probe_single_ip_fast", side_effect=probe) as mock_probe,
            patch.object(self.app, "_dispatch_device_install", side_effect=dispatch) as mock_dispatch,
        ):
            self.app._execute_scan_pass("192.168.1", auto_trigger_install=True)

        mock_probe.assert_has_calls([call(fast_ip, True), call(slow_ip, True)], any_order=True)
        mock_dispatch.assert_called_once_with(fast_ip)
        self.assertTrue(release_slow_probe.is_set())
        self.assertFalse(self.app.is_scanning_now)
        self.assertEqual(
            dispatched_before_timeout,
            [True],
            "Dispatch 192.168.1.2 while 192.168.1.200 is still waiting for dispatch",
        )
        self.assertFalse(slow_probe_timed_out.is_set(), "The scan waited for every probe")


if __name__ == "__main__":
    unittest.main()
