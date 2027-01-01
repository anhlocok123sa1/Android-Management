package com.sgl.autosetup;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class PreShipCleanerTest {

    @Test
    public void parseSavedWifiNetworkIds_extractsValidIdsOnly() {
        String sample =
                "Network Id      SSID                         Security type\n"
                + "0               SGL_XUONG_2.4G               wpa2-psk\n"
                + "3               SGL_TEST_5G                  open\n"
                + "12              Office WiFi                  wpa2-psk\n";

        List<Integer> ids = PreShipCleaner.parseSavedWifiNetworkIds(sample);
        assertEquals(Arrays.asList(0, 3, 12), ids);
    }

    @Test
    public void parseSavedWifiNetworkIds_handlesEmptyOrNoNetworks() {
        assertTrue(PreShipCleaner.parseSavedWifiNetworkIds("").isEmpty());
        assertTrue(PreShipCleaner.parseSavedWifiNetworkIds("Network Id  SSID  Security type\n").isEmpty());
    }

    @Test
    public void runCleanup_executesTempAndWifiCommands() {
        List<String> executed = new ArrayList<>();
        PreShipCleaner.CommandRunner fakeRunner = cmd -> {
            executed.add(cmd);
            if (cmd.contains("CLEAN_TEMP_OK")) {
                return "CLEAN_TEMP_OK";
            }
            if (cmd.startsWith("cmd wifi list-networks")) {
                // SSID chứa từ "Error" / "Failed" không được làm fail nhầm
                return "Network Id  SSID  Security type\n0  SGL_Error_Test  wpa2-psk\n2  QA_Failed_AP  open\n";
            }
            if (cmd.contains("SGL_WIFI_AFTER_START")) {
                return "SGL_FORGET_REMOVED:2\n"
                        + "SGL_FORGET_ERR:0\n"
                        + "SGL_WIFI_AFTER_START\n"
                        + "Network Id  SSID  Security type\n"
                        + "SGL_WIFI_AFTER_END\n"
                        + "SGL_WIFI_DISABLED_OK\n";
            }
            return "";
        };

        PreShipCleaner.CleanupResult res = PreShipCleaner.runCleanup(true, true, fakeRunner, null);

        assertTrue(res.tempFilesCleaned);
        assertTrue(res.wifiCleaned);
        assertEquals(2, res.wifiNetworksRemoved);
        // Chỉ 1 lệnh list + 1 lệnh batch forget/re-list/disable (giảm mạnh số lần gọi su)
        assertEquals(3, executed.size());
        String batchCmd = executed.get(2);
        assertTrue(batchCmd.contains("for wid in 0 2;"));
        assertTrue(batchCmd.indexOf("SGL_WIFI_AFTER_START") < batchCmd.indexOf("svc wifi disable"));
    }

    @Test
    public void runCleanup_fallsBackOnLegacyAndroidWifi() {
        List<String> executed = new ArrayList<>();
        PreShipCleaner.CommandRunner fakeRunner = cmd -> {
            executed.add(cmd);
            if (cmd.startsWith("cmd wifi list-networks")) {
                return "Unknown command: list-networks";
            }
            if (cmd.startsWith("getprop ro.build.version.sdk")) {
                return "25";
            }
            if (cmd.contains("CLEAN_WIFI_LEGACY_OK")) {
                return "SGL_LEGACY_LIST_START\nnetwork id / ssid / bssid / flags\nSGL_LEGACY_LIST_END\nCLEAN_WIFI_LEGACY_OK";
            }
            return "";
        };

        PreShipCleaner.CleanupResult res = PreShipCleaner.runCleanup(false, true, fakeRunner, null);

        assertTrue(res.wifiCleaned);
        assertTrue(executed.stream().anyMatch(c -> c.contains("wpa_cli -i wlan0 remove_network all")));

        // Legacy failure (kể cả wpa_cli in FAIL) must report wifiCleaned = false
        PreShipCleaner.CommandRunner failLegacy = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "Unknown command: list-networks";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "23";
            return "SGL_LEGACY_LIST_START\nnetwork id / ssid / bssid / flags\nSGL_LEGACY_LIST_END\nCLEAN_WIFI_LEGACY_FAIL:FAIL|OK";
        };
        assertFalse(PreShipCleaner.runCleanup(false, true, failLegacy, null).wifiCleaned);

        // Must fail if legacy list_networks still shows a saved network
        PreShipCleaner.CommandRunner remainingLegacy = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "Unknown command: list-networks";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "23";
            return "SGL_LEGACY_LIST_START\nnetwork id / ssid / bssid / flags\n0\tSGL_XUONG\tany\t[CURRENT]\nSGL_LEGACY_LIST_END\nCLEAN_WIFI_LEGACY_OK";
        };
        assertFalse(PreShipCleaner.runCleanup(false, true, remainingLegacy, null).wifiCleaned);

        // Must fail if legacy verification list block is missing
        PreShipCleaner.CommandRunner missingListLegacy = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "Unknown command: list-networks";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "23";
            return "CLEAN_WIFI_LEGACY_OK";
        };
        assertFalse(PreShipCleaner.runCleanup(false, true, missingListLegacy, null).wifiCleaned);
    }

    @Test
    public void isCmdWifiUnsupported_andDumpsysParser_handleAndroid8To10() {
        assertTrue(PreShipCleaner.isCmdWifiUnsupported("No shell command implementation."));
        assertTrue(PreShipCleaner.isCmdWifiUnsupported("Bad wifi command: list-networks"));
        assertTrue(PreShipCleaner.isCmdWifiUnsupported("Unknown command: list-networks"));
        assertTrue(PreShipCleaner.isCmdWifiUnsupported("Can't find service: wifi"));
        assertFalse(PreShipCleaner.isCmdWifiUnsupported("Permission denied"));
        assertFalse(PreShipCleaner.isCmdWifiUnsupported(""));

        String dumpsysEmpty =
                "WiFiInfo: none\n"
                + "WifiConfigManager - Configured networks Begin ----\n"
                + "WifiConfigManager - Configured networks End ----\n";
        PreShipCleaner.DumpsysWifiResult emptyParsed = PreShipCleaner.parseDumpsysWifiConfiguredNetworks(dumpsysEmpty);
        assertTrue(emptyParsed.parsed);
        assertTrue(emptyParsed.networkIds.isEmpty());

        String dumpsysTwo =
                "WifiConfigManager - Configured networks Begin ----\n"
                + "ID: 0 SSID: \"SGL_XUONG\" PROVIDER-NAME: null\n"
                + "ID: 3 SSID: \"QA_5G\" PROVIDER-NAME: null\n"
                + "WifiConfigManager - Configured networks End ----\n";
        PreShipCleaner.DumpsysWifiResult twoParsed = PreShipCleaner.parseDumpsysWifiConfiguredNetworks(dumpsysTwo);
        assertTrue(twoParsed.parsed);
        assertEquals(Arrays.asList(0, 3), twoParsed.networkIds);

        assertFalse(PreShipCleaner.parseDumpsysWifiConfiguredNetworks("no markers here").parsed);
        assertFalse(PreShipCleaner.parseDumpsysWifiConfiguredNetworks("WifiConfigManager - Configured networks Begin ----\nID: 0\n").parsed);
    }

    @Test
    public void runCleanup_android8To10_usesFrameworkAndFailsClosed() {
        // 0 saved networks in dumpsys wifi -> disable & verify OK
        PreShipCleaner.CommandRunner emptyDumpsys = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "No shell command implementation.";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "28";
            if (cmd.startsWith("cmd wifi help")) return "Wifi service commands:\n  help";
            if (cmd.startsWith("dumpsys wifi")) {
                return "WifiConfigManager - Configured networks Begin ----\nWifiConfigManager - Configured networks End ----\n";
            }
            if (cmd.contains("SGL_WIFI_DISABLED_OK")) return "SGL_WIFI_DISABLED_OK";
            return "";
        };
        assertTrue(PreShipCleaner.runCleanup(false, true, emptyDumpsys, null).wifiCleaned);

        // Saved networks + cmd wifi supports forget-network -> forget, re-verify dumpsys, disable OK
        PreShipCleaner.CommandRunner forgetSupported = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "No shell command implementation.";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "29";
            if (cmd.startsWith("cmd wifi help")) return "  forget-network <networkId>";
            if (cmd.startsWith("dumpsys wifi")) {
                return "WifiConfigManager - Configured networks Begin ----\nID: 0 SSID: \"SGL\"\nID: 2 SSID: \"QA\"\nWifiConfigManager - Configured networks End ----\n";
            }
            if (cmd.contains("SGL_WIFI_AFTER_START")) {
                return "SGL_FORGET_REMOVED:2\nSGL_FORGET_ERR:0\nSGL_WIFI_AFTER_START\n"
                        + "WifiConfigManager - Configured networks Begin ----\nWifiConfigManager - Configured networks End ----\n"
                        + "SGL_WIFI_AFTER_END\nSGL_WIFI_DISABLED_OK\n";
            }
            return "";
        };
        PreShipCleaner.CleanupResult forgotRes = PreShipCleaner.runCleanup(false, true, forgetSupported, null);
        assertTrue(forgotRes.wifiCleaned);
        assertEquals(2, forgotRes.wifiNetworksRemoved);

        // Saved networks + forget-network NOT supported -> fail closed
        List<String> unsupportedCmds = new ArrayList<>();
        PreShipCleaner.CommandRunner noForget = cmd -> {
            unsupportedCmds.add(cmd);
            if (cmd.startsWith("cmd wifi list-networks")) return "No shell command implementation.";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "28";
            if (cmd.startsWith("cmd wifi help")) return "No shell command implementation.";
            if (cmd.startsWith("dumpsys wifi")) {
                return "WifiConfigManager - Configured networks Begin ----\nID: 0 SSID: \"SGL\"\nWifiConfigManager - Configured networks End ----\n";
            }
            return "";
        };
        assertFalse(PreShipCleaner.runCleanup(false, true, noForget, null).wifiCleaned);
        assertTrue(unsupportedCmds.stream().anyMatch(c -> c.startsWith("svc wifi disable")));

        // Unparseable dumpsys wifi -> fail closed
        PreShipCleaner.CommandRunner badDumpsys = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) return "Bad wifi command";
            if (cmd.startsWith("getprop ro.build.version.sdk")) return "27";
            if (cmd.startsWith("cmd wifi help")) return "";
            if (cmd.startsWith("dumpsys wifi")) return "redacted output";
            return "";
        };
        assertFalse(PreShipCleaner.runCleanup(false, true, badDumpsys, null).wifiCleaned);
    }

    @Test
    public void runCleanup_reportsFailureWhenTempOrWifiNotVerified() {
        PreShipCleaner.CommandRunner tempFail = cmd -> "CLEAN_TEMP_FAILED";
        PreShipCleaner.CleanupResult tempRes = PreShipCleaner.runCleanup(true, false, tempFail, null);
        assertFalse(tempRes.tempFilesCleaned);

        PreShipCleaner.CommandRunner emptyList = cmd -> "";
        PreShipCleaner.CleanupResult emptyWifiRes = PreShipCleaner.runCleanup(false, true, emptyList, null);
        assertFalse(emptyWifiRes.wifiCleaned);

        PreShipCleaner.CommandRunner wifiStillPresent = cmd -> {
            if (cmd.startsWith("cmd wifi list-networks")) {
                return "Network Id  SSID  Security type\n0  SGL_XUONG  wpa2-psk\n";
            }
            return "SGL_FORGET_REMOVED:0\n"
                    + "SGL_FORGET_ERR:1\n"
                    + "SGL_WIFI_AFTER_START\n"
                    + "Network Id  SSID  Security type\n0  SGL_XUONG  wpa2-psk\n"
                    + "SGL_WIFI_AFTER_END\n"
                    + "SGL_WIFI_DISABLED_OK\n";
        };
        PreShipCleaner.CleanupResult stillRes = PreShipCleaner.runCleanup(false, true, wifiStillPresent, null);
        assertFalse(stillRes.wifiCleaned);
    }

    @Test
    public void cleanupAndWatchdogCommands_targetScopedFilesAndVerifyProcess() {
        String tempCmd = PreShipCleaner.buildTempCleanupCommand();
        assertTrue(tempCmd.contains("/data/local/tmp/sgl_ics_code.txt"));
        assertTrue(tempCmd.contains("/data/local/tmp/ics_ui.xml"));
        assertTrue(tempCmd.contains("/data/local/tmp/ics_reg_ui.xml"));
        assertTrue(tempCmd.contains("CLEAN_TEMP_FAILED"));
        assertTrue(tempCmd.contains("00_AutoSetup*.apk"));
        assertTrue(tempCmd.contains("sgl_inst_*.apk"));
        assertFalse(tempCmd.contains("/sdcard/Download/*.apk"));

        String wdCmd = PreShipCleaner.buildStopWatchdogCommand();
        assertTrue(wdCmd.contains("/proc/$WPID/cmdline"));
        assertTrue(wdCmd.contains("sgl_agent_wd"));
        assertTrue(wdCmd.contains("AgentService"));
        assertTrue(wdCmd.contains("sleep 0.15"));
    }

    @Test
    public void shSingleQuoteEscape_escapesEverySingleQuote() {
        assertEquals("a'\\''b", PreShipCleaner.shSingleQuoteEscape("a'b"));
    }

    @Test
    public void detachedSelfUninstallCommand_quotesInnerShellAndValidatesPackage() {
        String cmdKeepSkipped = PreShipCleaner.buildDetachedSelfUninstallCommand(
                "com.sgl.autosetup",
                true
        );
        assertTrue(cmdKeepSkipped.startsWith("nohup sh -c '"));
        assertTrue(cmdKeepSkipped.endsWith("' >/dev/null 2>&1 &"));
        assertTrue(cmdKeepSkipped.contains("tr '\\''\\0'\\'' '\\'' '\\''"));
        assertTrue(cmdKeepSkipped.contains("pm uninstall com.sgl.autosetup"));
        assertFalse(cmdKeepSkipped.contains("CLEAN_TEMP_OK"));

        String cmdWithTemp = PreShipCleaner.buildDetachedSelfUninstallCommand(
                "com.sgl.autosetup",
                false
        );
        assertTrue(cmdWithTemp.contains("CLEAN_TEMP_OK"));
        assertTrue(cmdWithTemp.contains("pm uninstall com.sgl.autosetup"));

        // Ensure every single quote inside the outer '...' wrapper is properly escaped as '\''
        String inner = cmdWithTemp.substring("nohup sh -c '".length(), cmdWithTemp.length() - "' >/dev/null 2>&1 &".length());
        assertFalse("Unescaped single quote found in inner shell payload",
                inner.replace("'\\''", "").contains("'"));

        for (String badPkg : new String[]{null, "", " com.sgl.autosetup", "com.sgl; rm -rf /"}) {
            try {
                PreShipCleaner.buildDetachedSelfUninstallCommand(badPkg, false);
                throw new AssertionError("Expected IllegalArgumentException for: " + badPkg);
            } catch (IllegalArgumentException expected) {
                // expected
            }
        }
    }

    @Test
    public void legacyWifiCleanupCommand_usesPortableCaseAndChecksBothOutputs() {
        String cmd = PreShipCleaner.buildLegacyWifiCleanupCommand();
        assertFalse(cmd.contains("\\bFAIL\\b"));
        assertTrue(cmd.contains("wpa_cli -i wlan0 ping"));
        assertTrue(cmd.contains("svc wifi enable"));
        assertTrue(cmd.contains("WPA_PING_FAILED"));
        assertTrue(cmd.contains("SGL_LEGACY_LIST_START"));
        assertTrue(cmd.contains("settings get global wifi_on"));
        assertTrue(cmd.contains("WRC=$?"));
        assertTrue(cmd.contains("tr -d '\\r\\n'"));
        assertTrue(cmd.contains("if [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_RC=0; break ;; esac; fi;"));
        String disCmd = PreShipCleaner.buildDisableAndVerifyWifiCommand();
        assertTrue(disCmd.contains("WRC=$?"));
        assertTrue(disCmd.contains("tr -d '\\r\\n'"));
        assertTrue(disCmd.contains("if [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_OK=1; break ;; esac; fi;"));
        assertTrue(cmd.contains("tr 'A-Z' 'a-z'"));
        assertTrue(cmd.contains("FAIL_FLAG=0"));
        assertTrue(cmd.contains("case \" $LOW1 \" in *' fail '*) FAIL_FLAG=1 ;; esac"));
        assertTrue(cmd.contains("case \" $LOW2 \" in *' fail '*) FAIL_FLAG=1 ;; esac"));
        assertTrue(cmd.contains("wpa_cli -i wlan0 remove_network all"));
        assertTrue(cmd.contains("CLEAN_WIFI_LEGACY_OK"));
        assertTrue(cmd.contains("CLEAN_WIFI_LEGACY_FAIL"));
    }
}
