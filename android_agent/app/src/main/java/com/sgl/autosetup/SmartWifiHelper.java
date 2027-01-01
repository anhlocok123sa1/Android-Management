package com.sgl.autosetup;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Bộ điều khiển tự động tắt Wi-Fi 2.4G trên trang quản trị module 4G
 * "Smart Wifi System" (http://192.168.8.1).
 */
public class SmartWifiHelper {

    public static final String DEFAULT_ROUTER_URL = "http://192.168.8.1";
    public static final String DEFAULT_ROUTER_HOST = "192.168.8.1";
    public static final String DEFAULT_ADMIN_PASSWORD = "admin";
    private static final int API_CONNECT_TIMEOUT_MS = 2500;
    private static final int API_READ_TIMEOUT_MS = 3500;
    private static final int API_MAX_RESPONSE_BYTES = 16 * 1024;

    public enum ApiStatus {
        DISABLED_NOW,
        ALREADY_DISABLED,
        AUTH_FAILED,
        UNSUPPORTED,
        API_ERROR
    }

    public static final class ApiResult {
        public final ApiStatus status;
        public final String detail;

        public ApiResult(ApiStatus status, String detail) {
            this.status = status;
            this.detail = detail == null ? "" : detail;
        }

        public boolean isSuccess() {
            return status == ApiStatus.DISABLED_NOW || status == ApiStatus.ALREADY_DISABLED;
        }
    }

    private static final class HttpReply {
        final int code;
        final String body;

        HttpReply(int code, String body) {
            this.code = code;
            this.body = body;
        }
    }

    public enum StepStatus {
        WAITING,
        LOGIN_SUBMITTED,
        OPENING_WIFI_MENU,
        OPENING_24G_MENU,
        UNCHECKED_ENABLE_WIFI,
        CLICKED_SAVE,
        SAVE_SUCCESSFUL,
        ALREADY_DISABLED
    }

    public static boolean isTerminalSuccess(StepStatus status) {
        return status == StepStatus.SAVE_SUCCESSFUL || status == StepStatus.ALREADY_DISABLED;
    }

    /**
     * Tắt nhanh Wi-Fi 2.4G qua API /protocol.csp? của mạch 4G Huasifei (không cần mở WebView).
     */
    public static ApiResult disableWifi24gViaApi(String password) {
        if (!isAllowedRouterUrl(DEFAULT_ROUTER_URL)) {
            return new ApiResult(ApiStatus.UNSUPPORTED, "router url rejected");
        }
        return disableWifi24gViaApi(DEFAULT_ROUTER_URL, password);
    }

    static ApiResult disableWifi24gViaApi(String routerBaseUrl, String password) {
        if (routerBaseUrl == null || routerBaseUrl.trim().isEmpty()) {
            return new ApiResult(ApiStatus.UNSUPPORTED, "empty router url");
        }
        String base = routerBaseUrl.trim().replaceAll("/+$", "");
        String endpoint = base + "/protocol.csp?";
        String pass = (password == null || password.isEmpty()) ? DEFAULT_ADMIN_PASSWORD : password;
        Map<String, String> cookies = new LinkedHashMap<>();

        try {
            // lighttpd/1.4.32 trả body rỗng nếu POST /protocol.csp mất dấu '?' cuối URL trên Android HttpURLConnection
            String mathParam = "math=" + Math.random();
            String loginBody = "fname=system&opt=login&function=set&name=admin&password="
                    + URLEncoder.encode(pass, "UTF-8")
                    + "&" + mathParam;
            HttpReply loginReply = postForm(endpoint + mathParam, loginBody, cookies);
            JSONObject loginJson = parseErrorJson(loginReply);
            if (loginJson == null) {
                return new ApiResult(ApiStatus.UNSUPPORTED, "login HTTP " + loginReply.code + " len=" + loginReply.body.length());
            }
            int loginErr = loginJson.getInt("error");
            if (loginErr == 10001) {
                return new ApiResult(ApiStatus.AUTH_FAILED, "sai mật khẩu admin (error=10001)");
            }
            if (loginErr != 0) {
                return new ApiResult(ApiStatus.API_ERROR, "login error=" + loginErr);
            }
            if (!cookies.containsKey("lstatus")) {
                cookies.put("lstatus", "true");
            }

            HttpReply getReply = postForm(
                    endpoint + "fname=net&opt=wifi_ap&function=get&math=" + Math.random(),
                    "",
                    cookies
            );
            JSONObject getJson = parseErrorJson(getReply);
            if (getJson == null) {
                return new ApiResult(ApiStatus.UNSUPPORTED, "wifi_ap get HTTP " + getReply.code + " len=" + getReply.body.length());
            }
            int getErr = getJson.getInt("error");
            if (getErr != 0) {
                return new ApiResult(ApiStatus.API_ERROR, "wifi_ap get error=" + getErr);
            }
            String enabledVal = getJson.optString("enable", "").trim();
            if ("0".equals(enabledVal)) {
                return new ApiResult(ApiStatus.ALREADY_DISABLED, "enable=0");
            }

            HttpReply setReply = postForm(
                    endpoint + "math=" + Math.random(),
                    "fname=net&opt=wifi_ap&function=set&enable=0",
                    cookies
            );
            JSONObject setJson = parseErrorJson(setReply);
            if (setJson == null) {
                return new ApiResult(ApiStatus.API_ERROR, "wifi_ap set HTTP " + setReply.code + " len=" + setReply.body.length());
            }
            int setErr = setJson.getInt("error");
            if (setErr == 0) {
                return new ApiResult(ApiStatus.DISABLED_NOW, "enable=0 saved");
            }
            return new ApiResult(ApiStatus.API_ERROR, "wifi_ap set error=" + setErr);
        } catch (JSONException e) {
            return new ApiResult(ApiStatus.API_ERROR, "JSON không hợp lệ");
        } catch (IOException e) {
            return new ApiResult(ApiStatus.API_ERROR, "IO: " + e.getMessage());
        }
    }

    private static JSONObject parseErrorJson(HttpReply reply) {
        if (reply == null || reply.code != 200 || reply.body == null) {
            return null;
        }
        try {
            JSONObject obj = new JSONObject(reply.body.trim());
            if (!obj.has("error") || obj.isNull("error") || obj.get("error") instanceof Boolean) {
                return null;
            }
            obj.getInt("error");
            return obj;
        } catch (JSONException e) {
            return null;
        }
    }

    private static HttpReply postForm(String urlStr, String body, Map<String, String> cookies) throws IOException {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setRequestMethod("POST");
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(API_CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(API_READ_TIMEOUT_MS);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
            conn.setRequestProperty("Accept", "application/json, text/plain, */*");
            if (!cookies.isEmpty()) {
                StringBuilder cookieHdr = new StringBuilder();
                for (Map.Entry<String, String> entry : cookies.entrySet()) {
                    if (cookieHdr.length() > 0) cookieHdr.append("; ");
                    cookieHdr.append(entry.getKey()).append("=").append(entry.getValue());
                }
                conn.setRequestProperty("Cookie", cookieHdr.toString());
            }

            byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(payload.length);
            try (OutputStream os = conn.getOutputStream()) {
                if (payload.length > 0) {
                    os.write(payload);
                }
            }

            int code = conn.getResponseCode();
            Map<String, List<String>> headers = conn.getHeaderFields();
            if (headers != null) {
                for (Map.Entry<String, List<String>> h : headers.entrySet()) {
                    if (h.getKey() == null || !"set-cookie".equals(h.getKey().toLowerCase(Locale.ROOT))) {
                        continue;
                    }
                    List<String> values = h.getValue();
                    if (values == null) continue;
                    for (String rawCookie : values) {
                        if (rawCookie == null) continue;
                        String pair = rawCookie.split(";", 2)[0].trim();
                        int eq = pair.indexOf('=');
                        if (eq > 0) {
                            cookies.put(pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
                        }
                    }
                }
            }

            InputStream is = code < 400 ? conn.getInputStream() : conn.getErrorStream();
            String respBody = "";
            if (is != null) {
                try (InputStream in = is; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[1024];
                    int total = 0;
                    int n;
                    while ((n = in.read(buf)) != -1 && total < API_MAX_RESPONSE_BYTES) {
                        int take = Math.min(n, API_MAX_RESPONSE_BYTES - total);
                        out.write(buf, 0, take);
                        total += take;
                    }
                    respBody = out.toString("UTF-8");
                }
            }
            return new HttpReply(code, respBody);
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /**
     * Chỉ cho phép điều hướng và tiêm JS vào đúng origin cục bộ http://192.168.8.1(:80).
     */
    public static boolean isAllowedRouterUrl(String rawUrl) {
        if (rawUrl == null) {
            return false;
        }
        for (int i = 0; i < rawUrl.length(); i++) {
            char c = rawUrl.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return false;
            }
        }
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) {
            return false;
        }
        try {
            URI uri = new URI(trimmed);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            int port = uri.getPort();
            return "http".equalsIgnoreCase(scheme)
                    && uri.getRawUserInfo() == null
                    && DEFAULT_ROUTER_HOST.equals(host)
                    && (port == -1 || port == 80);
        } catch (URISyntaxException e) {
            return false;
        }
    }

    public static StepStatus parseStepStatus(String rawEvalResult) {
        if (rawEvalResult == null) {
            return StepStatus.WAITING;
        }
        String cleaned = rawEvalResult.trim();
        if (cleaned.startsWith("\"") && cleaned.endsWith("\"") && cleaned.length() >= 2) {
            cleaned = cleaned.substring(1, cleaned.length() - 1).trim();
        }
        if (cleaned.isEmpty() || "null".equalsIgnoreCase(cleaned) || "undefined".equalsIgnoreCase(cleaned)) {
            return StepStatus.WAITING;
        }
        try {
            return StepStatus.valueOf(cleaned);
        } catch (IllegalArgumentException e) {
            return StepStatus.WAITING;
        }
    }

    public static String buildAutomationJs(String password) {
        return buildAutomationJs(password, false);
    }

    /**
     * Sinh mã JavaScript tự động thực hiện các bước trên http://192.168.8.1:
     * 1. Đăng nhập với mật khẩu admin (hỗ trợ đăng nhập lại nếu bị hết phiên trước khi bấm Save)
     * 2. Mở menu WiFi Settings -> 2.4G WiFi Settings
     * 3. Bỏ tích Enable Wi-Fi (ưu tiên label[for], chỉ chọn checkbox đang hiển thị)
     * 4. Bấm nút Save chính (cạnh nút Cancel, phía trên bảng 2.4G Multi-SSID Setup)
     * 5. Phát hiện thông báo "Save successful" / "Saved successfully" kể cả khi trang tải lại
     */
    public static String buildAutomationJs(String password, boolean hasClickedSave) {
        String safePass = (password == null ? DEFAULT_ADMIN_PASSWORD : password)
                .replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "")
                .replace("\r", "");
        String clickedSaveLiteral = hasClickedSave ? "true" : "false";

        return "(function() {\n" +
                "  try {\n" +
                "    var PASS = '" + safePass + "';\n" +
                "    var CLICKED_SAVE = " + clickedSaveLiteral + " || !!window.__sglClickedSave;\n" +
                "    var now = Date.now();\n" +
                "    function getAllDocs() {\n" +
                "      var docs = [document];\n" +
                "      var frames = document.querySelectorAll('iframe, frame');\n" +
                "      for (var i = 0; i < frames.length; i++) {\n" +
                "        try {\n" +
                "          var d = frames[i].contentDocument || (frames[i].contentWindow && frames[i].contentWindow.document);\n" +
                "          if (d) docs.push(d);\n" +
                "        } catch (e) {}\n" +
                "      }\n" +
                "      return docs;\n" +
                "    }\n" +
                "    function isVisible(el) {\n" +
                "      if (!el) return false;\n" +
                "      var win = (el.ownerDocument && el.ownerDocument.defaultView) || window;\n" +
                "      var style = win.getComputedStyle ? win.getComputedStyle(el) : el.style;\n" +
                "      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;\n" +
                "      var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : {width: 1, height: 1};\n" +
                "      return rect.width > 0 && rect.height > 0;\n" +
                "    }\n" +
                "    function normText(el) {\n" +
                "      if (!el) return '';\n" +
                "      var t = (el.tagName === 'INPUT' || el.tagName === 'BUTTON') ? (el.value || el.innerText || el.textContent || '') : (el.innerText || el.textContent || '');\n" +
                "      return String(t).replace(/\\s+/g, ' ').trim();\n" +
                "    }\n" +
                "    function setInputValue(input, val) {\n" +
                "      input.focus();\n" +
                "      var win = (input.ownerDocument && input.ownerDocument.defaultView) || window;\n" +
                "      var proto = win.HTMLInputElement && win.HTMLInputElement.prototype;\n" +
                "      var setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;\n" +
                "      if (setter && setter.set) { setter.set.call(input, val); } else { input.value = val; }\n" +
                "      ['input', 'change', 'keydown', 'keyup', 'blur'].forEach(function(ev) {\n" +
                "        input.dispatchEvent(new Event(ev, {bubbles: true}));\n" +
                "      });\n" +
                "    }\n" +
                "    function findEnableWifiCheckbox(doc) {\n" +
                "      var allEls = doc.querySelectorAll('td, th, label, span, div, p');\n" +
                "      for (var i = 0; i < allEls.length; i++) {\n" +
                "        var el = allEls[i];\n" +
                "        var t = normText(el).toLowerCase();\n" +
                "        if ((t === 'enable wi-fi' || t === 'enable wifi') && isVisible(el)) {\n" +
                "          if (el.tagName === 'LABEL') {\n" +
                "            var forId = el.getAttribute('for');\n" +
                "            if (forId) {\n" +
                "              var byId = doc.getElementById(forId);\n" +
                "              if (byId && byId.tagName === 'INPUT' && (byId.type || '').toLowerCase() === 'checkbox' && isVisible(byId)) {\n" +
                "                return byId;\n" +
                "              }\n" +
                "            }\n" +
                "          }\n" +
                "          var container = el.parentElement;\n" +
                "          for (var up = 0; up < 4 && container; up++) {\n" +
                "            var cbs = container.querySelectorAll('input[type=\"checkbox\"]');\n" +
                "            if (cbs.length >= 1 && cbs.length <= 3) {\n" +
                "              for (var c = 0; c < cbs.length; c++) {\n" +
                "                if (isVisible(cbs[c])) {\n" +
                "                  return cbs[c];\n" +
                "                }\n" +
                "              }\n" +
                "            }\n" +
                "            container = container.parentElement;\n" +
                "          }\n" +
                "        }\n" +
                "      }\n" +
                "      return null;\n" +
                "    }\n" +
                "    var docs = getAllDocs();\n" +
                "\n" +
                "    // 1. Kiểm tra thông báo lưu thành công (giữ được trạng thái sau khi trang tải lại nhờ CLICKED_SAVE từ Java)\n" +
                "    for (var dIdx = 0; dIdx < docs.length; dIdx++) {\n" +
                "      var bodyText = (docs[dIdx].body && docs[dIdx].body.innerText) ? docs[dIdx].body.innerText : '';\n" +
                "      var lowerBody = bodyText.toLowerCase();\n" +
                "      if (CLICKED_SAVE && (lowerBody.indexOf('save successful') !== -1 || lowerBody.indexOf('saved successfully') !== -1)) {\n" +
                "        return 'SAVE_SUCCESSFUL';\n" +
                "      }\n" +
                "    }\n" +
                "\n" +
                "    // 2. Kiểm tra màn hình Login (cho phép đăng nhập lại nếu hết phiên trước khi bấm Save)\n" +
                "    if (!CLICKED_SAVE) {\n" +
                "      for (var dIdx = 0; dIdx < docs.length; dIdx++) {\n" +
                "        var doc = docs[dIdx];\n" +
                "        var hasWifiMenu = doc.body && doc.body.innerText && doc.body.innerText.indexOf('WiFi Settings') !== -1;\n" +
                "        if (!hasWifiMenu && !findEnableWifiCheckbox(doc)) {\n" +
                "          var passInput = doc.querySelector('input[type=\"password\"]') || doc.querySelector('input[placeholder*=\"password\" i]');\n" +
                "          if (passInput && isVisible(passInput)) {\n" +
                "            if (window.__sglLoginTime && (now - window.__sglLoginTime < 1800)) {\n" +
                "              return 'WAITING';\n" +
                "            }\n" +
                "            setInputValue(passInput, PASS);\n" +
                "            var candidates = doc.querySelectorAll('button, input[type=\"button\"], input[type=\"submit\"], a, div, span');\n" +
                "            for (var i = 0; i < candidates.length; i++) {\n" +
                "              var el = candidates[i];\n" +
                "              if (isVisible(el) && normText(el).toLowerCase() === 'login') {\n" +
                "                window.__sglLoginTime = now;\n" +
                "                window.__sglPanelSeenAt = 0;\n" +
                "                window.__sglUncheckedStreak = 0;\n" +
                "                window.__sglCheckboxRef = null;\n" +
                "                el.click();\n" +
                "                return 'LOGIN_SUBMITTED';\n" +
                "              }\n" +
                "            }\n" +
                "          }\n" +
                "        }\n" +
                "      }\n" +
                "    }\n" +
                "\n" +
                "    // 3. Kiểm tra nếu đã mở bảng 2.4G WiFi Settings (có dòng Enable Wi-Fi)\n" +
                "    var foundAnyPanel = false;\n" +
                "    for (var dIdx = 0; dIdx < docs.length; dIdx++) {\n" +
                "      var doc = docs[dIdx];\n" +
                "      var enableWifiCheckbox = findEnableWifiCheckbox(doc);\n" +
                "      if (enableWifiCheckbox && isVisible(enableWifiCheckbox)) {\n" +
                "        foundAnyPanel = true;\n" +
                "        if (!window.__sglPanelSeenAt || window.__sglCheckboxRef !== enableWifiCheckbox) {\n" +
                "          window.__sglPanelSeenAt = now;\n" +
                "          window.__sglCheckboxRef = enableWifiCheckbox;\n" +
                "          window.__sglUncheckedStreak = 0;\n" +
                "          return 'WAITING';\n" +
                "        }\n" +
                "        if (CLICKED_SAVE) {\n" +
                "          return 'WAITING';\n" +
                "        }\n" +
                "        if (enableWifiCheckbox.checked) {\n" +
                "          window.__sglUncheckedStreak = 0;\n" +
                "          if (now - window.__sglPanelSeenAt < 300) {\n" +
                "            return 'WAITING';\n" +
                "          }\n" +
                "          window.__sglUncheckedByUs = true;\n" +
                "          window.__sglUncheckedAt = now;\n" +
                "          enableWifiCheckbox.click();\n" +
                "          if (enableWifiCheckbox.checked) {\n" +
                "            enableWifiCheckbox.checked = false;\n" +
                "            enableWifiCheckbox.dispatchEvent(new Event('change', {bubbles: true}));\n" +
                "            enableWifiCheckbox.dispatchEvent(new Event('click', {bubbles: true}));\n" +
                "          }\n" +
                "          return 'UNCHECKED_ENABLE_WIFI';\n" +
                "        }\n" +
                "        if (!window.__sglUncheckedByUs) {\n" +
                "          window.__sglUncheckedStreak = (window.__sglUncheckedStreak || 0) + 1;\n" +
                "          if ((now - window.__sglPanelSeenAt >= 1500) && (window.__sglUncheckedStreak >= 4)) {\n" +
                "            return 'ALREADY_DISABLED';\n" +
                "          }\n" +
                "          return 'WAITING';\n" +
                "        }\n" +
                "        // Nếu vừa bỏ tích, đợi 250ms cho giao diện thu gọn rồi bấm Save\n" +
                "        if (window.__sglUncheckedAt && (now - window.__sglUncheckedAt < 250)) {\n" +
                "          return 'WAITING';\n" +
                "        }\n" +
                "        // Tìm nút Save chính của 2.4G WiFi Settings (ưu tiên nút Save nằm cùng hàng với Cancel, trước 2.4G Multi-SSID Setup)\n" +
                "        var btns = doc.querySelectorAll('button, input[type=\"button\"], input[type=\"submit\"], a, div, span');\n" +
                "        var saveNextToCancel = null;\n" +
                "        var firstSaveBtn = null;\n" +
                "        for (var b = 0; b < btns.length; b++) {\n" +
                "          var btn = btns[b];\n" +
                "          if (!isVisible(btn)) continue;\n" +
                "          if (normText(btn).toLowerCase() === 'save') {\n" +
                "            if (!firstSaveBtn) firstSaveBtn = btn;\n" +
                "            var p = btn.parentElement;\n" +
                "            for (var level = 0; level < 3 && p; level++) {\n" +
                "              var pText = (p.innerText || p.textContent || '').toLowerCase();\n" +
                "              if (pText.indexOf('cancel') !== -1 && pText.indexOf('2.4g multi-ssid setup') === -1) {\n" +
                "                saveNextToCancel = btn;\n" +
                "                break;\n" +
                "              }\n" +
                "              p = p.parentElement;\n" +
                "            }\n" +
                "            if (saveNextToCancel) break;\n" +
                "          }\n" +
                "        }\n" +
                "        var targetSave = saveNextToCancel || firstSaveBtn;\n" +
                "        if (targetSave) {\n" +
                "          window.__sglClickedSave = true;\n" +
                "          window.__sglSaveTime = now;\n" +
                "          targetSave.click();\n" +
                "          return 'CLICKED_SAVE';\n" +
                "        }\n" +
                "      }\n" +
                "    }\n" +
                "    if (!foundAnyPanel) {\n" +
                "      window.__sglUncheckedStreak = 0;\n" +
                "      window.__sglCheckboxRef = null;\n" +
                "    }\n" +
                "\n" +
                "    // 4. Mở menu WiFi Settings -> 2.4G WiFi Settings ở thanh bên trái\n" +
                "    if (!CLICKED_SAVE) {\n" +
                "      for (var dIdx = 0; dIdx < docs.length; dIdx++) {\n" +
                "        var doc = docs[dIdx];\n" +
                "        var navEls = doc.querySelectorAll('a, li, div, span, p, td');\n" +
                "        for (var i = 0; i < navEls.length; i++) {\n" +
                "          var el = navEls[i];\n" +
                "          if (isVisible(el) && normText(el).toLowerCase() === '2.4g wifi settings') {\n" +
                "            if (!window.__sglClick24gTime || (now - window.__sglClick24gTime > 1500)) {\n" +
                "              window.__sglClick24gTime = now;\n" +
                "              window.__sglPanelSeenAt = 0;\n" +
                "              window.__sglUncheckedStreak = 0;\n" +
                "              window.__sglCheckboxRef = null;\n" +
                "              el.click();\n" +
                "              return 'OPENING_24G_MENU';\n" +
                "            }\n" +
                "            return 'WAITING';\n" +
                "          }\n" +
                "        }\n" +
                "        for (var j = 0; j < navEls.length; j++) {\n" +
                "          var elW = navEls[j];\n" +
                "          var tw = normText(elW).toLowerCase();\n" +
                "          if (isVisible(elW) && (tw === 'wifi settings' || tw === 'wi-fi settings')) {\n" +
                "            if (!window.__sglClickWifiMenuTime || (now - window.__sglClickWifiMenuTime > 1500)) {\n" +
                "              window.__sglClickWifiMenuTime = now;\n" +
                "              elW.click();\n" +
                "              return 'OPENING_WIFI_MENU';\n" +
                "            }\n" +
                "            return 'WAITING';\n" +
                "          }\n" +
                "        }\n" +
                "      }\n" +
                "    }\n" +
                "    return 'WAITING';\n" +
                "  } catch (err) {\n" +
                "    return 'WAITING';\n" +
                "  }\n" +
                "})();";
    }
}
