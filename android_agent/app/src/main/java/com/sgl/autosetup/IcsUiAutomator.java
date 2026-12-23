package com.sgl.autosetup;

import android.content.Context;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Tự động hóa thao tác đăng ký thiết bị trên ứng dụng VNPT ICS
 * (Bấm nút -> trên màn hình Đăng ký thiết bị, xác nhận OK Bước 1 Token và OK Bước 2 Topic).
 */
public class IcsUiAutomator {

    public interface LogSink {
        void log(String message);
    }

    public enum UiState {
        EMPTY_OR_LOADING,
        REGISTRATION_FORM,
        STEP1_TOKEN_DIALOG,
        STEP2_TOPIC_DIALOG,
        GENERIC_OK_DIALOG,
        MAIN_OR_OTHER
    }

    public static class UiPoint {
        public final int x;
        public final int y;

        public UiPoint(int x, int y) {
            this.x = x;
            this.y = y;
        }
    }

    public static class UiNode {
        public final String cls;
        public final String text;
        public final String desc;
        public final boolean clickable;
        public final int x1;
        public final int y1;
        public final int x2;
        public final int y2;

        public UiNode(String cls, String text, String desc, boolean clickable, int x1, int y1, int x2, int y2) {
            this.cls = cls;
            this.text = text;
            this.desc = desc;
            this.clickable = clickable;
            this.x1 = x1;
            this.y1 = y1;
            this.x2 = x2;
            this.y2 = y2;
        }

        public int width() { return Math.max(0, x2 - x1); }
        public int height() { return Math.max(0, y2 - y1); }
        public int centerX() { return (x1 + x2) / 2; }
        public int centerY() { return (y1 + y2) / 2; }
        public long area() { return (long) width() * (long) height(); }
    }

    public static class DialogCheckResult {
        public final boolean success;
        public final String summary;

        public DialogCheckResult(boolean success, String summary) {
            this.success = success;
            this.summary = summary;
        }
    }

    public static class RegistrationResult {
        public boolean success;
        public boolean alreadyRegistered;
        public String message;
    }

    private static final Pattern NODE_PATTERN = Pattern.compile("<node\\b[^>]*>");
    private static final Pattern ATTR_CLASS = Pattern.compile("class=\"([^\"]*)\"");
    private static final Pattern ATTR_TEXT = Pattern.compile("text=\"([^\"]*)\"");
    private static final Pattern ATTR_DESC = Pattern.compile("content-desc=\"([^\"]*)\"");
    private static final Pattern ATTR_CLICKABLE = Pattern.compile("clickable=\"([^\"]*)\"");
    private static final Pattern ATTR_BOUNDS = Pattern.compile("bounds=\"\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]\"");
    private static final Pattern STATUS_CODE_PATTERN = Pattern.compile("status\\s*:\\s*(\\d{3})", Pattern.CASE_INSENSITIVE);
    private static final Pattern TRANG_THAI_GUI_PATTERN = Pattern.compile("trangthaigui\\s*:\\s*(-?\\d+)", Pattern.CASE_INSENSITIVE);

    public static RegistrationResult registerDevice(Context context, String pkg, String fallbackPkg, LogSink logger) {
        return registerDevice(context, pkg, fallbackPkg, null, logger);
    }

