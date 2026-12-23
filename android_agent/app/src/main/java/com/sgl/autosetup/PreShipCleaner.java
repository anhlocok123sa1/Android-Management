package com.sgl.autosetup;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Bộ công cụ "Chốt xuất kho" (Pre-Ship Sanitize) dành cho quy trình QA Box:
 * - Dọn file APK tạm & rác QA trong bộ nhớ Box (giữ nguyên dữ liệu app phát thanh & AnyDesk).
 * - Quên toàn bộ mạng Wi-Fi nội bộ xưởng đã lưu trên Box.
 * - Dừng tiến trình watchdog nền trước khi gỡ 00_AutoSetup.
 */
public class PreShipCleaner {

    public static final String LOCAL_BACKUP_DIR = "/sdcard/SGL_Backup_Apks";
    public static final String WATCHDOG_PID_FILE = "/data/local/tmp/sgl_agent_wd.pid";

    private static final Pattern WIFI_NETWORK_ID_LINE = Pattern.compile("^\\s*(\\d+)\\s+\\S+.*$");

    public interface CommandRunner {
        String run(String rootCmd);
    }

    public interface LogSink {
        void log(String message);
    }

    public static class CleanupResult {
        public boolean tempFilesCleaned;
        public boolean wifiCleaned;
        public int wifiNetworksRemoved;
    }

    /**
     * Lệnh root dọn các thư mục tạm QA và file APK dư thừa trên Box.
     */
    public static String buildTempCleanupCommand() {
        return "rm -rf " + LOCAL_BACKUP_DIR
                + " " + Constants.LOCAL_TASK_DIR
                + " /sdcard/Download/*.apk"
                + " /data/local/tmp/*.apk"
                + " /data/local/tmp/sgl_*.xml"
                + " /data/local/tmp/sgl_*.tmp"
                + " 2>/dev/null; echo CLEAN_TEMP_OK";
    }

    /**
     * Lệnh dừng watchdog chạy ngầm của AgentService để không còn tiến trình mồ côi sau khi gỡ app.
     */
    public static String buildStopWatchdogCommand() {
        return "if [ -f " + WATCHDOG_PID_FILE + " ]; then "
                + "kill $(cat " + WATCHDOG_PID_FILE + " 2>/dev/null) 2>/dev/null; "
                + "rm -f " + WATCHDOG_PID_FILE + "; fi";
    }

    /**
     * Phân tích danh sách Network ID từ output của lệnh `cmd wifi list-networks`.
     * Ví dụ:
     *   Network Id      SSID                         Security type
     *   0               SGL_XUONG                    wpa2-psk
     *   1               Test_5G                      wpa2-psk
     */
    public static List<Integer> parseSavedWifiNetworkIds(String listNetworksOutput) {
        List<Integer> ids = new ArrayList<>();
        if (listNetworksOutput == null || listNetworksOutput.trim().isEmpty()) {
            return ids;
        }
        String[] lines = listNetworksOutput.split("\\r?\\n");
        for (String line : lines) {
            Matcher m = WIFI_NETWORK_ID_LINE.matcher(line);
            if (m.matches()) {
                try {
                    int id = Integer.parseInt(m.group(1));
                    if (!ids.contains(id)) {
                        ids.add(id);
                    }
                } catch (NumberFormatException ignored) {
                }
            }
        }
        return ids;
    }

    /**
     * Thực thi quy trình Chốt xuất kho theo các tùy chọn kỹ thuật viên đã chọn.
     */
    public static CleanupResult runCleanup(
            boolean cleanTempFiles,
            boolean forgetWifi,
            CommandRunner runner,
            LogSink logger
    ) {
        CleanupResult result = new CleanupResult();

        if (cleanTempFiles) {
            emit(logger, ">>> [1] Đang dọn file APK tạm & rác QA...");
            String out = safeRun(runner, buildTempCleanupCommand());
            result.tempFilesCleaned = out.contains("CLEAN_TEMP_OK");
            if (result.tempFilesCleaned) {
                emit(logger, "✔ Đã xóa sạch /sdcard/SGL_Backup_Apks, /sdcard/SGL_Tasks và APK tạm.");
            } else {
                emit(logger, "⚠ Dọn file tạm chưa trả về xác nhận chuẩn: " + out);
            }
        }

        if (forgetWifi) {
            emit(logger, ">>> [2] Đang xóa các mạng Wi-Fi nội bộ xưởng đã lưu...");
            String listOut = safeRun(runner, "cmd wifi list-networks 2>&1");
            boolean cmdWifiUnsupported = listOut.contains("Unknown command")
                    || listOut.contains("inaccessible or not found")
                    || listOut.contains("Can't find service");

            if (!cmdWifiUnsupported) {
                List<Integer> ids = parseSavedWifiNetworkIds(listOut);
                int removed = 0;
                for (int id : ids) {
                    safeRun(runner, "cmd wifi forget-network " + id + " 2>&1");
                    removed++;
                }
                safeRun(runner, "svc wifi disable 2>/dev/null");
                result.wifiNetworksRemoved = removed;
                result.wifiCleaned = true;
                if (removed > 0) {
                    emit(logger, "✔ Đã quên " + removed + " mạng Wi-Fi đã lưu và tắt Wi-Fi trên Box.");
                } else {
                    emit(logger, "✔ Không có mạng Wi-Fi nào đang lưu và đã tắt Wi-Fi trên Box.");
                }
            } else {
                // Dự phòng cho Android cũ (Android 6-9 chưa hỗ trợ `cmd wifi list-networks`)
                safeRun(runner, "wpa_cli -i wlan0 remove_network all 2>/dev/null; "
                        + "wpa_cli -i wlan0 save_config 2>/dev/null; "
                        + "svc wifi disable 2>/dev/null");
                result.wifiCleaned = true;
                emit(logger, "✔ Đã xóa cấu hình Wi-Fi cũ (chế độ tương thích Android thấp) và tắt Wi-Fi.");
            }
        }

        return result;
    }

    private static String safeRun(CommandRunner runner, String cmd) {
        if (runner == null) return "";
        String out = runner.run(cmd);
        return out == null ? "" : out;
    }

    private static void emit(LogSink logger, String msg) {
        if (logger != null) {
            logger.log(msg);
        }
    }
}
