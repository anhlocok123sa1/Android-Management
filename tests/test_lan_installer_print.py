import os
import tempfile
import time
import tkinter as tk
import unittest
from unittest.mock import MagicMock, patch

import LAM_MASS_INSTALLER_1_v2 as lam
from sgl_manager.kill_switch import KillSwitchStatus, get_global_guard

_MOCK_SYSTEM_OK = KillSwitchStatus(
    allowed=True,
    kill_switch_enabled=False,
    reachable=True,
    code="OK",
    message="OK",
)


class TestLanInstallerPrintHelpers(unittest.TestCase):
    def test_extract_valid_anydesk_id(self):
        self.assertEqual(lam.extract_valid_anydesk_id("1624245331"), "1624245331")
        self.assertEqual(lam.extract_valid_anydesk_id("1 624 245 331"), "1624245331")
        self.assertEqual(lam.extract_valid_anydesk_id("  123-456-789  "), "123456789")
        self.assertEqual(lam.extract_valid_anydesk_id("123456"), "123456")
        self.assertEqual(lam.extract_valid_anydesk_id("123456789012345"), "123456789012345")

        for invalid in (
            "",
            None,
            "Chưa cài đặt",
            "Đã cài APK",
            "ĐANG_KIỂM_TRA...",
            "Chưa rõ",
            "123",
            "12345",
            "1234567890123456",
        ):
            self.assertEqual(lam.extract_valid_anydesk_id(invalid), "", f"Expected empty for {invalid!r}")

    def test_parse_manual_anydesk_input(self):
        self.assertEqual(lam.parse_manual_anydesk_input("1624245331"), (["1624245331"], []))
        self.assertEqual(lam.parse_manual_anydesk_input("1 624 245 331"), (["1624245331"], []))

        valid, invalid = lam.parse_manual_anydesk_input(
            "1 624 245 331, 444491975; 1028753707\n1893448835|767578031"
        )
        self.assertEqual(
            valid,
            ["1624245331", "444491975", "1028753707", "1893448835", "767578031"],
        )
        self.assertEqual(invalid, [])

        valid_mix, invalid_mix = lam.parse_manual_anydesk_input(
            "1 624 245 331, abc, 123, 444491975;  ; "
        )
        self.assertEqual(valid_mix, ["1624245331", "444491975"])
        self.assertEqual(invalid_mix, ["abc", "123"])

    def test_collect_print_targets_priority_and_fallbacks(self):
        devices = {
            "192.168.1.10": {"anydesk": "1028753707", "selected": True, "state": "done"},
            "192.168.1.11": {"anydesk": "1823122491", "selected": False, "state": "done"},
            "192.168.1.12": {"anydesk": "444491975", "selected": True, "state": "skipped"},
            "192.168.1.13": {"anydesk": "Chưa cài đặt", "selected": False, "state": "ready"},
        }
        tree_order = ["192.168.1.12", "192.168.1.10", "192.168.1.11", "192.168.1.13"]

        # [X] checked rows take priority over highlighted rows and preserve table order
        targets, skipped, source = lam.collect_print_targets(
            devices, tree_order, selected_iids={"192.168.1.11"}
        )
        self.assertEqual(source, "checked")
        self.assertEqual(skipped, [])
        self.assertEqual(
            targets,
            [("192.168.1.12", "444491975"), ("192.168.1.10", "1028753707")],
        )

        # Checked invalid row + highlighted valid row falls back to highlighted valid row
        devices_fallback = {
            "192.168.1.10": {"anydesk": "Chưa cài đặt", "selected": True, "state": "ready"},
            "192.168.1.11": {"anydesk": "1823122491", "selected": False, "state": "done"},
        }
        targets2, skipped2, source2 = lam.collect_print_targets(
            devices_fallback,
            ["192.168.1.10", "192.168.1.11"],
            selected_iids={"192.168.1.11"},
        )
        self.assertEqual(source2, "highlighted")
        self.assertEqual(skipped2, [])
        self.assertEqual(targets2, [("192.168.1.11", "1823122491")])

        # Highlighted valid rows print when nothing is checked
        devices_no_check = {
            "192.168.1.10": {"anydesk": "1028753707", "selected": False, "state": "done"},
            "192.168.1.11": {"anydesk": "1823122491", "selected": False, "state": "done"},
        }
        targets3, skipped3, source3 = lam.collect_print_targets(
            devices_no_check,
            ["192.168.1.10", "192.168.1.11"],
            selected_iids={"192.168.1.11", "192.168.1.10"},
        )
        self.assertEqual(source3, "highlighted")
        self.assertEqual(skipped3, [])
        self.assertEqual(
            targets3,
            [("192.168.1.10", "1028753707"), ("192.168.1.11", "1823122491")],
        )

        # Nothing checked and nothing highlighted -> none
        self.assertEqual(
            lam.collect_print_targets(devices_no_check, ["192.168.1.10", "192.168.1.11"], set()),
            ([], [], "none"),
        )

        # Only invalid row highlighted -> invalid_only
        devices_invalid_only = dict(devices_no_check)
        devices_invalid_only["192.168.1.13"] = {
            "anydesk": "Chưa cài đặt",
            "selected": False,
            "state": "ready",
        }
        self.assertEqual(
            lam.collect_print_targets(
                devices_invalid_only,
                ["192.168.1.10", "192.168.1.11", "192.168.1.13"],
                selected_iids={"192.168.1.13"},
            ),
            ([], ["192.168.1.13"], "invalid_only"),
        )


