package com.sgl.autosetup;

import android.app.ActivityManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Environment;
import android.os.StatFs;
import android.util.Log;
import java.io.BufferedReader;
import java.io.DataOutputStream;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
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

    public static String runRootCommand(String command) {
        StringBuilder output = new StringBuilder();
        Process process = null;
        Thread readerThread = null;
        String marker = "EOF_SGL_DEV_" + UUID.randomUUID().toString().replace("-", "");
        String markerFb = marker + "_FB";
        try {
            process = new ProcessBuilder("su").redirectErrorStream(true).start();
            try (DataOutputStream os = new DataOutputStream(process.getOutputStream())) {
                os.writeBytes("if command -v nsenter >/dev/null 2>&1; then\n");
                os.writeBytes("  nsenter -t 1 -m -- /system/bin/sh << '" + marker + "'\n");
                os.writeBytes(command + "\n");
                os.writeBytes(marker + "\n");
                os.writeBytes("  if [ $? -ne 0 ]; then\n");
                os.writeBytes("    /system/bin/sh << '" + markerFb + "'\n");
                os.writeBytes(command + "\n");
                os.writeBytes(markerFb + "\n");
                os.writeBytes("  fi\n");
                os.writeBytes("else\n");
                os.writeBytes(command + "\n");
                os.writeBytes("fi\n");
                os.writeBytes("exit\n");
                os.flush();
            }

            final Process procRef = process;
            readerThread = new Thread(() -> {
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(procRef.getInputStream()))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        output.append(line).append("\n");
                    }
                } catch (Exception ignored) {}
            }, "SGL-RootRead-Dev");
            readerThread.start();

            boolean finished = process.waitFor(10, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
            }
            readerThread.join(1000);
        } catch (Exception ignored) {
        } finally {
            if (process != null) {
                try { process.destroy(); } catch (Exception ignored) {}
            }
        }
        return output.toString().trim();
    }

    public static String getMac() {
        // Thử eth0 trước, fallback wlan0
        String[] ifaces = {"eth0", "wlan0", "eth1"};
        for (String iface : ifaces) {
            try (BufferedReader br = new BufferedReader(new FileReader("/sys/class/net/" + iface + "/address"))) {
                String raw = br.readLine();
                String mac = raw != null ? raw.trim() : "";
                if (!mac.isEmpty() && !mac.equals("00:00:00:00:00:00")) {
                    return mac.replace(":", "").toUpperCase();
                }
            } catch (Exception ignored) {}
        }
        // Fallback bằng quyền Root nếu Android chặn đọc /sys/class/net
        String rootMac = runRootCommand("(cat /sys/class/net/eth0/address 2>/dev/null || cat /sys/class/net/wlan0/address 2>/dev/null) | head -n 1");
        if (rootMac != null && !rootMac.isEmpty() && !rootMac.contains("00:00:00:00:00:00")) {
            String cleaned = rootMac.replace(":", "").replaceAll("[^A-Fa-f0-9]", "").toUpperCase();
            if (cleaned.length() >= 12) return cleaned;
        }
        // Fallback: NetworkInterface
        try {
            List<NetworkInterface> interfaces = Collections.list(NetworkInterface.getNetworkInterfaces());
            for (NetworkInterface ni : interfaces) {
                byte[] mac = ni.getHardwareAddress();
                if (mac != null && mac.length == 6) {
                    StringBuilder sb = new StringBuilder();
                    for (byte b : mac) sb.append(String.format("%02X", b));
                    String macStr = sb.toString();
                    if (!macStr.equals("000000000000")) return macStr;
                }
            }
        } catch (Exception ignored) {}
        return "UNKNOWN";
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
    public static String extractIcsMacIfPresent(Context context) {
        String cached = getCachedIcsCode(context);
        if (!cached.isEmpty()) {
            return cached;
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
                saveCachedIcsCode(context, extracted);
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

        public IcsUiCapture(String icsCode, String uiXml, String resolvedPkg) {
            this.icsCode = icsCode != null ? icsCode : "";
            this.uiXml = uiXml != null ? uiXml : "";
            this.resolvedPkg = resolvedPkg != null ? resolvedPkg : "";
        }
    }

    /**
     * Dump UI XML nhanh hơn 30-50% bằng cờ --compressed (tự dự phòng dump thường trên Android cũ).
     */
    public static String dumpUiXmlFast(String tmpFilePath) {
        String path = (tmpFilePath != null && !tmpFilePath.trim().isEmpty())
                ? tmpFilePath.trim()
                : "/data/local/tmp/ics_ui.xml";
        return runRootCommand(
                "rm -f " + path + " ; " +
                "(uiautomator dump --compressed " + path + " >/dev/null 2>&1 || uiautomator dump " + path + " >/dev/null 2>&1) ; " +
                "if [ -f " + path + " ]; then cat " + path + " 2>/dev/null; fi ; " +
                "rm -f " + path
        );
    }

    /**
     * Chờ chủ động cho đến khi cửa sổ của package đích hiện lên màn hình (nhanh hơn ngủ cứng 5 giây).
     */
    public static boolean waitForPackageWindow(String targetPkg, long maxWaitMs) {
        if (targetPkg == null || targetPkg.isEmpty()) return false;
        long deadline = System.currentTimeMillis() + Math.max(500L, maxWaitMs);
        while (System.currentTimeMillis() < deadline) {
            String focus = runRootCommand("dumpsys window windows 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp'");
            if (focus.contains(targetPkg)) {
                return true;
            }
            try {
                Thread.sleep(350);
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
        String targetPkg = (pkg != null && pkg.matches("^[a-zA-Z0-9_.]+$"))
                ? pkg
                : "com.app.ics_content_management";
        String fbPkg = (fallbackPkg != null && fallbackPkg.matches("^[a-zA-Z0-9_.]+$"))
                ? fallbackPkg
                : "vnpt.smartcomm.radio";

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

        runRootCommand("monkey -p " + targetPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");

        // Chờ cửa sổ app ICS lên màn hình (thay vì ngủ cứng 5 giây) rồi chờ ngắn cho UI vẽ xong
        boolean windowReady = waitForPackageWindow(targetPkg, 4000L);
        try {
            Thread.sleep(windowReady ? 700L : 1500L);
        } catch (InterruptedException ignored) {}

        String icsCode = "";
        String lastXml = "";
        int[] retryWaitMs = {0, 1000, 1500, 2000};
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
                saveCachedIcsCode(context, icsCode);
                break;
            }
        }
        return new IcsUiCapture(icsCode, lastXml, targetPkg);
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
                "printf '%s' '" + norm + "' > " + ICS_BACKUP_FILE + " 2>/dev/null; sync"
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
    private static final long MAX_VALID_EPOCH_MS = 2082758400000L; // 2036-01-01T00:00:00Z
    private static final long MAX_CLOCK_SKEW_MS = 120_000L;
    private static final String[] HTTP_TIME_URLS = {
            "http://clients3.google.com/generate_204",
            "http://connectivitycheck.gstatic.com/generate_204",
            "http://www.google.com/generate_204"
    };

    public static boolean isSystemClockSuspect() {
        return System.currentTimeMillis() < MIN_VALID_EPOCH_MS;
    }

    static long selectTrustedHttpTimeMillis(List<Long> samples) {
        if (samples == null || samples.isEmpty()) {
            return 0L;
        }
        List<Long> valid = new ArrayList<>();
        for (Long sample : samples) {
            if (sample != null && sample > MIN_VALID_EPOCH_MS && sample < MAX_VALID_EPOCH_MS) {
                valid.add(sample);
            }
        }
        if (valid.isEmpty()) {
            return 0L;
        }
        if (valid.size() == 1) {
            return valid.get(0);
        }
        for (int i = 0; i < valid.size(); i++) {
            long a = valid.get(i);
            for (int j = i + 1; j < valid.size(); j++) {
                if (Math.abs(a - valid.get(j)) <= MAX_CLOCK_SKEW_MS) {
                    return a;
                }
            }
        }
        return 0L;
    }

    /**
     * Lấy thời gian chuẩn qua HTTP thuần (không dùng SSL nên chạy được ngay cả khi Box bị tụt đồng hồ về 1970/2015).
     */
    public static long fetchHttpServerTimeMillis() {
        List<Long> samples = new ArrayList<>();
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
                if (serverTimeMillis > MIN_VALID_EPOCH_MS && serverTimeMillis < MAX_VALID_EPOCH_MS) {
                    samples.add(serverTimeMillis);
                }
            } catch (Exception ignored) {
            } finally {
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        }
        return selectTrustedHttpTimeMillis(samples);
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
