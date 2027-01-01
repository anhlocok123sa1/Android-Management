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
        MAIN_OR_OTHER,
        UNKNOWN_SCREEN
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
        public final String pkg;
        public final String text;
        public final String desc;
        public final boolean clickable;
        public final int x1;
        public final int y1;
        public final int x2;
        public final int y2;

        public UiNode(String cls, String text, String desc, boolean clickable, int x1, int y1, int x2, int y2) {
            this(cls, "", text, desc, clickable, x1, y1, x2, y2);
        }

        public UiNode(String cls, String pkg, String text, String desc, boolean clickable, int x1, int y1, int x2, int y2) {
            this.cls = cls;
            this.pkg = pkg != null ? pkg : "";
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
    private static final Pattern ATTR_PACKAGE = Pattern.compile("package=\"([^\"]*)\"");
    private static final Pattern ATTR_TEXT = Pattern.compile("text=\"([^\"]*)\"");
    private static final Pattern ATTR_DESC = Pattern.compile("content-desc=\"([^\"]*)\"");
    private static final Pattern ATTR_CLICKABLE = Pattern.compile("clickable=\"([^\"]*)\"");
    private static final Pattern ATTR_BOUNDS = Pattern.compile("bounds=\"\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]\"");
    private static final Pattern STATUS_CODE_PATTERN = Pattern.compile("status\\s*:\\s*(\\d{3})", Pattern.CASE_INSENSITIVE);
    private static final Pattern TRANG_THAI_GUI_PATTERN = Pattern.compile("trangthaigui\\s*:\\s*(-?\\d+)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SAFE_PKG_PATTERN = Pattern.compile("^[a-zA-Z0-9_.]+$");

    public static RegistrationResult registerDevice(Context context, String pkg, String fallbackPkg, LogSink logger) {
        return registerDevice(context, pkg, fallbackPkg, null, logger);
    }

    public static RegistrationResult registerDevice(Context context, String pkg, String fallbackPkg,
                                                    String preCapturedXml, LogSink logger) {
        return registerDevice(context, pkg, fallbackPkg, preCapturedXml, null, logger);
    }

    public static RegistrationResult registerDevice(Context context, String pkg, String fallbackPkg,
                                                    String preCapturedXml, List<UiNode> preCapturedNodes, LogSink logger) {
        RegistrationResult res = new RegistrationResult();
        String safePrePkg = (pkg != null && SAFE_PKG_PATTERN.matcher(pkg.trim()).matches()) ? pkg.trim() : "";
        boolean hasPreNodes = preCapturedNodes != null && !preCapturedNodes.isEmpty();
        boolean hasPreXml = preCapturedXml != null && !preCapturedXml.isEmpty();
        boolean usedPreCaptured = hasPreNodes || hasPreXml;
        String targetPkg = (usedPreCaptured && !safePrePkg.isEmpty())
                ? safePrePkg
                : resolveInstalledIcsPackage(pkg, fallbackPkg);
        if (targetPkg.isEmpty() || !SAFE_PKG_PATTERN.matcher(targetPkg).matches()) {
            res.success = false;
            res.message = "Ứng dụng VNPT ICS chưa được cài đặt trên thiết bị.";
            return res;
        }

        List<UiNode> nodes = hasPreNodes
                ? preCapturedNodes
                : (hasPreXml ? parseNodes(preCapturedXml) : captureUiNodes(targetPkg));
        UiState state = detectScreenState(nodes, targetPkg);
        if (usedPreCaptured && state == UiState.MAIN_OR_OTHER && isConfirmedIcsScreen(nodes, targetPkg)) {
            res.success = true;
            res.alreadyRegistered = true;
            res.message = "Thiết bị ICS đã đăng ký trước đó (đang ở màn hình chính).";
            return res;
        }
        if (state == UiState.EMPTY_OR_LOADING || state == UiState.UNKNOWN_SCREEN
                || (state == UiState.MAIN_OR_OTHER && !usedPreCaptured)) {
            // Đảm bảo app ICS đang ở màn hình trước
            DeviceInfo.runRootCommand("monkey -p " + targetPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");
            boolean ready = DeviceInfo.waitForPackageWindow(targetPkg, 2500L);
            sleepQuietly(ready ? 300 : 900);
            nodes = captureUiNodes(targetPkg);
            state = detectScreenState(nodes, targetPkg);
        }

        if (state == UiState.MAIN_OR_OTHER) {
            sleepQuietly(350);
            nodes = captureUiNodes(targetPkg);
            state = detectScreenState(nodes, targetPkg);
            if (state == UiState.MAIN_OR_OTHER && isConfirmedIcsScreen(nodes, targetPkg)) {
                res.success = true;
                res.alreadyRegistered = true;
                res.message = "Thiết bị ICS đã đăng ký trước đó (đang ở màn hình chính).";
                return res;
            }
            if (state == UiState.MAIN_OR_OTHER) {
                res.success = false;
                res.message = "Không xác nhận được màn hình chính thuộc VNPT ICS (" + targetPkg + ").";
                return res;
            }
        }

        // Nếu vừa mở form Đăng ký, đợi nhanh cho danh sách Site (HTTTN ICS) tải xong (theo deadline 5s)
        if (state == UiState.REGISTRATION_FORM && !isRegistrationFormReady(nodes)) {
            long formDeadlineNs = System.nanoTime() + 5_000_000_000L;
            int formAttempt = 0;
            while (System.nanoTime() < formDeadlineNs) {
                formAttempt++;
                long seq = SglUiAccessService.currentUiSeq();
                waitBeforeNextPoll(seq, formAttempt);
                nodes = captureUiNodes(targetPkg);
                state = detectScreenState(nodes, targetPkg);
                if (isRegistrationFormReady(nodes) || state != UiState.REGISTRATION_FORM) {
                    break;
                }
            }
        }

        boolean completedDialogFlow = false;
        boolean step1Passed = false;
        final long stepDeadlineNs = 18_000_000_000L;
        final long retryTapCooldownNs = 3_500_000_000L;

        if (state == UiState.REGISTRATION_FORM) {
            UiPoint submitPt = findRegisterSubmitButton(nodes);
            emitLog(logger, "   ⏳ Đang bấm nút đăng ký thiết bị (->) tại (" + submitPt.x + ", " + submitPt.y + ")...");
            long seq = SglUiAccessService.currentUiSeq();
            tapSmart(submitPt.x, submitPt.y, targetPkg);
            long lastTapNs = System.nanoTime();
            int retryTaps = 0;

            // Chờ Bước 1: Token Response (nhanh tức thì qua AccessibilityService, fallback uiautomator dump)
            boolean sawStep1 = false;
            long deadlineNs = System.nanoTime() + stepDeadlineNs;
            int attempt = 0;
            while (System.nanoTime() < deadlineNs) {
                attempt++;
                waitBeforeNextPoll(seq, attempt);
                seq = SglUiAccessService.currentUiSeq();
                nodes = captureUiNodes(targetPkg);
                state = detectScreenState(nodes, targetPkg);

                if (state == UiState.STEP1_TOKEN_DIALOG || state == UiState.GENERIC_OK_DIALOG) {
                    sawStep1 = true;
                    break;
                }
                if (state == UiState.STEP2_TOPIC_DIALOG) {
                    sawStep1 = true;
                    step1Passed = true;
                    break;
                }
                if (state == UiState.REGISTRATION_FORM
                        && retryTaps < 2
                        && (System.nanoTime() - lastTapNs) >= retryTapCooldownNs) {
                    submitPt = findRegisterSubmitButton(nodes);
                    tapSmart(submitPt.x, submitPt.y, targetPkg);
                    lastTapNs = System.nanoTime();
                    retryTaps++;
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
            DialogCheckResult step1Check = evaluateDialogSuccess(nodes, true);
            emitLog(logger, "   -> Bước 1 (Token): " + step1Check.summary);

            long seq = SglUiAccessService.currentUiSeq();
            UiPoint okPt = findOkButton(nodes);
            if (okPt != null) {
                tapSmart(okPt.x, okPt.y, targetPkg);
            }
            if (!step1Check.success) {
                res.success = false;
                res.message = "Bước 1 Token thất bại (" + step1Check.summary + ")";
                return res;
            }
            step1Passed = true;
            long lastTapNs = System.nanoTime();
            int retryTaps = 0;

            // Chờ Bước 2: Topic Response (nhanh tức thì qua AccessibilityService, fallback uiautomator dump)
            long deadlineNs = System.nanoTime() + stepDeadlineNs;
            int attempt = 0;
            while (System.nanoTime() < deadlineNs) {
                attempt++;
                waitBeforeNextPoll(seq, attempt);
                seq = SglUiAccessService.currentUiSeq();
                nodes = captureUiNodes(targetPkg);
                state = detectScreenState(nodes, targetPkg);

                if (state == UiState.STEP2_TOPIC_DIALOG || state == UiState.MAIN_OR_OTHER) {
                    break;
                }
                if ((state == UiState.STEP1_TOKEN_DIALOG || state == UiState.GENERIC_OK_DIALOG)
                        && retryTaps < 2
                        && (System.nanoTime() - lastTapNs) >= retryTapCooldownNs) {
                    UiPoint retryOk = findOkButton(nodes);
                    if (retryOk != null) {
                        tapSmart(retryOk.x, retryOk.y, targetPkg);
                        lastTapNs = System.nanoTime();
                        retryTaps++;
                    }
                }
            }
        }

        // Xử lý Bước 2: Topic Response
        if (state == UiState.STEP2_TOPIC_DIALOG) {
            DialogCheckResult step2Check = evaluateDialogSuccess(nodes, false);
            emitLog(logger, "   -> Bước 2 (Topic): " + step2Check.summary);

            UiPoint okPt = findOkButton(nodes);
            if (okPt != null) {
                tapSmart(okPt.x, okPt.y, targetPkg);
            }
            if (!step2Check.success) {
                res.success = false;
                res.message = "Bước 2 Topic thất bại (" + step2Check.summary + ")";
                return res;
            }
            completedDialogFlow = true;

            // Xác nhận nhanh qua file trạng thái ics_home_life_box.gs (~40ms) trước khi fallback dump UI (2.2s)
            boolean usingAcc = SglUiAccessService.isConnected();
            long[] gsPollWaitsMs = usingAcc ? new long[]{150L, 200L, 250L, 350L, 450L} : new long[]{0L, 200L, 300L, 400L, 500L};
            for (long waitMs : gsPollWaitsMs) {
                if (waitMs > 0L) {
                    sleepQuietly(waitMs);
                }
                if (DeviceInfo.isIcsRegisteredInStorage()) {
                    boolean focused = usingAcc
                            ? (isConfirmedIcsScreen(captureUiNodes(targetPkg), targetPkg) || DeviceInfo.isPackageWindowFocused(targetPkg))
                            : DeviceInfo.isPackageWindowFocused(targetPkg);
                    if (focused) {
                        res.success = true;
                        res.alreadyRegistered = false;
                        res.message = "Đã đăng ký thiết bị VNPT ICS thành công và vào màn hình chính!";
                        return res;
                    }
                }
            }

            if (!usingAcc) {
                sleepQuietly(200);
            }
            nodes = captureUiNodes(targetPkg);
            state = detectScreenState(nodes, targetPkg);
            if (state == UiState.STEP2_TOPIC_DIALOG || state == UiState.GENERIC_OK_DIALOG) {
                UiPoint retryOk = findOkButton(nodes);
                if (retryOk != null) {
                    tapSmart(retryOk.x, retryOk.y, targetPkg);
                    sleepQuietly(usingAcc ? 250L : 450L);
                    if (DeviceInfo.isIcsRegisteredInStorage()
                            && (isConfirmedIcsScreen(captureUiNodes(targetPkg), targetPkg) || DeviceInfo.isPackageWindowFocused(targetPkg))) {
                        res.success = true;
                        res.alreadyRegistered = false;
                        res.message = "Đã đăng ký thiết bị VNPT ICS thành công và vào màn hình chính!";
                        return res;
                    }
                    nodes = captureUiNodes(targetPkg);
                    state = detectScreenState(nodes, targetPkg);
                }
            }
        } else if (step1Passed && state == UiState.MAIN_OR_OTHER) {
            // Một số phiên bản ICS tự qua Bước 2 và vào thẳng màn hình chính sau OK Bước 1
            completedDialogFlow = true;
        }

        if (state == UiState.MAIN_OR_OTHER && completedDialogFlow && isConfirmedIcsScreen(nodes, targetPkg)) {
            res.success = true;
            res.alreadyRegistered = false;
            res.message = "Đã đăng ký thiết bị VNPT ICS thành công và vào màn hình chính!";
            return res;
        }

        res.success = false;
        res.message = "Đăng ký VNPT ICS chưa xác nhận vào được màn hình chính của " + targetPkg
                + " (trạng thái cuối: " + state.name() + ", dialogOk=" + completedDialogFlow + ").";
        return res;
    }

    private static long adaptivePollSleepMs(int attempt) {
        if (attempt <= 1) return 0L;
        if (attempt <= 3) return 250L;
        if (attempt <= 6) return 450L;
        return 650L;
    }

    private static boolean isConfirmedIcsScreen(List<UiNode> nodes, String targetPkg) {
        if (xmlContainsPackage(nodes, targetPkg)) {
            return true;
        }
        return DeviceInfo.isPackageWindowFocused(targetPkg);
    }

    static boolean xmlHasAnyPackageAttr(List<UiNode> nodes) {
        if (nodes == null) return false;
        for (UiNode n : nodes) {
            if (n.pkg != null && !n.pkg.isEmpty()) {
                return true;
            }
        }
        return false;
    }

    static boolean xmlContainsPackage(List<UiNode> nodes, String expectedPkg) {
        if (nodes == null || expectedPkg == null || expectedPkg.isEmpty()) return false;
        for (UiNode n : nodes) {
            if (expectedPkg.equals(n.pkg)) {
                return true;
            }
        }
        return false;
    }

    static List<UiNode> parseNodes(String xmlContent) {
        List<UiNode> nodes = new ArrayList<>();
        if (xmlContent == null || xmlContent.isEmpty()) return nodes;

        Matcher m = NODE_PATTERN.matcher(xmlContent);
        while (m.find()) {
            String raw = m.group();
            String cls = unescapeXml(extractAttr(ATTR_CLASS, raw));
            String pkg = unescapeXml(extractAttr(ATTR_PACKAGE, raw));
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
            nodes.add(new UiNode(cls, pkg, text, desc, clickable, x1, y1, x2, y2));
        }
        return nodes;
    }

    static UiState detectScreenState(String xmlContent) {
        return detectScreenState(xmlContent, null);
    }

    static UiState detectScreenState(String xmlContent, String expectedPackage) {
        return detectScreenState(parseNodes(xmlContent), expectedPackage);
    }

    static UiState detectScreenState(List<UiNode> nodes, String expectedPackage) {
        if (nodes == null || nodes.isEmpty()) {
            return UiState.EMPTY_OR_LOADING;
        }

        String combined = collectCombinedText(nodes).toLowerCase(Locale.ROOT);
        boolean hasOkBtn = findOkButton(nodes) != null;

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
        if (expectedPackage != null && !expectedPackage.isEmpty()
                && xmlHasAnyPackageAttr(nodes) && !xmlContainsPackage(nodes, expectedPackage)) {
            return UiState.UNKNOWN_SCREEN;
        }
        if (combined.contains("đang tải") || combined.contains("loading")) {
            return UiState.EMPTY_OR_LOADING;
        }
        return UiState.MAIN_OR_OTHER;
    }

    static boolean isRegistrationFormReady(String xmlContent) {
        return isRegistrationFormReady(parseNodes(xmlContent));
    }

    static boolean isRegistrationFormReady(List<UiNode> nodes) {
        String lower = collectCombinedText(nodes).toLowerCase(Locale.ROOT);
        return lower.contains("htttn ics") || lower.contains("audio box") || lower.contains("vnpt");
    }

    static UiPoint findRegisterSubmitButton(String xmlContent) {
        return findRegisterSubmitButton(parseNodes(xmlContent));
    }

    private static UiPoint findRegisterSubmitButton(List<UiNode> nodes) {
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
        return findOkButton(parseNodes(xmlContent));
    }

    private static UiPoint findOkButton(List<UiNode> nodes) {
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
        return evaluateDialogSuccess(parseNodes(xmlContent), isStep1);
    }

    private static DialogCheckResult evaluateDialogSuccess(List<UiNode> nodes, boolean isStep1) {
        String combined = collectCombinedText(nodes);
        String lower = combined.toLowerCase(Locale.ROOT);

        Integer statusCode = null;
        Matcher statusMatcher = STATUS_CODE_PATTERN.matcher(combined);
        if (statusMatcher.find()) {
            try {
                statusCode = Integer.parseInt(statusMatcher.group(1));
            } catch (NumberFormatException ignored) {
                statusCode = null;
            }
        }

        Integer trangThaiGui = null;
        Matcher ttMatcher = TRANG_THAI_GUI_PATTERN.matcher(combined);
        if (ttMatcher.find()) {
            try {
                trangThaiGui = Integer.parseInt(ttMatcher.group(1));
            } catch (NumberFormatException ignored) {
                trangThaiGui = null;
            }
        }

        boolean hasFailureWord = lower.contains("thất bại")
                || lower.contains("failed")
                || lower.contains("exception");

        boolean ok;
        if (isStep1) {
            boolean statusOk = (statusCode == null || statusCode == 200);
            boolean ttOk = (trangThaiGui != null && trangThaiGui == 0)
                    || (trangThaiGui == null && statusCode != null && statusCode == 200);
            ok = statusOk && ttOk && !hasFailureWord;
        } else {
            ok = (statusCode != null && statusCode == 200) && !hasFailureWord;
        }

        String summary = buildShortSummary(statusCode, trangThaiGui, combined);
        return new DialogCheckResult(ok, summary);
    }

    private static String buildShortSummary(Integer statusCode, Integer trangThaiGui, String combined) {
        StringBuilder sb = new StringBuilder();
        if (statusCode != null) {
            sb.append("Status ").append(statusCode);
        }
        if (trangThaiGui != null) {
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

    private static List<UiNode> captureUiNodes(String expectedPkg) {
        if (SglUiAccessService.isConnected()) {
            List<UiNode> accNodes = SglUiAccessService.captureNodes(expectedPkg);
            if (SglUiAccessService.hasMeaningfulContent(accNodes)) {
                return accNodes;
            }
        }
        return parseNodes(dumpUiXml());
    }

    private static void tapSmart(int x, int y, String expectedPkg) {
        if (SglUiAccessService.isConnected() && SglUiAccessService.clickAt(x, y, expectedPkg)) {
            return;
        }
        tap(x, y);
    }

    private static void waitBeforeNextPoll(long seq, int attempt) {
        if (SglUiAccessService.isConnected()) {
            SglUiAccessService.waitForUiChange(seq, attempt <= 5 ? 120L : 250L);
        } else {
            sleepQuietly(adaptivePollSleepMs(attempt));
        }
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