class TestLanInstallerAppPrintUI(unittest.TestCase):
    def setUp(self):
        self._prev_mock_print = os.environ.get("SGL_MOCK_PRINT")
        os.environ["SGL_MOCK_PRINT"] = "1"

        self._tmp_dir = tempfile.TemporaryDirectory()
        self._tmp_log = os.path.join(self._tmp_dir.name, "test_lan_debug.log")

        self._patches = [
            patch.object(lam, "DEBUG_LOG_FILE", self._tmp_log),
            patch.object(lam.subprocess, "run", return_value=MagicMock(returncode=0, stdout="", stderr="")),
            patch.object(lam.socket, "socket", side_effect=OSError("mock offline")),
            patch.object(get_global_guard(), "check", return_value=_MOCK_SYSTEM_OK),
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

    def _add_device(self, ip, mac, anydesk, selected=False, state="done", status="OK"):
        self.app.upsert_device_row(
            ip, mac=mac, anydesk=anydesk, selected=selected, state=state, status=status
        )
        self.root.update()

    def _run_print_in_mainloop(self, trigger_fn):
        err_box = []
        thread_holder = []
        timed_out = False
        deadline = time.time() + 5.0

        def _poll():
            nonlocal timed_out
            t = thread_holder[0] if thread_holder else None
            if (t is None or not t.is_alive()) and not self.app.is_manual_printing:
                self.root.quit()
                return
            if time.time() >= deadline:
                timed_out = True
                self.root.quit()
                return
            self.root.after(15, _poll)

        def _start():
            try:
                t = trigger_fn()
                self.assertIsNotNone(t)
                thread_holder.append(t)
                self.root.after(15, _poll)
            except Exception as exc:
                err_box.append(exc)
                self.root.quit()

        self.root.after(0, _start)
        self.root.mainloop()
        self.root.update()
        if err_box:
            raise err_box[0]
        self.assertFalse(timed_out, "Timed out waiting for print thread")
        self.assertFalse(self.app.is_manual_printing)

    def test_print_button_exists_and_fits_min_window(self):
        self.assertTrue(hasattr(self.app, "btn_print_anydesk"))
        self.assertIn(self.app.btn_print_anydesk, self.app.btn_frame.winfo_children())
        self.assertEqual(self.app.btn_print_anydesk.winfo_manager(), "pack")
        self.root.update_idletasks()
        self.assertLessEqual(self.app.btn_frame.winfo_reqwidth(), 1100)

    def test_highlighted_valid_row_prints_1click_without_prompt(self):
        self._add_device("192.168.1.242", "AABBCCDDEEFF", "1028753707", selected=False, state="done")
        self.app.tree.selection_set("192.168.1.242")

        with patch.object(lam, "print_anydesk_only_label", return_value=(True, "Mock OK")) as mock_print, \
             patch.object(lam.simpledialog, "askstring") as mock_ask:
            self._run_print_in_mainloop(self.app.print_anydesk_action)

        mock_ask.assert_not_called()
        mock_print.assert_called_once_with(anydesk_id="1028753707", printer_name=lam.D11_PRINTER_NAME)

    def test_checked_rows_print_in_order_and_keep_checkboxes(self):
        self._add_device("192.168.1.242", "AABBCCDDEEFF", "1028753707", selected=True, state="done")
        self._add_device("192.168.1.243", "112233445566", "1823122491", selected=False, state="done")
        self._add_device("192.168.1.244", "665544332211", "444491975", selected=True, state="skipped")
        self.app.tree.selection_set("192.168.1.243")

        with patch.object(lam, "print_anydesk_only_label", return_value=(True, "Mock OK")) as mock_print, \
             patch.object(lam.time, "sleep"):
            self._run_print_in_mainloop(self.app.print_anydesk_action)

        self.assertEqual(
            [c.kwargs["anydesk_id"] for c in mock_print.call_args_list],
            ["1028753707", "444491975"],
        )
        self.assertTrue(self.app.devices["192.168.1.242"]["selected"])
        self.assertTrue(self.app.devices["192.168.1.244"]["selected"])

    def test_no_selection_prompts_manual_and_prints_multiple(self):
        self.app.tree.selection_remove(self.app.tree.selection())

        with patch.object(lam.simpledialog, "askstring", return_value="1 624 245 331, 444491975") as mock_ask, \
             patch.object(lam, "print_anydesk_only_label", return_value=(True, "Mock OK")) as mock_print, \
             patch.object(lam.time, "sleep"):
            self._run_print_in_mainloop(self.app.print_anydesk_action)

        self.assertTrue(mock_ask.called)
        self.assertEqual(
            [c.kwargs["anydesk_id"] for c in mock_print.call_args_list],
            ["1624245331", "444491975"],
        )

    def test_printer_failure_shows_error_and_reenables_button(self):
        self._add_device("192.168.1.245", "900EB3D52F07", "1624245331", selected=False, state="done")
        self.app.tree.selection_set("192.168.1.245")

        with patch.object(lam, "print_anydesk_only_label", return_value=(False, "USB001 offline")) as mock_print, \
             patch.object(lam.messagebox, "showerror") as mock_err:
            self._run_print_in_mainloop(self.app.print_anydesk_action)

        mock_print.assert_called_once()
        mock_err.assert_called_once()
        self.assertIn("USB001 offline", mock_err.call_args[0][1])
        self.assertEqual(str(self.app.btn_print_anydesk["state"]), tk.NORMAL)
        self.assertEqual(self.app.btn_print_anydesk["text"], "🖨️  In mã AnyDesk")

    def test_context_menu_print_selected_anydesk_multi_rows(self):
        self._add_device("192.168.1.242", "AABBCCDDEEFF", "1028753707", selected=False, state="done")
        self._add_device("192.168.1.243", "112233445566", "1823122491", selected=False, state="done")
        self.app.tree.selection_set(("192.168.1.242", "192.168.1.243"))

        with patch.object(lam, "print_anydesk_only_label", return_value=(True, "Mock OK")) as mock_print, \
             patch.object(lam.time, "sleep"):
            self._run_print_in_mainloop(self.app.print_selected_anydesk)

        self.assertEqual(
            [c.kwargs["anydesk_id"] for c in mock_print.call_args_list],
            ["1028753707", "1823122491"],
        )


if __name__ == "__main__":
    unittest.main()
