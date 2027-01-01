package com.sgl.autosetup;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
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
    private static final Pattern PACKAGE_NAME_PATTERN = Pattern.compile("^[a-zA-Z0-9_.]+$");
    private static final Pattern DUMPSYS_CONFIGURED_ID_LINE = Pattern.compile("^\\s*ID:\\s*(\\d+)\\b");

    static final class DumpsysWifiResult {
        final boolean parsed;
        final List<Integer> networkIds;

        DumpsysWifiResult(boolean parsed, List<Integer> networkIds) {
            this.parsed = parsed;
            this.networkIds = networkIds;
        }
    }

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
                + " /sdcard/Download/00_AutoSetup*.apk"
                + " /data/local/tmp/sgl_*.xml"
                + " /data/local/tmp/sgl_*.tmp"
                + " /data/local/tmp/ics_ui.xml"
                + " /data/local/tmp/ics_reg_ui.xml"
                + " /data/local/tmp/sgl_ics_code.txt"
                + " /data/local/tmp/probe.apk"
                + " /data/local/tmp/temp_install.apk"
                + " /data/local/tmp/sgl_task_install.apk"
                + " /data/local/tmp/sgl_inst_*.apk"
                + " 2>/dev/null; "
                + "if [ ! -e " + LOCAL_BACKUP_DIR + " ]"
                + " && [ ! -e " + Constants.LOCAL_TASK_DIR + " ]"
                + " && [ ! -e /data/local/tmp/ics_ui.xml ]"
                + " && [ ! -e /data/local/tmp/ics_reg_ui.xml ]"
                + " && [ ! -e /data/local/tmp/sgl_ics_code.txt ]"
                + " && [ ! -e /data/local/tmp/probe.apk ]"
                + " && [ ! -e /data/local/tmp/temp_install.apk ]"
                + " && [ ! -e /data/local/tmp/sgl_task_install.apk ]"
                + " && ! ls /sdcard/Download/00_AutoSetup*.apk /data/local/tmp/sgl_*.xml /data/local/tmp/sgl_*.tmp /data/local/tmp/sgl_inst_*.apk 2>/dev/null | grep -q ."
                + "; then echo CLEAN_TEMP_OK; else echo CLEAN_TEMP_FAILED; fi";
    }

    /**
     * Lệnh dừng watchdog chạy ngầm của AgentService để không còn tiến trình mồ côi sau khi gỡ app.
     * Xác minh WPID là số nguyên dương nguyên vẹn và đúng cmdline trước khi gửi kill, rồi poll ngắn.
     */
    public static String buildStopWatchdogCommand() {
        return "if [ -f " + WATCHDOG_PID_FILE + " ]; then "
                + "WPID=$(head -n 1 " + WATCHDOG_PID_FILE + " 2>/dev/null | tr -d ' \\r\\n\\t'); "
                + "case \"$WPID\" in ''|*[!0-9]*) WPID='' ;; esac; "
                + "if [ -n \"$WPID\" ] && kill -0 \"$WPID\" 2>/dev/null; then "
                + "CMDLINE=$(tr '\\0' ' ' < \"/proc/$WPID/cmdline\" 2>/dev/null || true); "
                + "case \"$CMDLINE\" in *sgl_agent_wd*|*AgentService*) kill \"$WPID\" 2>/dev/null || true ;; esac; "
                + "i=0; while [ $i -lt 5 ] && kill -0 \"$WPID\" 2>/dev/null; do sleep 0.15 2>/dev/null || sleep 1; i=$((i+1)); done; "
                + "fi; "
                + "if [ -z \"$WPID\" ] || ! kill -0 \"$WPID\" 2>/dev/null; then "
                + "rm -f " + WATCHDOG_PID_FILE + "; fi; "
                + "fi";
    }

    static String shSingleQuoteEscape(String value) {
        if (value == null) {
            throw new IllegalArgumentException("value == null");
        }
        return value.replace("'", "'\\''");
    }

    /**
     * Lệnh chạy nền tách khỏi tiến trình app để dừng watchdog, tùy chọn dọn file tạm,
     * quay về Home và tự gỡ package đã xác thực tên hợp lệ.
     */
    public static String buildDetachedSelfUninstallCommand(String packageName, boolean skipTempCleanup) {
        if (packageName == null
                || packageName.trim().isEmpty()
                || !PACKAGE_NAME_PATTERN.matcher(packageName).matches()) {
            throw new IllegalArgumentException("Invalid package name");
        }
        String inner = buildStopWatchdogCommand()
                + (skipTempCleanup ? "" : ("; " + buildTempCleanupCommand()))
                + "; input keyevent 3"
                + "; (sleep 0.3 2>/dev/null || sleep 1)"
                + "; pm uninstall " + packageName;
        return "nohup sh -c '" + shSingleQuoteEscape(inner) + "' >/dev/null 2>&1 &";
    }

    /**
     * Tắt Wi-Fi qua `svc wifi disable` và xác minh chặt mã thoát + giá trị `settings get global wifi_on` thuộc {0, 3}
     * (0 = WIFI_DISABLED, 3 = WIFI_DISABLED_AIRPLANE_ON; giữ khoảng trắng nội bộ và từ chối lỗi/rỗng/null/1/2).
     */
    static String buildDisableAndVerifyWifiCommand() {
        return "DIS_OK=0; "
                + "if svc wifi disable 2>&1; then "
                + "  RAW_W=$(settings get global wifi_on 2>/dev/null); WRC=$?; "
                + "  WIFI_ON=$(printf '%s' \"$RAW_W\" | tr -d '\\r\\n'); "
                + "  i=0; while [ $i -lt 5 ]; do "
                + "    if [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_OK=1; break ;; esac; fi; "
                + "    sleep 0.2 2>/dev/null || sleep 1; i=$((i+1)); "
                + "    RAW_W=$(settings get global wifi_on 2>/dev/null); WRC=$?; "
                + "    WIFI_ON=$(printf '%s' \"$RAW_W\" | tr -d '\\r\\n'); "
                + "  done; "
                + "  if [ \"$DIS_OK\" -ne 1 ] && [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_OK=1 ;; esac; fi; "
                + "fi; "
                + "if [ \"$DIS_OK\" -eq 1 ]; then echo SGL_WIFI_DISABLED_OK; else echo SGL_WIFI_DISABLED_FAIL; fi";
    }

    /**
     * Lệnh dự phòng xóa cấu hình Wi-Fi cho Android 6-7:
     * - Nếu wpa_supplicant đang tắt (Wi-Fi đã tắt sẵn), bật tạm Wi-Fi và poll ping ngắn.
     * - Gỡ toàn bộ mạng đã lưu, lưu cấu hình, xác minh bằng `list_networks`, rồi tắt và xác minh Wi-Fi đã tắt.
     */
    static String buildLegacyWifiCleanupCommand() {
        return "ENABLED_TEMP=0; PING_OK=0; "
                + "if wpa_cli -i wlan0 ping 2>&1 | grep -q 'PONG'; then PING_OK=1; "
                + "else "
                + "  if svc wifi enable 2>&1; then ENABLED_TEMP=1; fi; "
                + "  p=0; while [ $p -lt 12 ]; do "
                + "    if wpa_cli -i wlan0 ping 2>&1 | grep -q 'PONG'; then PING_OK=1; break; fi; "
                + "    sleep 0.5 2>/dev/null || sleep 1; p=$((p+1)); "
                + "  done; "
                + "fi; "
                + "if [ \"$PING_OK\" -ne 1 ]; then "
                + "  if [ \"$ENABLED_TEMP\" -eq 1 ]; then svc wifi disable >/dev/null 2>&1 || true; fi; "
                + "  echo 'CLEAN_WIFI_LEGACY_FAIL:WPA_PING_FAILED'; exit 0; "
                + "fi; "
                + "OUT1=$(wpa_cli -i wlan0 remove_network all 2>&1); RC1=$?; "
                + "OUT2=$(wpa_cli -i wlan0 save_config 2>&1); RC2=$?; "
                + "FAIL_FLAG=0; "
                + "LOW1=$(printf '%s' \"$OUT1\" | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9' ' '); "
                + "LOW2=$(printf '%s' \"$OUT2\" | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9' ' '); "
                + "case \" $LOW1 \" in *' fail '*) FAIL_FLAG=1 ;; esac; "
                + "case \" $LOW2 \" in *' fail '*) FAIL_FLAG=1 ;; esac; "
                + "echo \"SGL_LEGACY_LIST_START\"; "
                + "wpa_cli -i wlan0 list_networks 2>&1; LRC=$?; "
                + "echo \"SGL_LEGACY_LIST_END\"; "
                + "DIS_RC=1; "
                + "if svc wifi disable 2>&1; then "
                + "  RAW_W=$(settings get global wifi_on 2>/dev/null); WRC=$?; "
                + "  WIFI_ON=$(printf '%s' \"$RAW_W\" | tr -d '\\r\\n'); "
                + "  d=0; while [ $d -lt 5 ]; do "
                + "    if [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_RC=0; break ;; esac; fi; "
                + "    sleep 0.2 2>/dev/null || sleep 1; d=$((d+1)); "
                + "    RAW_W=$(settings get global wifi_on 2>/dev/null); WRC=$?; "
                + "    WIFI_ON=$(printf '%s' \"$RAW_W\" | tr -d '\\r\\n'); "
                + "  done; "
                + "  if [ \"$DIS_RC\" -ne 0 ] && [ \"$WRC\" -eq 0 ]; then case \"$WIFI_ON\" in 0|3) DIS_RC=0 ;; esac; fi; "
                + "fi; "
                + "if [ \"$RC1\" -eq 0 ] && [ \"$RC2\" -eq 0 ] "
                + "&& [ \"$FAIL_FLAG\" -eq 0 ] "
                + "&& [ \"$LRC\" -eq 0 ] "
                + "&& [ \"$DIS_RC\" -eq 0 ]; then "
                + "echo CLEAN_WIFI_LEGACY_OK; "
                + "else "
                + "echo \"CLEAN_WIFI_LEGACY_FAIL:$OUT1|$OUT2|lrc=$LRC|dis=$DIS_RC\"; "
                + "fi";
    }

    static boolean isCmdWifiUnsupported(String out) {
        if (out == null || out.trim().isEmpty()) {
            return false;
        }
        String lower = out.toLowerCase(Locale.ROOT);
        return lower.contains("unknown command")
                || lower.contains("no shell command implementation")
                || lower.contains("bad wifi command")
                || lower.contains("inaccessible or not found")
                || lower.contains("can't find service");
    }

    static int parseSdkInt(String raw) {
        if (raw == null) {
            return 0;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) {
            return 0;
        }
        try {
            return Integer.parseInt(trimmed);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    static DumpsysWifiResult parseDumpsysWifiConfiguredNetworks(String dumpsysOut) {
        if (dumpsysOut == null || dumpsysOut.trim().isEmpty()) {
            return new DumpsysWifiResult(false, new ArrayList<>());
        }
        String[] lines = dumpsysOut.split("\\r?\\n");
        boolean inSection = false;
        boolean foundBegin = false;
        boolean foundEnd = false;
        List<Integer> ids = new ArrayList<>();
        for (String line : lines) {
            String lower = line.toLowerCase(Locale.ROOT);
            if (!inSection) {
                if (lower.contains("wificonfigmanager - configured networks begin")) {
                    inSection = true;
                    foundBegin = true;
                }
                continue;
            }
            if (lower.contains("wificonfigmanager - configured networks end")) {
                foundEnd = true;
                break;
            }
            if (lower.contains("securityexception") || lower.contains("permission denied")) {
                return new DumpsysWifiResult(false, new ArrayList<>());
            }
            Matcher m = DUMPSYS_CONFIGURED_ID_LINE.matcher(line);
            if (m.find()) {
                try {
                    int id = Integer.parseInt(m.group(1));
                    if (!ids.contains(id)) {
                        ids.add(id);
                    }
                } catch (NumberFormatException ignored) {
                }
            }
        }
        if (!foundBegin || !foundEnd) {
            return new DumpsysWifiResult(false, new ArrayList<>());
        }
        return new DumpsysWifiResult(true, ids);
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

    private static boolean isWifiListError(String out) {
        if (out == null || out.trim().isEmpty()) {
            return true;
        }
        String lower = out.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("network id") || lower.contains("no networks")) {
            return false;
        }
        if (lower.contains("permission denied")
                || lower.contains("securityexception")
                || lower.contains("exception")
                || lower.contains("error")
                || lower.contains("failed")
                || lower.contains("unknown command")
                || lower.contains("inaccessible or not found")
                || lower.contains("can't find service")) {
            return true;
        }
        return parseSavedWifiNetworkIds(out).isEmpty();
    }

    private static String extractBetweenMarkers(String text, String startMarker, String endMarker) {
        if (text == null) return "";
        int s = text.indexOf(startMarker);
        if (s < 0) return "";
        int contentStart = s + startMarker.length();
        int e = text.indexOf(endMarker, contentStart);
        if (e < 0) return "";
        return text.substring(contentStart, e).trim();
    }

    /**
     * Thực thi quy trình Chốt xuất kho theo các tùy chọn kỹ thuật viên đã chọn.
     * Gom các lệnh forget-network + re-list xác minh + tắt Wi-Fi vào 1 lần gọi `su` duy nhất,
     * và luôn đọc lại danh sách mạng TRƯỚC khi chạy `svc wifi disable`.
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
            result.tempFilesCleaned = out.contains("CLEAN_TEMP_OK") && !out.contains("CLEAN_TEMP_FAILED");
            if (result.tempFilesCleaned) {
                emit(logger, "✔ Đã xác minh xóa sạch file tạm QA của SGL Agent.");
            } else {
                emit(logger, "⚠ Dọn file tạm chưa xác minh thành công: " + out);
            }
        }

        if (forgetWifi) {
            emit(logger, ">>> [2] Đang xóa các mạng Wi-Fi nội bộ xưởng đã lưu...");
            String listOut = safeRun(runner, "cmd wifi list-networks 2>&1");
            boolean cmdWifiUnsupported = isCmdWifiUnsupported(listOut);

            if (!cmdWifiUnsupported) {
                if (isWifiListError(listOut)) {
                    result.wifiCleaned = false;
                    emit(logger, "⚠ Không đọc được danh sách Wi-Fi để xác minh xóa: " + listOut);
                } else {
                    List<Integer> ids = parseSavedWifiNetworkIds(listOut);
                    if (ids.isEmpty()) {
                        String disableOut = safeRun(runner, buildDisableAndVerifyWifiCommand());
                        result.wifiNetworksRemoved = 0;
                        result.wifiCleaned = disableOut.contains("SGL_WIFI_DISABLED_OK");
                        if (result.wifiCleaned) {
                            emit(logger, "✔ Không có mạng Wi-Fi nào đang lưu và đã xác minh tắt Wi-Fi trên Box.");
                        } else {
                            emit(logger, "⚠ Chưa xác minh tắt được Wi-Fi trên Box: " + disableOut);
                        }
                    } else {
                        StringBuilder idList = new StringBuilder();
                        for (int i = 0; i < ids.size(); i++) {
                            if (i > 0) idList.append(' ');
                            idList.append(ids.get(i));
                        }
                        String batchCmd = "REMOVED=0; FORGET_ERR=0; "
                                + "for wid in " + idList + "; do "
                                + "  FOUT=$(cmd wifi forget-network \"$wid\" 2>&1); "
                                + "  FRC=$?; "
                                + "  if [ \"$FRC\" -ne 0 ] || echo \"$FOUT\" | grep -qiE 'failed|error|exception'; then "
                                + "    FORGET_ERR=1; echo \"SGL_FORGET_FAIL:$wid:$FOUT\"; "
                                + "  else REMOVED=$((REMOVED+1)); fi; "
                                + "done; "
                                + "echo \"SGL_FORGET_REMOVED:$REMOVED\"; "
                                + "echo \"SGL_FORGET_ERR:$FORGET_ERR\"; "
                                + "echo \"SGL_WIFI_AFTER_START\"; "
                                + "cmd wifi list-networks 2>&1; "
                                + "echo \"SGL_WIFI_AFTER_END\"; "
                                + buildDisableAndVerifyWifiCommand();
                        String batchOut = safeRun(runner, batchCmd);

                        int removed = 0;
                        Matcher rmMatcher = Pattern.compile("SGL_FORGET_REMOVED:(\\d+)").matcher(batchOut);
                        if (rmMatcher.find()) {
                            try { removed = Integer.parseInt(rmMatcher.group(1)); } catch (NumberFormatException ignored) {}
                        }
                        boolean forgetOk = batchOut.contains("SGL_FORGET_ERR:0");
                        boolean disableOk = batchOut.contains("SGL_WIFI_DISABLED_OK");
                        String afterBlock = extractBetweenMarkers(batchOut, "SGL_WIFI_AFTER_START", "SGL_WIFI_AFTER_END");
                        List<Integer> remaining = isWifiListError(afterBlock) ? null : parseSavedWifiNetworkIds(afterBlock);

                        result.wifiNetworksRemoved = removed;
                        result.wifiCleaned = forgetOk && disableOk && remaining != null && remaining.isEmpty();
                        if (result.wifiCleaned) {
                            emit(logger, "✔ Đã xác minh quên " + removed + " mạng Wi-Fi đã lưu và tắt Wi-Fi trên Box.");
                        } else {
                            emit(logger, "⚠ Chưa xác minh xóa sạch Wi-Fi (forgetOk=" + forgetOk
                                    + ", disableOk=" + disableOk
                                    + ", còn lại=" + (remaining == null ? "không đọc được" : remaining.toString()) + ").");
                        }
                    }
                }
            } else {
                int sdk = parseSdkInt(safeRun(runner, "getprop ro.build.version.sdk 2>/dev/null"));
                if (sdk >= 26) {
                    // Android 8-10: dùng framework (`dumpsys wifi` + `cmd wifi forget-network` nếu có), KHÔNG sửa XML trực tiếp
                    String helpOut = safeRun(runner, "cmd wifi help 2>&1");
                    boolean supportsForget = helpOut.toLowerCase(Locale.ROOT).contains("forget-network");
                    String dumpsysOut = safeRun(runner, "dumpsys wifi 2>&1");
                    DumpsysWifiResult parsed = parseDumpsysWifiConfiguredNetworks(dumpsysOut);
                    if (!parsed.parsed) {
                        result.wifiCleaned = false;
                        emit(logger, "⚠ Android " + sdk + " không đọc được danh sách Wi-Fi xác minh từ `dumpsys wifi` -> giữ lại app để kiểm tra thủ công.");
                    } else if (parsed.networkIds.isEmpty()) {
                        String disableOut = safeRun(runner, buildDisableAndVerifyWifiCommand());
                        result.wifiNetworksRemoved = 0;
                        result.wifiCleaned = disableOut.contains("SGL_WIFI_DISABLED_OK");
                        if (result.wifiCleaned) {
                            emit(logger, "✔ Android " + sdk + ": xác minh không có mạng Wi-Fi đã lưu và đã tắt Wi-Fi.");
                        } else {
                            emit(logger, "⚠ Android " + sdk + ": chưa xác minh tắt được Wi-Fi: " + disableOut);
                        }
                    } else if (supportsForget) {
                        StringBuilder idList = new StringBuilder();
                        for (int i = 0; i < parsed.networkIds.size(); i++) {
                            if (i > 0) idList.append(' ');
                            idList.append(parsed.networkIds.get(i));
                        }
                        String batchCmd = "REMOVED=0; FORGET_ERR=0; "
                                + "for wid in " + idList + "; do "
                                + "  FOUT=$(cmd wifi forget-network \"$wid\" 2>&1); "
                                + "  FRC=$?; "
                                + "  if [ \"$FRC\" -ne 0 ] || echo \"$FOUT\" | grep -qiE 'failed|error|exception'; then "
                                + "    FORGET_ERR=1; echo \"SGL_FORGET_FAIL:$wid:$FOUT\"; "
                                + "  else REMOVED=$((REMOVED+1)); fi; "
                                + "done; "
                                + "echo \"SGL_FORGET_REMOVED:$REMOVED\"; "
                                + "echo \"SGL_FORGET_ERR:$FORGET_ERR\"; "
                                + "echo \"SGL_WIFI_AFTER_START\"; "
                                + "dumpsys wifi 2>&1; "
                                + "echo \"SGL_WIFI_AFTER_END\"; "
                                + buildDisableAndVerifyWifiCommand();
                        String batchOut = safeRun(runner, batchCmd);

                        int removed = 0;
                        Matcher rmMatcher = Pattern.compile("SGL_FORGET_REMOVED:(\\d+)").matcher(batchOut);
                        if (rmMatcher.find()) {
                            try { removed = Integer.parseInt(rmMatcher.group(1)); } catch (NumberFormatException ignored) {}
                        }
                        boolean forgetOk = batchOut.contains("SGL_FORGET_ERR:0");
                        boolean disableOk = batchOut.contains("SGL_WIFI_DISABLED_OK");
                        String afterBlock = extractBetweenMarkers(batchOut, "SGL_WIFI_AFTER_START", "SGL_WIFI_AFTER_END");
                        DumpsysWifiResult afterParsed = parseDumpsysWifiConfiguredNetworks(afterBlock);

                        result.wifiNetworksRemoved = removed;
                        result.wifiCleaned = forgetOk && disableOk && afterParsed.parsed && afterParsed.networkIds.isEmpty();
                        if (result.wifiCleaned) {
                            emit(logger, "✔ Android " + sdk + ": đã xác minh quên " + removed + " mạng Wi-Fi đã lưu và tắt Wi-Fi.");
                        } else {
                            emit(logger, "⚠ Android " + sdk + ": chưa xác minh xóa sạch Wi-Fi (forgetOk=" + forgetOk
                                    + ", disableOk=" + disableOk
                                    + ", còn lại=" + (!afterParsed.parsed ? "không đọc được" : afterParsed.networkIds.toString()) + ").");
                        }
                    } else {
                        safeRun(runner, "svc wifi disable 2>&1");
                        result.wifiCleaned = false;
                        emit(logger, "⚠ Android " + sdk + " còn " + parsed.networkIds.size()
                                + " mạng Wi-Fi đã lưu nhưng hệ điều hành không hỗ trợ `cmd wifi forget-network`. "
                                + "Đã tắt Wi-Fi tạm; vui lòng vào Cài đặt Wi-Fi quên thủ công rồi chạy lại!");
                    }
                } else {
                    // Dự phòng cho Android 6-7 (wpa_cli)
                    String legacyOut = safeRun(runner, buildLegacyWifiCleanupCommand());
                    String afterLegacy = extractBetweenMarkers(legacyOut, "SGL_LEGACY_LIST_START", "SGL_LEGACY_LIST_END");
                    List<Integer> remainingLegacy = isWifiListError(afterLegacy) ? null : parseSavedWifiNetworkIds(afterLegacy);
                    result.wifiCleaned = legacyOut.contains("CLEAN_WIFI_LEGACY_OK")
                            && !legacyOut.contains("CLEAN_WIFI_LEGACY_FAIL")
                            && remainingLegacy != null
                            && remainingLegacy.isEmpty();
                    if (result.wifiCleaned) {
                        emit(logger, "✔ Đã xác minh xóa sạch cấu hình Wi-Fi cũ (Android 6-7) và tắt Wi-Fi.");
                    } else {
                        emit(logger, "⚠ Xóa Wi-Fi chế độ tương thích Android thấp chưa xác minh thành công (còn lại="
                                + (remainingLegacy == null ? "không đọc được" : remainingLegacy.toString())
                                + "): " + legacyOut);
                    }
                }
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
