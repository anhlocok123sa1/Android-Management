package com.sgl.autosetup;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.assertEquals;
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
                return "Network Id  SSID  Security type\n0  SGL_XUONG  wpa2-psk\n2  QA_LAN  open\n";
            }
            return "Forget successful";
        };

        PreShipCleaner.CleanupResult res = PreShipCleaner.runCleanup(true, true, fakeRunner, null);

        assertTrue(res.tempFilesCleaned);
        assertTrue(res.wifiCleaned);
        assertEquals(2, res.wifiNetworksRemoved);
        assertTrue(executed.stream().anyMatch(c -> c.contains("cmd wifi forget-network 0")));
        assertTrue(executed.stream().anyMatch(c -> c.contains("cmd wifi forget-network 2")));
        assertTrue(executed.stream().anyMatch(c -> c.contains("svc wifi disable")));
    }

    @Test
    public void runCleanup_fallsBackOnLegacyAndroidWifi() {
        List<String> executed = new ArrayList<>();
        PreShipCleaner.CommandRunner fakeRunner = cmd -> {
            executed.add(cmd);
            if (cmd.startsWith("cmd wifi list-networks")) {
                return "Unknown command: list-networks";
            }
            return "";
        };

        PreShipCleaner.CleanupResult res = PreShipCleaner.runCleanup(false, true, fakeRunner, null);

        assertTrue(res.wifiCleaned);
        assertTrue(executed.stream().anyMatch(c -> c.contains("wpa_cli -i wlan0 remove_network all")));
    }
}