    public static RegistrationResult registerDevice(Context context, String pkg, String fallbackPkg,
                                                    String preCapturedXml, LogSink logger) {
        RegistrationResult res = new RegistrationResult();
        String targetPkg = (preCapturedXml != null && !preCapturedXml.isEmpty() && pkg != null && !pkg.isEmpty())
                ? pkg
                : resolveInstalledIcsPackage(pkg, fallbackPkg);
        if (targetPkg.isEmpty()) {
            res.success = false;
            res.message = "Ứng dụng VNPT ICS chưa được cài đặt trên thiết bị.";
            return res;
        }

        String xml = (preCapturedXml != null && !preCapturedXml.isEmpty()) ? preCapturedXml : dumpUiXml();
        UiState state = detectScreenState(xml);
        if (state == UiState.EMPTY_OR_LOADING || state == UiState.MAIN_OR_OTHER) {
            // Đảm bảo app ICS đang ở màn hình trước
            DeviceInfo.runRootCommand("monkey -p " + targetPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");
            boolean ready = DeviceInfo.waitForPackageWindow(targetPkg, 2500L);
            sleepQuietly(ready ? 600 : 1400);
            xml = dumpUiXml();
            state = detectScreenState(xml);
        }

        if (state == UiState.MAIN_OR_OTHER) {
            sleepQuietly(800);
            xml = dumpUiXml();
            state = detectScreenState(xml);
            if (state == UiState.MAIN_OR_OTHER) {
                res.success = true;
                res.alreadyRegistered = true;
                res.message = "Thiết bị ICS đã đăng ký trước đó (đang ở màn hình chính).";
                return res;
            }
        }

        // Nếu vừa mở form Đăng ký, đợi nhanh cho danh sách Site (HTTTN ICS) tải xong
        if (state == UiState.REGISTRATION_FORM && !isRegistrationFormReady(xml)) {
            for (int w = 0; w < 4; w++) {
                sleepQuietly(700);
                xml = dumpUiXml();
                if (isRegistrationFormReady(xml) || detectScreenState(xml) != UiState.REGISTRATION_FORM) {
                    break;
                }
            }
            state = detectScreenState(xml);
        }

        if (state == UiState.REGISTRATION_FORM) {
            UiPoint submitPt = findRegisterSubmitButton(xml);
            emitLog(logger, "   ⏳ Đang bấm nút đăng ký thiết bị (->) tại (" + submitPt.x + ", " + submitPt.y + ")...");
            tap(submitPt.x, submitPt.y);

            // Chờ Bước 1: Token Response (quét nhanh mỗi 700ms, tối đa ~18 giây cho mạng 4G)
            boolean sawStep1 = false;
            for (int attempt = 1; attempt <= 16; attempt++) {
                sleepQuietly(700);
                xml = dumpUiXml();
                state = detectScreenState(xml);

                if (state == UiState.STEP1_TOKEN_DIALOG || state == UiState.GENERIC_OK_DIALOG) {
                    sawStep1 = true;
                    break;
                }
                if (state == UiState.STEP2_TOPIC_DIALOG || state == UiState.MAIN_OR_OTHER) {
                    sawStep1 = true;
                    break;
                }
                if (state == UiState.REGISTRATION_FORM && attempt == 3) {
                    // Thử bấm lại nếu lần đầu màn hình chưa kịp nhận chạm
                    submitPt = findRegisterSubmitButton(xml);
                    tap(submitPt.x, submitPt.y);
                }
            }
            if (!sawStep1 && state != UiState.STEP1_TOKEN_DIALOG) {
                res.success = false;
                res.message = "Không thấy hộp thoại Bước 1 (Token Response) sau khi bấm đăng ký.";
                return res;
            }
        }

        // Xử lý Bước 1: Token Response
        if (state == UiState.STEP1_TOKEN_DIALOG || state == UiState.GENERIC_OK_DIALOG) {
            DialogCheckResult step1Check = evaluateDialogSuccess(xml, true);
            emitLog(logger, "   -> Bước 1 (Token): " + step1Check.summary);

            UiPoint okPt = findOkButton(xml);
            if (okPt != null) {
                tap(okPt.x, okPt.y);
            }
            if (!step1Check.success) {
                res.success = false;
                res.message = "Bước 1 Token thất bại (" + step1Check.summary + ")";
                return res;
            }

            // Chờ Bước 2: Topic Response (quét nhanh mỗi 700ms, tối đa ~18 giây)
            for (int attempt = 1; attempt <= 16; attempt++) {
                sleepQuietly(700);
                xml = dumpUiXml();
                state = detectScreenState(xml);

                if (state == UiState.STEP2_TOPIC_DIALOG || state == UiState.MAIN_OR_OTHER) {
                    break;
                }
                if ((state == UiState.STEP1_TOKEN_DIALOG || state == UiState.GENERIC_OK_DIALOG) && attempt % 3 == 0) {
                    UiPoint retryOk = findOkButton(xml);
                    if (retryOk != null) tap(retryOk.x, retryOk.y);
                }
            }
        }

        // Xử lý Bước 2: Topic Response
        if (state == UiState.STEP2_TOPIC_DIALOG) {
            DialogCheckResult step2Check = evaluateDialogSuccess(xml, false);
            emitLog(logger, "   -> Bước 2 (Topic): " + step2Check.summary);

            UiPoint okPt = findOkButton(xml);
            if (okPt != null) {
                tap(okPt.x, okPt.y);
            }
            if (!step2Check.success) {
                res.success = false;
                res.message = "Bước 2 Topic thất bại (" + step2Check.summary + ")";
                return res;
            }

            sleepQuietly(900);
            xml = dumpUiXml();
            state = detectScreenState(xml);
            if (state == UiState.STEP2_TOPIC_DIALOG || state == UiState.GENERIC_OK_DIALOG) {
                UiPoint retryOk = findOkButton(xml);
                if (retryOk != null) {
                    tap(retryOk.x, retryOk.y);
                    sleepQuietly(900);
                    xml = dumpUiXml();
                    state = detectScreenState(xml);
                }
            }
        }

        if (state == UiState.MAIN_OR_OTHER) {
            res.success = true;
            res.alreadyRegistered = false;
            res.message = "Đã đăng ký thiết bị VNPT ICS thành công và vào màn hình chính!";
            return res;
        }

        res.success = false;
        res.message = "Đăng ký VNPT ICS chưa vào được màn hình chính (trạng thái cuối: " + state.name() + ").";
        return res;
    }

    static List<UiNode> parseNodes(String xmlContent) {
        List<UiNode> nodes = new ArrayList<>();
        if (xmlContent == null || xmlContent.isEmpty()) return nodes;

        Matcher m = NODE_PATTERN.matcher(xmlContent);
        while (m.find()) {
            String raw = m.group();
            String cls = unescapeXml(extractAttr(ATTR_CLASS, raw));
            String text = unescapeXml(extractAttr(ATTR_TEXT, raw));
            String desc = unescapeXml(extractAttr(ATTR_DESC, raw));
            boolean clickable = "true".equalsIgnoreCase(extractAttr(ATTR_CLICKABLE, raw));

            int x1 = 0, y1 = 0, x2 = 0, y2 = 0;
            Matcher bm = ATTR_BOUNDS.matcher(raw);
            if (bm.find()) {
                x1 = Integer.parseInt(bm.group(1));
                y1 = Integer.parseInt(bm.group(2));
                x2 = Integer.parseInt(bm.group(3));
                y2 = Integer.parseInt(bm.group(4));
            }
            nodes.add(new UiNode(cls, text, desc, clickable, x1, y1, x2, y2));
        }
        return nodes;
    }

    static UiState detectScreenState(String xmlContent) {
        List<UiNode> nodes = parseNodes(xmlContent);
        if (nodes.isEmpty()) {
            return UiState.EMPTY_OR_LOADING;
        }

        String combined = collectCombinedText(nodes).toLowerCase(Locale.ROOT);
        boolean hasOkBtn = findOkButton(xmlContent) != null;

        if (combined.contains("token response") || combined.contains("bước 1")) {
            return UiState.STEP1_TOKEN_DIALOG;
        }
        if (combined.contains("topic response") || combined.contains("bước 2")) {
            return UiState.STEP2_TOPIC_DIALOG;
        }
        if (hasOkBtn && (combined.contains("tttm-api.vnptics.vn") || combined.contains("status:"))) {
            return combined.contains("trangthaigui") ? UiState.STEP1_TOKEN_DIALOG : UiState.STEP2_TOPIC_DIALOG;
        }
        if (combined.contains("đăng ký thiết bị") || combined.contains("imei gốc thiết bị") || combined.contains("loại thiết bị")) {
            return UiState.REGISTRATION_FORM;
        }
        if (hasOkBtn) {
            return UiState.GENERIC_OK_DIALOG;
        }
        return UiState.MAIN_OR_OTHER;
    }

    static boolean isRegistrationFormReady(String xmlContent) {
        String lower = collectCombinedText(parseNodes(xmlContent)).toLowerCase(Locale.ROOT);
        return lower.contains("htttn ics") || lower.contains("audio box") || lower.contains("vnpt");
    }

    static UiPoint findRegisterSubmitButton(String xmlContent) {
        List<UiNode> nodes = parseNodes(xmlContent);
        int rootW = 1280;
        int rootH = 720;
        if (!nodes.isEmpty()) {
            int maxW = 0;
            int maxH = 0;
            for (UiNode n : nodes) {
                if (n.x2 > maxW) maxW = n.x2;
                if (n.y2 > maxH) maxH = n.y2;
            }
            if (maxW > 0) rootW = maxW;
            if (maxH > 0) rootH = maxH;
        }

        UiNode bestBtn = null;
        for (UiNode n : nodes) {
            if (!n.clickable) continue;
            if (n.width() <= 0 || n.height() <= 0) continue;
            if (n.width() > rootW * 0.25 || n.height() > rootH * 0.25) continue;
            if (n.centerX() >= rootW * 0.78 && n.centerY() >= rootH * 0.72) {
                if (bestBtn == null) {
                    bestBtn = n;
                } else {
                    boolean nIsBtn = "android.widget.Button".equals(n.cls);
                    boolean bIsBtn = "android.widget.Button".equals(bestBtn.cls);
                    if ((nIsBtn && !bIsBtn) || (nIsBtn == bIsBtn && n.area() < bestBtn.area())) {
                        bestBtn = n;
                    }
                }
            }
        }
        if (bestBtn != null) {
            return new UiPoint(bestBtn.centerX(), bestBtn.centerY());
        }

        for (UiNode n : nodes) {
            String t = (n.text + " " + n.desc).toLowerCase(Locale.ROOT);
            if (t.contains("đăng ký thiết bị") && n.height() > 0) {
                return new UiPoint((int) Math.round(rootW * 0.949), n.centerY());
            }
        }

        return new UiPoint((int) Math.round(rootW * 0.949), (int) Math.round(rootH * 0.85));
    }

    static UiPoint findOkButton(String xmlContent) {
        List<UiNode> nodes = parseNodes(xmlContent);
        UiNode fallback = null;
        for (UiNode n : nodes) {
            if (n.width() <= 0 || n.height() <= 0) continue;
            String t = n.text.trim();
            String d = n.desc.trim();
            if ("ok".equalsIgnoreCase(t) || "ok".equalsIgnoreCase(d)) {
                if (n.clickable) {
                    return new UiPoint(n.centerX(), n.centerY());
                }
                if (fallback == null) {
                    fallback = n;
                }
            }
        }
        return fallback != null ? new UiPoint(fallback.centerX(), fallback.centerY()) : null;
    }

    static DialogCheckResult evaluateDialogSuccess(String xmlContent, boolean isStep1) {
        List<UiNode> nodes = parseNodes(xmlContent);
        String combined = collectCombinedText(nodes);
        String lower = combined.toLowerCase(Locale.ROOT);

        Matcher statusMatcher = STATUS_CODE_PATTERN.matcher(combined);
        int statusCode = statusMatcher.find() ? Integer.parseInt(statusMatcher.group(1)) : -1;

        Matcher ttMatcher = TRANG_THAI_GUI_PATTERN.matcher(combined);
        int trangThaiGui = ttMatcher.find() ? Integer.parseInt(ttMatcher.group(1)) : -1;

        boolean hasFailureWord = lower.contains("thất bại")
                || lower.contains("failed")
                || lower.contains("exception");

        boolean ok;
        if (isStep1) {
            boolean statusOk = (statusCode == 200 || statusCode == -1);
            boolean ttOk = (trangThaiGui == 0) || (trangThaiGui == -1 && statusCode == 200);
            ok = statusOk && ttOk && !hasFailureWord;
        } else {
            ok = (statusCode == 200) && !hasFailureWord;
        }

        String summary = buildShortSummary(statusCode, trangThaiGui, combined);
        return new DialogCheckResult(ok, summary);
    }

    private static String buildShortSummary(int statusCode, int trangThaiGui, String combined) {
        StringBuilder sb = new StringBuilder();
        if (statusCode != -1) {
            sb.append("Status ").append(statusCode);
        }
        if (trangThaiGui != -1) {
            if (sb.length() > 0) sb.append(", ");
            sb.append("TrangThaiGui=").append(trangThaiGui);
        }
        if (sb.length() == 0) {
            String trimmed = combined.replaceAll("\\s+", " ").trim();
            return trimmed.length() > 90 ? trimmed.substring(0, 90) + "..." : trimmed;
        }
        return sb.toString();
    }

    private static String collectCombinedText(List<UiNode> nodes) {
        StringBuilder sb = new StringBuilder();
        for (UiNode n : nodes) {
            if (!n.text.isEmpty()) sb.append(n.text).append(" ");
            if (!n.desc.isEmpty()) sb.append(n.desc).append(" ");
        }
        return sb.toString().trim();
    }

    private static String extractAttr(Pattern pattern, String node) {
        Matcher m = pattern.matcher(node);
        return m.find() ? m.group(1) : "";
    }

    private static String unescapeXml(String s) {
        if (s == null || s.isEmpty()) return "";
        return s.replace("&quot;", "\"")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&#10;", "\n");
    }

    private static String resolveInstalledIcsPackage(String pkg, String fallbackPkg) {
        String targetPkg = (pkg != null && pkg.matches("^[a-zA-Z0-9_.]+$"))
                ? pkg
                : "com.app.ics_content_management";
        String fbPkg = (fallbackPkg != null && fallbackPkg.matches("^[a-zA-Z0-9_.]+$"))
                ? fallbackPkg
                : "vnpt.smartcomm.radio";

        if (!DeviceInfo.runRootCommand("pm list packages " + targetPkg + " 2>/dev/null").isEmpty()) {
            return targetPkg;
        }
        if (!fbPkg.equals(targetPkg) && !DeviceInfo.runRootCommand("pm list packages " + fbPkg + " 2>/dev/null").isEmpty()) {
            return fbPkg;
        }
        return "";
    }

    private static String dumpUiXml() {
        return DeviceInfo.dumpUiXmlFast("/data/local/tmp/ics_reg_ui.xml");
    }

    private static void tap(int x, int y) {
        DeviceInfo.runRootCommand("input tap " + x + " " + y);
    }

    private static void emitLog(LogSink logger, String message) {
        if (logger != null) {
            logger.log(message);
        }
    }

    private static void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
