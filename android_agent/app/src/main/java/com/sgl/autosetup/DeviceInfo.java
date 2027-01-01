package com.sgl.autosetup;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Environment;
import android.os.StatFs;
import android.util.Log;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.FileReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class DeviceInfo {

    private static final String PREFS_NAME = "sgl_agent_prefs";
    private static final String KEY_CACHED_ICS_CODE = "cached_ics_code";
    private static final String KEY_LAST_SYNC_SIG = "last_sync_sig";
    private static final String KEY_LAST_SYNC_TIME = "last_sync_time";
    private static final String ICS_BACKUP_DIR = "/sdcard/SGL_Backup_Apks";
    private static final String ICS_BACKUP_FILE = "/sdcard/SGL_Backup_Apks/ics_code.txt";
    private static final String ICS_TMP_FILE = "/data/local/tmp/sgl_ics_code.txt";

    private static final Pattern COLON_MAC_PATTERN = Pattern.compile("^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$");
    private static final Pattern HEX_ID_PATTERN = Pattern.compile("^[0-9a-fA-F]{12,24}$");
    private static final Pattern HEX_LETTER_PATTERN = Pattern.compile("^(?=.*[a-fA-F])[0-9a-fA-F]{12,24}$");
    private static final Pattern HEX_16_WITH_LETTER_PATTERN = Pattern.compile("^(?=.*[a-fA-F])[0-9a-fA-F]{16}$");
    private static final Pattern XML_NODE_PATTERN = Pattern.compile("<node\\b[^>]*>");
    private static final Pattern XML_ATTR_CLASS = Pattern.compile("class=\"([^\"]*)\"");
    private static final Pattern XML_ATTR_DESC = Pattern.compile("content-desc=\"([^\"]*)\"");
    private static final Pattern XML_ATTR_TEXT = Pattern.compile("text=\"([^\"]*)\"");

    private static final Pattern SAFE_TMP_XML_PATH_PATTERN = Pattern.compile("^/data/local/tmp/[a-zA-Z0-9._-]+\\.xml$");
    private static final Pattern SAFE_PACKAGE_PATTERN = Pattern.compile("^[a-zA-Z0-9_.]+$");
    private static final Pattern STRICT_MAC_12_PATTERN = Pattern.compile("^[0-9A-F]{12}$");
    private static final int MAX_ROOT_OUTPUT_CHARS = 2 * 1024 * 1024;
    private static final long DEFAULT_ROOT_TIMEOUT_MS = 10_000L;

    public static final class RootExecResult {
        public final String output;
        public final int exitCode;
        public final boolean timedOut;

        public RootExecResult(String output, int exitCode, boolean timedOut) {
            this.output = output != null ? output : "";
            this.exitCode = exitCode;
            this.timedOut = timedOut;
        }
    }

    static String buildRootShellScript(String command, String marker) {
        String safeCmd = command != null ? command : "";
        String safeMarker = (marker != null && !marker.isEmpty())
                ? marker
                : ("EOF_SGL_DEV_" + UUID.randomUUID().toString().replace("-", ""));
        return "if command -v nsenter >/dev/null 2>&1 && nsenter -t 1 -m -- /system/bin/sh -c 'true' >/dev/null 2>&1; then\n"
                + "  nsenter -t 1 -m -- /system/bin/sh << '" + safeMarker + "'\n"
                + safeCmd + "\n"
                + safeMarker + "\n"
                + "else\n"
                + "  /system/bin/sh << '" + safeMarker + "'\n"
                + safeCmd + "\n"
                + safeMarker + "\n"
                + "fi\n"
                + "SGL_RC=$?\n"
                + "exit $SGL_RC\n";
    }

    static boolean waitForProcess(Process process, long timeoutMs) {
        if (process == null) return true;
        long deadlineNs = System.nanoTime() + Math.max(0L, timeoutMs) * 1_000_000L;
        while (true) {
            try {
                process.exitValue();
                return true;
            } catch (IllegalThreadStateException running) {
                long remainingNs = deadlineNs - System.nanoTime();
                if (remainingNs <= 0L) {
                    return false;
                }
                long sleepMs = Math.min(25L, Math.max(1L, remainingNs / 1_000_000L));
                try {
                    Thread.sleep(sleepMs);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
    }

    public static RootExecResult runRootCommandDetailed(String command, long timeoutMs) {
        StringBuffer output = new StringBuffer();
        Process process = null;
        Thread readerThread = null;
        boolean timedOut = false;
        int exitCode = -1;
        String marker = "EOF_SGL_DEV_" + UUID.randomUUID().toString().replace("-", "");
        try {
            process = new ProcessBuilder("su").redirectErrorStream(true).start();
            final String script = buildRootShellScript(command, marker);
            try (OutputStream os = process.getOutputStream()) {
                os.write(script.getBytes(StandardCharsets.UTF_8));
                os.flush();
            }

            final Process procRef = process;
            readerThread = new Thread(() -> {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(procRef.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        if (output.length() < MAX_ROOT_OUTPUT_CHARS) {
                            output.append(line).append("\n");
                        }
                    }
                } catch (Exception ignored) {}
            }, "SGL-RootRead-Dev");
            readerThread.start();

            boolean finished = waitForProcess(process, timeoutMs);
            if (!finished) {
                timedOut = true;
                try { process.destroy(); } catch (Exception ignored) {}
                try {
                    InputStream is = process.getInputStream();
                    if (is != null) is.close();
                } catch (Exception ignored) {}
            } else {
                try {
                    exitCode = process.exitValue();
                } catch (Exception ignored) {}
            }
            if (readerThread != null) {
                readerThread.join(1000L);
            }
        } catch (Exception ignored) {
        } finally {
            if (process != null) {
                try { process.destroy(); } catch (Exception ignored) {}
            }
        }
        return new RootExecResult(output.toString().trim(), exitCode, timedOut);
    }

    public static String runRootCommand(String command) {
        return runRootCommandDetailed(command, DEFAULT_ROOT_TIMEOUT_MS).output;
    }

    static String normalizeStrictMac12(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace(":", "").replace("-", "").toUpperCase(Locale.ROOT);
        if (!STRICT_MAC_12_PATTERN.matcher(cleaned).matches()) {
            return "";
        }
        if ("000000000000".equals(cleaned)
                || "020000000000".equals(cleaned)
                || "FFFFFFFFFFFF".equals(cleaned)) {
            return "";
        }
        return cleaned;
    }

    public static String getMac() {
        // Thử eth0 trước, fallback wlan0, eth1
        String[] ifaces = {"eth0", "wlan0", "eth1"};
        for (String iface : ifaces) {
            try (BufferedReader br = new BufferedReader(new FileReader("/sys/class/net/" + iface + "/address"))) {
                String normalized = normalizeStrictMac12(br.readLine());
                if (!normalized.isEmpty()) {
                    return normalized;
                }
            } catch (Exception ignored) {}
        }
        // Fallback bằng quyền Root nếu Android chặn đọc /sys/class/net (đọc cả 3 interface để tránh eth0 placeholder che wlan0)
        String rootMac = runRootCommand("cat /sys/class/net/eth0/address 2>/dev/null; cat /sys/class/net/wlan0/address 2>/dev/null; cat /sys/class/net/eth1/address 2>/dev/null");
        if (rootMac != null && !rootMac.isEmpty()) {
            for (String line : rootMac.split("\\r?\\n")) {
                String normalizedRootMac = normalizeStrictMac12(line);
                if (!normalizedRootMac.isEmpty()) {
                    return normalizedRootMac;
                }
            }
        }
        // Fallback: NetworkInterface (ưu tiên eth0, wlan0, eth1 trước rồi mới các interface vật lý khác)
        try {
            List<NetworkInterface> interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            for (String preferred : ifaces) {
                for (NetworkInterface ni : interfaces) {
                    if (!preferred.equalsIgnoreCase(ni.getName())) continue;
                    String macStr = extractHardwareMac12(ni);
                    if (!macStr.isEmpty()) return macStr;
                }
            }
            for (NetworkInterface ni : interfaces) {
                String name = ni.getName() != null ? ni.getName().toLowerCase(Locale.ROOT) : "";
                if (ni.isLoopback() || name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("lo")) {
                    continue;
                }
                String macStr = extractHardwareMac12(ni);
                if (!macStr.isEmpty()) return macStr;
            }
        } catch (Exception ignored) {}
        return "UNKNOWN";
    }

    private static String extractHardwareMac12(NetworkInterface ni) {
        try {
            byte[] mac = ni.getHardwareAddress();
            if (mac != null && mac.length == 6) {
                StringBuilder sb = new StringBuilder(12);
                for (byte b : mac) {
                    sb.append(String.format(Locale.US, "%02X", b));
                }
                return normalizeStrictMac12(sb.toString());
            }
        } catch (Exception ignored) {}
        return "";
    }

    public static String getAnydeskId() {
        String cmd =
                "for base in " +
                        "  /data_mirror/data_de/null/0/com.anydesk.anydeskandroid " +
                        "  /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid " +
                        "  /data/user_de/0/com.anydesk.anydeskandroid " +
                        "  /data/user/0/com.anydesk.anydeskandroid " +
                        "  /data/data/com.anydesk.anydeskandroid; do " +
                        "  for f in \"$base/files/.anydesk/system.conf\" \"$base/files/.anydesk/service.conf\" \"$base/files/.anydesk/user.conf\" \"$base/files/system.conf\" \"$base/files/service.conf\"; do " +
                        "    if [ -f \"$f\" ]; then " +
                        "      grep 'ad.anynet.id=' \"$f\" 2>/dev/null | head -n 1 ; " +
                        "    fi; " +
                        "  done; " +
                        "done 2>/dev/null";
        String raw = runRootCommand(cmd);
        if (raw != null && !raw.isEmpty()) {
            Matcher m = Pattern.compile("ad\\.anynet\\.id=\\s*(\\d{7,12})").matcher(raw);
            if (m.find()) {
                return m.group(1);
            }
            Matcher m2 = Pattern.compile("\\b(\\d{8,11})\\b").matcher(raw);
            if (m2.find()) {
                return m2.group(1);
            }
        }
        return "";
    }

    /**
     * Tự động phát hiện phần mềm phát thanh đang cài và sử dụng trên Box cũ / mới.
     */
    public static String detectInstalledSoftware(Context context) {
        try {
            PackageManager pm = context.getPackageManager();
            // 1. Kiểm tra VNPT ICS
            String[] icsPkgs = {"com.app.ics_content_management", "vnpt.smartcomm.radio"};
            for (String pkg : icsPkgs) {
                if (isPackageInstalled(pm, pkg)) {
                    return "VNPT ICS";
                }
            }

            // 2. Kiểm tra RadioStation (3.6 / 2.0 / 1.66)
            String[] radioPkgs = {"vn.phitn.app.radiostation", "com.radiostation", "com.radio.station", "vn.radiostation"};
            for (String pkg : radioPkgs) {
                if (isPackageInstalled(pm, pkg)) {
                    String ver = getPackageVersionName(pm, pkg);
                    if (ver.startsWith("2.")) return "Radio 2.0";
                    if (ver.startsWith("1.6") || ver.contains("1.66")) return "Radio 1.66";
                    // Kiểm tra xem đang đăng nhập tài khoản test z755-01 hay tài khoản dự án thật
                    String prefsCheck = runRootCommand(
                            "grep -i 'z755-01' /data/data/" + pkg + "/shared_prefs/*.xml /data/user/0/" + pkg + "/shared_prefs/*.xml 2>/dev/null | head -n 1"
                    );
                    if (prefsCheck != null && !prefsCheck.isEmpty()) {
                        return "Radio 3.6 (Test)";
                    }
                    return "Radio 3.6";
                }
            }

            // 3. Quét qua shell pm list packages phòng trường hợp Android 11+ chặn query package
            String shellCheck = runRootCommand(
                    "pm list packages -3 2>/dev/null | cut -d':' -f2"
            );
            if (shellCheck != null && !shellCheck.isEmpty()) {
                if (shellCheck.contains("ics_content_management") || shellCheck.contains("vnpt.smartcomm.radio")) {
                    return "VNPT ICS";
                }
                for (String line : shellCheck.split("\n")) {
                    String p = line.trim();
                    if (p.isEmpty() || p.contains("autosetup") || p.contains("anydesk")) continue;
                    if (p.toLowerCase().matches(".*(radio|audio|station|streamer).*")) {
                        String dumpVer = runRootCommand("dumpsys package " + p + " 2>/dev/null | grep versionName | head -n 1");
                        if (dumpVer.contains("2.0")) return "Radio 2.0";
                        if (dumpVer.contains("1.6")) return "Radio 1.66";
                        return "Radio 3.6";
                    }
                }
            }
        } catch (Exception ignored) {}
        return "";
    }

    public static String extractIcsMacIfPresent() {
        return extractIcsMacIfPresent(null);
    }

    /**
     * Đọc Mã ICS (thường là 16 ký tự hex từ UniqueIdentifier / DataStore / SharedPreferences).
     * Ưu tiên đọc từ cache cục bộ đã trích xuất thành công trước đó, sau đó mới quét thư mục dữ liệu app ICS.
     */
    public static final class IcsStorageState {
        public final String icsCode;
        public final boolean loggedIn;

        public IcsStorageState(String icsCode, boolean loggedIn) {
            this.icsCode = icsCode != null ? icsCode : "";
            this.loggedIn = loggedIn;
        }
    }

    static IcsStorageState parseIcsHomeStorageJson(String rawJson) {
        if (rawJson == null || rawJson.trim().isEmpty()) {
            return new IcsStorageState("", false);
        }
        try {
            JSONObject obj = new JSONObject(rawJson.trim());
            String code = normalizeIcsCode(obj.optString("finalImeiKey", ""));
            if (code.isEmpty()) {
                code = normalizeIcsCode(obj.optString("imei", ""));
            }
            boolean loggedIn = obj.optBoolean("loggedStatus", false);
            return new IcsStorageState(code, loggedIn);
        } catch (Exception ignored) {
            return new IcsStorageState("", false);
        }
    }

    public static IcsStorageState readIcsStorageState() {
        String cmd =
                "for pkg in com.app.ics_content_management vnpt.smartcomm.radio; do " +
                "  for base in " +
                "    /data_mirror/data_ce/null/0/$pkg " +
                "    /data/user/0/$pkg " +
                "    /data/data/$pkg; do " +
                "    for f in \"$base/app_flutter/ics_home_life_box.gs\" \"$base/app_flutter/ics_home_life_box.bak\"; do " +
                "      if [ -s \"$f\" ] && grep -q 'imei' \"$f\" 2>/dev/null; then cat \"$f\" 2>/dev/null; exit 0; fi; " +
                "    done; " +
                "  done; " +
                "done 2>/dev/null";
        return parseIcsHomeStorageJson(runRootCommand(cmd));
    }

    public static boolean isIcsRegisteredInStorage() {
        IcsStorageState st = readIcsStorageState();
        return st.loggedIn && !st.icsCode.isEmpty();
    }

    public static String extractIcsMacIfPresent(Context context) {
        String cached = getCachedIcsCode(context);
        if (!cached.isEmpty()) {
            return cached;
        }

        IcsStorageState gsState = readIcsStorageState();
        if (!gsState.icsCode.isEmpty()) {
            saveCachedIcsCodeAsync(context, gsState.icsCode);
            return gsState.icsCode;
        }

        try {
            String cmd =
                    "for pkg in com.app.ics_content_management vnpt.smartcomm.radio; do " +
                    "  for base in " +
                    "    /data_mirror/data_ce/null/0/$pkg " +
                    "    /data/user/0/$pkg " +
                    "    /data/data/$pkg " +
                    "    /data/user_de/0/$pkg; do " +
                    "    if [ -d \"$base\" ]; then " +
                    "      for f in " +
                    "        \"$base\"/shared_prefs/*.xml " +
                    "        \"$base\"/files/datastore/*.preferences_pb " +
                    "        \"$base\"/app_flutter/*.gs " +
                    "        \"$base\"/app_flutter/*.hive " +
                    "        \"$base\"/files/*.hive; do " +
                    "        if [ -f \"$f\" ]; then " +
                    "          cat \"$f\" 2>/dev/null | tr -c '0-9A-Za-z_:.-' '\\n' ; " +
                    "        fi ; " +
                    "      done ; " +
                    "    fi ; " +
                    "  done ; " +
                    "done ; " +
                    "cat /sdcard/ics* /sdcard/VNPT* 2>/dev/null | tr -c '0-9A-Za-z_:.-' '\\n'";
            String raw = runRootCommand(cmd);
            String extracted = extractIcsTokenFromStorageDump(raw);
            if (!extracted.isEmpty()) {
                saveCachedIcsCodeAsync(context, extracted);
                return extracted;
            }
        } catch (Exception ignored) {}
        return "";
    }

    /**
     * Chuẩn hóa và kiểm tra hợp lệ của Mã ICS (12-24 ký tự hex hoặc MAC có dấu ':').
     */
    public static String normalizeIcsCode(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if (COLON_MAC_PATTERN.matcher(trimmed).matches()) {
            return trimmed.replace(":", "").toUpperCase(Locale.ROOT);
        }
        if (HEX_ID_PATTERN.matcher(trimmed).matches()) {
            return trimmed;
        }
        return "";
    }

    /**
     * Phân tích danh sách token trích xuất từ SharedPreferences XML / Flutter DataStore .preferences_pb / Hive
     * để lấy Mã ICS chuẩn (ví dụ c760e8d4b13baab2), tránh nhầm với timestamp hay AnyDesk ID thuần số.
     */
    static String extractIcsTokenFromStorageDump(String dumpText) {
        if (dumpText == null || dumpText.isEmpty()) return "";

        String[] rawLines = dumpText.split("\\r?\\n");
        List<String> tokens = new ArrayList<>();
        for (String line : rawLines) {
            String t = line.trim();
            if (!t.isEmpty()) {
                tokens.add(t);
            }
        }

        // Lượt 1: Tìm giá trị đi ngay sau key định danh của app ICS (Flutter _uniqueAndroidId / deviceId / mac_ics)
        for (int i = 0; i < tokens.size(); i++) {
            String lower = tokens.get(i).toLowerCase(Locale.ROOT);
            if (isIcsKeyToken(lower)) {
                for (int offset = 1; offset <= 3 && (i + offset) < tokens.size(); offset++) {
                    String candidate = normalizeIcsCode(tokens.get(i + offset));
                    if (!candidate.isEmpty()) {
                        return candidate;
                    }
                }
            }
        }

        // Lượt 2: Tìm token hex 16 ký tự có chứa chữ cái a-f (chuẩn ANDROID_ID) hoặc MAC có dấu ':'
        for (String token : tokens) {
            if (COLON_MAC_PATTERN.matcher(token).matches()) {
                return token.replace(":", "").toUpperCase(Locale.ROOT);
            }
            if (HEX_16_WITH_LETTER_PATTERN.matcher(token).matches()) {
                return token;
            }
        }
        return "";
    }

    private static boolean isIcsKeyToken(String lowerToken) {
        return lowerToken.contains("uniqueandroidid")
                || lowerToken.contains("finalimeikey")
                || lowerToken.equals("imei")
                || lowerToken.contains("androidid")
                || lowerToken.contains("android_id")
                || lowerToken.contains("deviceid")
                || lowerToken.contains("device_id")
                || lowerToken.contains("mac_ics")
                || lowerToken.contains("ics_code")
                || lowerToken.contains("ics_mac")
                || lowerToken.contains("macaddress")
                || lowerToken.contains("mac_address");
    }

    public static final class IcsUiCapture {
        public final String icsCode;
        public final String uiXml;
        public final String resolvedPkg;
        public final List<IcsUiAutomator.UiNode> uiNodes;

        public IcsUiCapture(String icsCode, String uiXml, String resolvedPkg) {
            this(icsCode, uiXml, resolvedPkg, null);
        }

        public IcsUiCapture(String icsCode, String uiXml, String resolvedPkg, List<IcsUiAutomator.UiNode> uiNodes) {
            this.icsCode = icsCode != null ? icsCode : "";
            this.uiXml = uiXml != null ? uiXml : "";
            this.resolvedPkg = resolvedPkg != null ? resolvedPkg : "";
            this.uiNodes = uiNodes;
        }
    }

    /**
     * Dump UI XML nhanh hơn 30-50% bằng cờ --compressed (tự dự phòng dump thường trên Android cũ).
     */
    public static String dumpUiXmlFast(String tmpFilePath) {
        String candidate = (tmpFilePath != null) ? tmpFilePath.trim() : "";
        String path = SAFE_TMP_XML_PATH_PATTERN.matcher(candidate).matches()
                ? candidate
                : "/data/local/tmp/ics_ui.xml";
        String qPath = ApkInstallHelper.shDoubleQuote(path);
        return runRootCommand(
                "rm -f \"" + qPath + "\" ; " +
                "(uiautomator dump --compressed \"" + qPath + "\" >/dev/null 2>&1 || uiautomator dump \"" + qPath + "\" >/dev/null 2>&1) ; " +
                "if [ -f \"" + qPath + "\" ]; then cat \"" + qPath + "\" 2>/dev/null; fi ; " +
                "rm -f \"" + qPath + "\""
        );
    }

    public static boolean isPackageWindowFocused(String targetPkg) {
        if (targetPkg == null || !SAFE_PACKAGE_PATTERN.matcher(targetPkg.trim()).matches()) {
            return false;
        }
        String focus = runRootCommand("dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp'");
        return focus.contains(targetPkg.trim());
    }

    /**
     * Chờ chủ động cho đến khi cửa sổ của package đích hiện lên màn hình (nhanh hơn ngủ cứng 5 giây).
     */
    public static boolean waitForPackageWindow(String targetPkg, long maxWaitMs) {
        if (targetPkg == null || !SAFE_PACKAGE_PATTERN.matcher(targetPkg.trim()).matches()) {
            return false;
        }
        long deadline = System.currentTimeMillis() + Math.max(500L, maxWaitMs);
        while (System.currentTimeMillis() < deadline) {
            if (isPackageWindowFocused(targetPkg)) {
                return true;
            }
            try {
                Thread.sleep(200);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        return false;
    }

    /**
     * Mở app VNPT ICS và trích xuất Mã ICS trực tiếp từ UI bằng uiautomator dump, đồng thời lưu cache.
     */
    public static String extractIcsCodeFromUi(Context context, String pkg, String fallbackPkg) {
        return extractIcsCodeWithUiDump(context, pkg, fallbackPkg).icsCode;
    }

    /**
     * Mở app VNPT ICS, trích xuất Mã ICS và trả kèm luôn XML vừa dump để bước đăng ký tái sử dụng ngay,
     * tránh dump UI lặp lại 2 lần liên tiếp.
     */
    public static IcsUiCapture extractIcsCodeWithUiDump(Context context, String pkg, String fallbackPkg) {
        return extractIcsCodeWithUiDump(context, pkg, fallbackPkg, false);
    }

    public static IcsUiCapture extractIcsCodeWithUiDump(Context context, String pkg, String fallbackPkg, boolean skipInstalledCheck) {
        String targetPkg = (pkg != null && pkg.matches("^[a-zA-Z0-9_.]+$"))
                ? pkg
                : "com.app.ics_content_management";
        String fbPkg = (fallbackPkg != null && fallbackPkg.matches("^[a-zA-Z0-9_.]+$"))
                ? fallbackPkg
                : "vnpt.smartcomm.radio";

        if (!skipInstalledCheck) {
            String installedTarget = runRootCommand("pm list packages " + targetPkg + " 2>/dev/null");
            if (installedTarget.isEmpty() && !fbPkg.equals(targetPkg)) {
                String installedFb = runRootCommand("pm list packages " + fbPkg + " 2>/dev/null");
                if (!installedFb.isEmpty()) {
                    targetPkg = fbPkg;
                    installedTarget = installedFb;
                }
            }
            if (installedTarget.isEmpty()) {
                return new IcsUiCapture("", "", "");
            }
        }

        String launchCmd = "com.app.ics_content_management".equals(targetPkg)
                ? "am start -n com.app.ics_content_management/vn.vnpt.digo.ics.MainActivity >/dev/null 2>&1 || monkey -p com.app.ics_content_management -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1"
                : ("monkey -p " + targetPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");

        // Khi SglUiAccessService đang kết nối: đọc cây UI trực tiếp trong RAM (<15ms thay vì uiautomator dump 2.2s)
        if (SglUiAccessService.isConnected()) {
            SglUiAccessService.clearCachedEventNodes();
            List<IcsUiAutomator.UiNode> initialNodes = SglUiAccessService.captureNodes(targetPkg);
            boolean accFocused = !initialNodes.isEmpty() && IcsUiAutomator.xmlContainsPackage(initialNodes, targetPkg);
            boolean alreadyFocusedHere = accFocused || (initialNodes.isEmpty() && isPackageWindowFocused(targetPkg));
            if (!alreadyFocusedHere) {
                runRootCommand(launchCmd);
            }
            boolean checkedGsOnce = false;
            int lastNodeCount = 0;
            int lastMeaningfulCount = 0;
            long deadlineNs = System.nanoTime() + 9_500_000_000L;
            while (System.nanoTime() < deadlineNs) {
                long seq = SglUiAccessService.currentUiSeq();
                List<IcsUiAutomator.UiNode> nodes = SglUiAccessService.captureNodes(targetPkg);
                if (!nodes.isEmpty()) {
                    lastNodeCount = nodes.size();
                    lastMeaningfulCount = SglUiAccessService.countMeaningfulNodes(nodes);
                    IcsUiAutomator.UiState st = IcsUiAutomator.detectScreenState(nodes, targetPkg);
                    if (st == IcsUiAutomator.UiState.REGISTRATION_FORM && IcsUiAutomator.isRegistrationFormReady(nodes)) {
                        String code = extractIcsCodeFromNodes(nodes);
                        if (!code.isEmpty()) {
                            saveCachedIcsCodeAsync(context, code);
                            return new IcsUiCapture(code, "", targetPkg, nodes);
                        }
                    } else if (!checkedGsOnce
                            && lastMeaningfulCount > 0
                            && st == IcsUiAutomator.UiState.MAIN_OR_OTHER
                            && IcsUiAutomator.xmlContainsPackage(nodes, targetPkg)) {
                        checkedGsOnce = true;
                        IcsStorageState gs = readIcsStorageState();
                        if (gs.loggedIn && !gs.icsCode.isEmpty()) {
                            saveCachedIcsCodeAsync(context, gs.icsCode);
                            return new IcsUiCapture(gs.icsCode, "", targetPkg, nodes);
                        }
                    }
                }
                SglUiAccessService.waitForUiChange(seq, 180L);
            }
            try {
                Log.i("SGL_LOG", "ℹ Accessibility chờ quá 9.5s chưa thấy node ICS (nodes="
                        + lastNodeCount + ", meaningful=" + lastMeaningfulCount
                        + ", " + SglUiAccessService.getLastCaptureDiag() + ") -> chuyển sang uiautomator dump.");
            } catch (Throwable ignored) {}
        }

        // Kiểm tra nhanh app đã mở sẵn chưa để căn nhịp chờ tối ưu (cold launch Flutter ~5.05s)
        String launchState = runRootCommand(
                "if dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp' | grep -q \"" + targetPkg + "\"; then echo SGL_FOCUSED; " +
                "elif pidof " + targetPkg + " >/dev/null 2>&1; then echo SGL_RUNNING; " +
                "else echo SGL_COLD; fi"
        );
        boolean alreadyFocused = launchState.contains("SGL_FOCUSED");
        boolean wasRunning = launchState.contains("SGL_RUNNING");

        if (!alreadyFocused) {
            long launchStartNs = System.nanoTime();
            runRootCommand(launchCmd);
            if (wasRunning) {
                waitForPackageWindow(targetPkg, 2500L);
                try { Thread.sleep(250L); } catch (InterruptedException ignored) {}
            } else {
                // Chồng lấp ~1.4s khởi động JVM của uiautomator lên phần cuối cold launch (~5.05s) để Dump #1 trúng form luôn
                waitForPackageWindow(targetPkg, 3500L);
                long elapsedMs = (System.nanoTime() - launchStartNs) / 1_000_000L;
                long remainMs = 3000L - elapsedMs;
                if (remainMs > 0L) {
                    try { Thread.sleep(remainMs); } catch (InterruptedException ignored) {}
                }
            }
        }

        String icsCode = "";
        String lastXml = "";
        int[] retryWaitMs = {0, 400, 700, 1000, 1400};
        for (int w : retryWaitMs) {
            if (w > 0) {
                try { Thread.sleep(w); } catch (InterruptedException ignored) { break; }
            }

            String xml = dumpUiXmlFast("/data/local/tmp/ics_ui.xml");
            if (xml != null && !xml.isEmpty()) {
                lastXml = xml;
            }
            icsCode = extractIcsCodeFromUiDumpXml(xml);
            if (!icsCode.isEmpty()) {
                saveCachedIcsCodeAsync(context, icsCode);
                break;
            }
        }
        return new IcsUiCapture(icsCode, lastXml, targetPkg);
    }

    static String extractIcsCodeFromNodes(List<IcsUiAutomator.UiNode> nodes) {
        if (nodes == null || nodes.isEmpty()) return "";

        String firstHexViewText = "";
        String firstAnyHexAttr = "";
        String firstAnyDigitHexView = "";
        String firstPlainViewText = "";

        for (IcsUiAutomator.UiNode n : nodes) {
            if (n == null) continue;
            String cls = n.cls != null ? n.cls : "";
            String desc = n.desc != null ? n.desc.trim() : "";
            String text = n.text != null ? n.text.trim() : "";

            boolean isPlainView = "android.view.View".equals(cls) && desc.isEmpty();
            if (isPlainView && !text.isEmpty()) {
                String norm = normalizeIcsCode(text);
                if (!norm.isEmpty() && (COLON_MAC_PATTERN.matcher(text).matches() || HEX_LETTER_PATTERN.matcher(text).matches())) {
                    return norm;
                }
                if (firstAnyDigitHexView.isEmpty() && !norm.isEmpty()) {
                    firstAnyDigitHexView = norm;
                }
                if (firstPlainViewText.isEmpty()) {
                    firstPlainViewText = text;
                }
            }

            if (firstHexViewText.isEmpty()) {
                for (String attrVal : new String[]{text, desc}) {
                    if (!attrVal.isEmpty() && (COLON_MAC_PATTERN.matcher(attrVal).matches() || HEX_LETTER_PATTERN.matcher(attrVal).matches())) {
                        firstHexViewText = normalizeIcsCode(attrVal);
                        break;
                    }
                }
            }

            if (firstAnyHexAttr.isEmpty()) {
                for (String attrVal : new String[]{text, desc}) {
                    String norm = normalizeIcsCode(attrVal);
                    if (!norm.isEmpty()) {
                        firstAnyHexAttr = norm;
                        break;
                    }
                }
            }
        }

        if (!firstHexViewText.isEmpty()) return firstHexViewText;
        if (!firstAnyDigitHexView.isEmpty()) return firstAnyDigitHexView;
        if (!firstAnyHexAttr.isEmpty()) return firstAnyHexAttr;
        return firstPlainViewText;
    }

    /**
     * Phân tích nội dung XML của uiautomator dump để lấy Mã ICS chuẩn từ màn hình app ICS.
     */
    static String extractIcsCodeFromUiDumpXml(String xmlContent) {
        if (xmlContent == null || xmlContent.isEmpty()) return "";

        String firstHexViewText = "";
        String firstAnyHexAttr = "";
        String firstAnyDigitHexView = "";
        String firstPlainViewText = "";

        Matcher nodeMatcher = XML_NODE_PATTERN.matcher(xmlContent);
        while (nodeMatcher.find()) {
            String node = nodeMatcher.group();
            String cls = matchAttr(XML_ATTR_CLASS, node);
            String desc = matchAttr(XML_ATTR_DESC, node).trim();
            String text = matchAttr(XML_ATTR_TEXT, node).trim();

            boolean isPlainView = "android.view.View".equals(cls) && desc.isEmpty();

            if (isPlainView && !text.isEmpty()) {
                String norm = normalizeIcsCode(text);
                if (!norm.isEmpty() && (COLON_MAC_PATTERN.matcher(text).matches() || HEX_LETTER_PATTERN.matcher(text).matches())) {
                    return norm;
                }
                if (firstAnyDigitHexView.isEmpty() && !norm.isEmpty()) {
                    firstAnyDigitHexView = norm;
                }
                if (firstPlainViewText.isEmpty()) {
                    firstPlainViewText = text;
                }
            }

            if (firstHexViewText.isEmpty()) {
                for (String attrVal : new String[]{text, desc}) {
                    if (!attrVal.isEmpty() && (COLON_MAC_PATTERN.matcher(attrVal).matches() || HEX_LETTER_PATTERN.matcher(attrVal).matches())) {
                        firstHexViewText = normalizeIcsCode(attrVal);
                        break;
                    }
                }
            }

            if (firstAnyHexAttr.isEmpty()) {
                for (String attrVal : new String[]{text, desc}) {
                    String norm = normalizeIcsCode(attrVal);
                    if (!norm.isEmpty()) {
                        firstAnyHexAttr = norm;
                        break;
                    }
                }
            }
        }

        if (!firstHexViewText.isEmpty()) return firstHexViewText;
        if (!firstAnyDigitHexView.isEmpty()) return firstAnyDigitHexView;
        if (!firstAnyHexAttr.isEmpty()) return firstAnyHexAttr;
        return firstPlainViewText;
    }

    private static String matchAttr(Pattern pattern, String node) {
        Matcher m = pattern.matcher(node);
        return m.find() ? m.group(1) : "";
    }

    public static void saveCachedIcsCodeAsync(Context context, String icsCode) {
        String norm = normalizeIcsCode(icsCode);
        if (norm.isEmpty()) return;
        if (context != null) {
            try {
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putString(KEY_CACHED_ICS_CODE, norm)
                        .apply();
            } catch (Exception ignored) {}
        }
        new Thread(() -> runRootCommand(
                "mkdir -p " + ICS_BACKUP_DIR + " 2>/dev/null; " +
                "printf '%s' '" + norm + "' > " + ICS_TMP_FILE + " 2>/dev/null; " +
                "printf '%s' '" + norm + "' > " + ICS_BACKUP_FILE + " 2>/dev/null"
        ), "SGL-IcsCacheSave").start();
    }

    public static void saveCachedIcsCode(Context context, String icsCode) {
        String norm = normalizeIcsCode(icsCode);
        if (norm.isEmpty()) return;

        if (context != null) {
            try {
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putString(KEY_CACHED_ICS_CODE, norm)
                        .apply();
            } catch (Exception ignored) {}
        }

        runRootCommand(
                "mkdir -p " + ICS_BACKUP_DIR + " 2>/dev/null; " +
                "printf '%s' '" + norm + "' > " + ICS_TMP_FILE + " 2>/dev/null; " +
                "printf '%s' '" + norm + "' > " + ICS_BACKUP_FILE + " 2>/dev/null"
        );
    }

    public static String getCachedIcsCode(Context context) {
        if (context != null) {
            try {
                SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                String norm = normalizeIcsCode(prefs.getString(KEY_CACHED_ICS_CODE, ""));
                if (!norm.isEmpty()) return norm;
            } catch (Exception ignored) {}
        }

        String raw = runRootCommand(
                "(cat " + ICS_TMP_FILE + " 2>/dev/null || cat " + ICS_BACKUP_FILE + " 2>/dev/null) | head -n 1"
        );
        return normalizeIcsCode(raw);
    }

    public static void clearCachedIcsCode(Context context) {
        if (context != null) {
            try {
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .remove(KEY_CACHED_ICS_CODE)
                        .apply();
            } catch (Exception ignored) {}
        }
        runRootCommand("rm -f " + ICS_TMP_FILE + " " + ICS_BACKUP_FILE + " 2>/dev/null");
    }

    public static void markSynced(Context context, String anydeskId, String software, String macIcs) {
        if (context == null) return;
        try {
            String sig = buildSyncSignature(anydeskId, software, macIcs);
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_LAST_SYNC_SIG, sig)
                    .putLong(KEY_LAST_SYNC_TIME, System.currentTimeMillis())
                    .apply();
        } catch (Exception ignored) {}
    }

    public static boolean isRecentlySynced(Context context, String anydeskId, String software, String macIcs, long windowMs) {
        if (context == null) return false;
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String lastSig = prefs.getString(KEY_LAST_SYNC_SIG, "");
            long lastTs = prefs.getLong(KEY_LAST_SYNC_TIME, 0L);
            if (lastSig.isEmpty() || lastTs <= 0L) return false;
            long diff = System.currentTimeMillis() - lastTs;
            return buildSyncSignature(anydeskId, software, macIcs).equals(lastSig)
                    && diff >= 0L
                    && diff < windowMs;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static class TimeSyncResult {
        public boolean timeSynced;
        public long serverTimeMillis;
        public String timezone;
        public String formattedNow;
    }

    private static final long MIN_VALID_EPOCH_MS = 1767225600000L; // 2026-01-01T00:00:00Z
    private static final String[] HTTP_TIME_URLS = {
            "http://clients3.google.com/generate_204",
            "http://connectivitycheck.gstatic.com/generate_204",
            "http://www.google.com/generate_204"
    };

    public static boolean isSystemClockSuspect() {
        return System.currentTimeMillis() < MIN_VALID_EPOCH_MS;
    }

    /**
     * Lấy thời gian chuẩn qua HTTP thuần (không dùng SSL nên chạy được ngay cả khi Box bị tụt đồng hồ về 1970/2015).
     */
    public static long fetchHttpServerTimeMillis() {
        for (String urlStr : HTTP_TIME_URLS) {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(4500);
                conn.setReadTimeout(4500);
                conn.setRequestMethod("HEAD");
                conn.connect();
                long serverTimeMillis = conn.getDate();
                if (serverTimeMillis <= 0) {
                    conn.disconnect();
                    conn = (HttpURLConnection) new URL(urlStr).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(4500);
                    conn.setReadTimeout(4500);
                    conn.connect();
                    serverTimeMillis = conn.getDate();
                }
                if (serverTimeMillis > MIN_VALID_EPOCH_MS) {
                    return serverTimeMillis;
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        }
        return 0L;
    }

    /**
     * Đặt múi giờ GMT+07:00 (Asia/Bangkok) và đồng bộ giờ hệ thống qua HTTP + quyền Root.
     */
    public static TimeSyncResult syncSystemDateTimeBangkok(boolean applyTimezone) {
        TimeSyncResult res = new TimeSyncResult();
        if (applyTimezone) {
            String tzCmd =
                    "settings put global auto_time_zone 0 ; " +
                    "settings put global auto_time 1 ; " +
                    "settings put system time_12_24 24 ; " +
                    "setprop persist.sys.timezone Asia/Bangkok ; " +
                    "cmd alarm set-timezone Asia/Bangkok 2>/dev/null ; " +
                    "service call alarm 3 s16 Asia/Bangkok 2>/dev/null ; " +
                    "am broadcast -a android.intent.action.TIMEZONE_CHANGED --es time-zone Asia/Bangkok >/dev/null 2>&1 ; " +
                    "getprop persist.sys.timezone";
            res.timezone = runRootCommand(tzCmd);
        } else {
            res.timezone = runRootCommand("getprop persist.sys.timezone");
        }

        long serverTimeMillis = fetchHttpServerTimeMillis();
        res.serverTimeMillis = serverTimeMillis;
        if (serverTimeMillis > 0L) {
            long epochSec = serverTimeMillis / 1000L;
            runRootCommand(
                    "cmd alarm set-time " + serverTimeMillis + " 2>/dev/null ; " +
                    "date @" + epochSec + " >/dev/null 2>&1 ; " +
                    "toybox date @" + epochSec + " >/dev/null 2>&1 ; " +
                    "hwclock -w 2>/dev/null || true"
            );
            res.timeSynced = true;
        } else {
            runRootCommand("settings put global auto_time 0 ; settings put global auto_time 1");
            res.timeSynced = false;
        }

        res.formattedNow = runRootCommand("TZ=Asia/Bangkok date '+%d/%m/%Y - %H:%M:%S'");
        return res;
    }

    public static long ensureClockSyncedIfSuspect(boolean force) {
        if (!force && !isSystemClockSuspect()) {
            return 0L;
        }
        return syncSystemDateTimeBangkok(true).serverTimeMillis;
    }

    private static String buildSyncSignature(String anydeskId, String software, String macIcs) {
        String ad = anydeskId == null ? "" : anydeskId.replaceAll("[\\s\\-]", "").trim();
        String sw = software == null ? "" : software.trim();
        String ics = macIcs == null ? "" : macIcs.trim();
        return ad + "|" + sw + "|" + ics;
    }

    private static boolean isPackageInstalled(PackageManager pm, String pkg) {
        try {
            pm.getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String getPackageVersionName(PackageManager pm, String pkg) {
        try {
            PackageInfo info = pm.getPackageInfo(pkg, 0);
            return info.versionName != null ? info.versionName.trim() : "";
        } catch (Exception e) {
            return "";
        }
    }

    public static long getStorageMb() {
        try {
            StatFs stat = new StatFs(Environment.getDataDirectory().getPath());
            return stat.getAvailableBytes() / (1024 * 1024);
        } catch (Exception e) { return 0; }
    }

    public static long getRamMb(Context context) {
        try {
            ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            return mi.availMem / (1024 * 1024);
        } catch (Exception e) { return 0; }
    }

    public static String getAppVersion(Context context) {
        try {
            return context.getPackageManager()
                .getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (Exception e) { return "unknown"; }
    }

    public static String getIpAddress() {
        try {
            List<NetworkInterface> interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            for (NetworkInterface ni : interfaces) {
                if (ni.isLoopback() || !ni.isUp()) continue;
                for (java.net.InetAddress addr : Collections.list(ni.getInetAddresses())) {
                    if (!addr.isLoopbackAddress() && addr instanceof java.net.Inet4Address) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {}
        return "0.0.0.0";
    }
}
