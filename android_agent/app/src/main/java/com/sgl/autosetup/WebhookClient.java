package com.sgl.autosetup;

import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.InterruptedIOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.SecureRandom;
import java.security.cert.CertPath;
import java.security.cert.CertPathValidator;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.PKIXParameters;
import java.security.cert.TrustAnchor;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public class WebhookClient {

    private static final MediaType JSON = MediaType.get("application/json; charset=utf-8");
    private static final int REGISTER_MAX_ATTEMPTS = 3;
    private static final long DEFAULT_RETRY_BASE_MS = 1500L;

    // Chứng chỉ gốc công khai của Google Trust Services (GTS Root R1 & R4) dùng làm fallback PKIX
    // khi Android Box bị lỗi đồng hồ hệ thống hoặc thiếu GTS Root trong /system/etc/security/cacerts.
    private static final String GTS_ROOT_R1_PEM =
            "-----BEGIN CERTIFICATE-----\n" +
            "MIIFVzCCAz+gAwIBAgINAgPlk28xsBNJiGuiFzANBgkqhkiG9w0BAQwFADBHMQsw\n" +
            "CQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEU\n" +
            "MBIGA1UEAxMLR1RTIFJvb3QgUjEwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAw\n" +
            "MDAwWjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZp\n" +
            "Y2VzIExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjEwggIiMA0GCSqGSIb3DQEBAQUA\n" +
            "A4ICDwAwggIKAoICAQC2EQKLHuOhd5s73L+UPreVp0A8of2C+X0yBoJx9vaMf/vo\n" +
            "27xqLpeXo4xL+Sv2sfnOhB2x+cWX3u+58qPpvBKJXqeqUqv4IyfLpLGcY9vXmX7w\n" +
            "Cl7raKb0xlpHDU0QM+NOsROjyBhsS+z8CZDfnWQpJSMHobTSPS5g4M/SCYe7zUjw\n" +
            "TcLCeoiKu7rPWRnWr4+wB7CeMfGCwcDfLqZtbBkOtdh+JhpFAz2weaSUKK0Pfybl\n" +
            "qAj+lug8aJRT7oM6iCsVlgmy4HqMLnXWnOunVmSPlk9orj2XwoSPwLxAwAtcvfaH\n" +
            "szVsrBhQf4TgTM2S0yDpM7xSma8ytSmzJSq0SPly4cpk9+aCEI3oncKKiPo4Zor8\n" +
            "Y/kB+Xj9e1x3+naH+uzfsQ55lVe0vSbv1gHR6xYKu44LtcXFilWr06zqkUspzBmk\n" +
            "MiVOKvFlRNACzqrOSbTqn3yDsEB750Orp2yjj32JgfpMpf/VjsPOS+C12LOORc92\n" +
            "wO1AK/1TD7Cn1TsNsYqiA94xrcx36m97PtbfkSIS5r762DL8EGMUUXLeXdYWk70p\n" +
            "aDPvOmbsB4om3xPXV2V4J95eSRQAogB/mqghtqmxlbCluQ0WEdrHbEg8QOB+DVrN\n" +
            "VjzRlwW5y0vtOUucxD/SVRNuJLDWcfr0wbrM7Rv1/oFB2ACYPTrIrnqYNxgFlQID\n" +
            "AQABo0IwQDAOBgNVHQ8BAf8EBAMCAYYwDwYDVR0TAQH/BAUwAwEB/zAdBgNVHQ4E\n" +
            "FgQU5K8rJnEaK0gnhS9SZizv8IkTcT4wDQYJKoZIhvcNAQEMBQADggIBAJ+qQibb\n" +
            "C5u+/x6Wki4+omVKapi6Ist9wTrYggoGxval3sBOh2Z5ofmmWJyq+bXmYOfg6LEe\n" +
            "QkEzCzc9zolwFcq1JKjPa7XSQCGYzyI0zzvFIoTgxQ6KfF2I5DUkzps+GlQebtuy\n" +
            "h6f88/qBVRRiClmpIgUxPoLW7ttXNLwzldMXG+gnoot7TiYaelpkttGsN/H9oPM4\n" +
            "7HLwEXWdyzRSjeZ2axfG34arJ45JK3VmgRAhpuo+9K4l/3wV3s6MJT/KYnAK9y8J\n" +
            "ZgfIPxz88NtFMN9iiMG1D53Dn0reWVlHxYciNuaCp+0KueIHoI17eko8cdLiA6Ef\n" +
            "MgfdG+RCzgwARWGAtQsgWSl4vflVy2PFPEz0tv/bal8xa5meLMFrUKTX5hgUvYU/Z\n" +
            "6tGn6D/Qqc6f1zLXbBwHSs09dR2CQzreExZBfMzQsNhFRAbd03OIozUhfJFfbdT\n" +
            "6u9AWpQKXCBfTkBdYiJ23//OYb2MI3jSNwLgjt7RETeJ9r/tSQdirpLsQBqvFAnZ\n" +
            "0E6yove+7u7Y/9waLd64NnHi/Hm3lCXRSHNboTXns5lndcEZOitHTtNCjv0xyBZm\n" +
            "2tIMPNuzjsmhDYAPexZ3FL//2wmUspO8IFgV6dtxQ/PeEMMA3KgqlbbC1j+Qa3bb\n" +
            "bP6MvPJwNQzcmRk13NfIRmPVNnGuV/u3gm3c\n" +
            "-----END CERTIFICATE-----";

    private static final String GTS_ROOT_R4_PEM =
            "-----BEGIN CERTIFICATE-----\n" +
            "MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD\n" +
            "VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG\n" +
            "A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw\n" +
            "WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz\n" +
            "IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi\n" +
            "AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi\n" +
            "QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR\n" +
            "HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW\n" +
            "BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D\n" +
            "9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8\n" +
            "p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD\n" +
            "-----END CERTIFICATE-----";

    private static final OkHttpClient SHARED_HTTP_CLIENT = new OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(75, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(false)
            .build();

    public static OkHttpClient getSharedHttpClient() {
        return SHARED_HTTP_CLIENT;
    }

    private final OkHttpClient client;
    private final String webhookUrl;
    private final long retryBaseDelayMs;
    private volatile OkHttpClient gtsFallbackClient;
    private volatile long gtsFallbackTimeMs;

    public WebhookClient(String webhookUrl) {
        this(webhookUrl, DEFAULT_RETRY_BASE_MS);
    }

    WebhookClient(String webhookUrl, long retryBaseDelayMs) {
        this.webhookUrl = webhookUrl != null ? webhookUrl.trim() : "";
        this.retryBaseDelayMs = Math.max(0L, retryBaseDelayMs);
        this.client = SHARED_HTTP_CLIENT;
    }

    public static class SystemStatusResult {
        public boolean reachable;
        public boolean systemEnabled;
        public boolean killSwitchEnabled;
        public String message;
    }

    public static class HeartbeatResult {
        public boolean networkOk;
        public boolean systemDisabled;
        public String message;
        public String pendingTaskJson;
    }

    public static class ClaimTaskResult {
        public boolean claimed;
        public boolean systemDisabled;
        public boolean networkOk;
        public String message;
    }

    public static class CompleteTaskResult {
        public boolean success;
        public boolean networkOk;
        public boolean systemDisabled;
        public boolean terminalRejection;
        public String errorCode;
        public String message;
    }

    static boolean shouldLockUiForSystemStatus(SystemStatusResult st) {
        return st == null || !st.reachable || !st.systemEnabled || st.killSwitchEnabled;
    }

    private static final String ALLOWED_SUPABASE_RPC_PATH = "/rest/v1/rpc/sgl_webhook";
    private static final String ALLOWED_GAS_PATH = extractPathOrEmpty(Constants.GAS_EXTERNAL_SYNC_URL);

    private static String extractPathOrEmpty(String rawUrl) {
        try {
            return rawUrl != null ? new URI(rawUrl.trim()).getRawPath() : "";
        } catch (Exception e) {
            return "";
        }
    }

    static boolean isAllowedWebhookUrl(String rawUrl) {
        if (rawUrl == null) return false;
        for (int i = 0; i < rawUrl.length(); i++) {
            char c = rawUrl.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return false;
            }
        }
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty()) return false;
        for (int i = 0; i < trimmed.length(); i++) {
            if (trimmed.charAt(i) == ' ') {
                return false;
            }
        }
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (Exception e) {
            return false;
        }
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"https".equals(scheme)) return false;
        String rawAuthority = uri.getRawAuthority();
        if (uri.getRawUserInfo() != null || (rawAuthority != null && rawAuthority.indexOf('@') >= 0)) {
            return false;
        }
        int port = uri.getPort();
        if (port != -1 && port != 443) {
            return false;
        }
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        String path = uri.getRawPath() != null ? uri.getRawPath() : "";
        if ("ecxzwxjalcifpiuskdty.supabase.co".equals(host)) {
            return ALLOWED_SUPABASE_RPC_PATH.equals(path);
        }
        if ("script.google.com".equals(host)) {
            return !ALLOWED_GAS_PATH.isEmpty() && ALLOWED_GAS_PATH.equals(path);
        }
        return false;
    }

    /**
     * Kiểm tra trạng thái Phích cắm hệ thống (action=get_system_status) siêu nhẹ.
     */
    public SystemStatusResult checkSystemStatus() {
        SystemStatusResult res = new SystemStatusResult();
        res.reachable = false;
        res.systemEnabled = false;
        res.killSwitchEnabled = false;
        res.message = "Không thể kết nối máy chủ kiểm tra trạng thái hệ thống.";
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "get_system_status");
            HttpResult httpRes = postDetailedWithSslRecovery(payload.toString());
            if (!httpRes.networkOk || httpRes.body == null) {
                res.message = httpRes.errorMessage != null ? httpRes.errorMessage : res.message;
                return res;
            }
            String trimmed = httpRes.body.trim();
            if (!trimmed.startsWith("{")) {
                return res;
            }
            JSONObject obj = new JSONObject(trimmed);
            if (!"ok".equalsIgnoreCase(obj.optString("status", ""))) {
                res.message = obj.optString("message", res.message);
                return res;
            }
            JSONObject ks = obj.optJSONObject("kill_switch");
            boolean ksEnabled = (ks != null && ks.optBoolean("enabled", false))
                    || (obj.has("system_enabled") && !obj.optBoolean("system_enabled", true));
            res.reachable = true;
            res.killSwitchEnabled = ksEnabled;
            res.systemEnabled = !ksEnabled;
            res.message = ks != null
                    ? ks.optString("message", "Hệ thống đang tạm ngưng hoạt động.")
                    : obj.optString("message", "");
            return res;
        } catch (Exception e) {
            logError("checkSystemStatus error: " + e.getMessage(), e);
            return res;
        }
    }

    /**
     * Gửi heartbeat, trả về JSON string của pending_task (hoặc null nếu không có)
     */
    public String heartbeat(String mac, String anydeskId, long ramMb, long storageMb,
                            String currentTask, String appVersion, String ip) {
        return heartbeat(mac, anydeskId, ramMb, storageMb, currentTask, appVersion, ip, "", "");
    }

    public String heartbeat(String mac, String anydeskId, long ramMb, long storageMb,
                            String currentTask, String appVersion, String ip,
                            String software, String macIcs) {
        HeartbeatResult hr = heartbeatDetailed(mac, anydeskId, ramMb, storageMb, currentTask, appVersion, ip, software, macIcs);
        return (hr != null && !hr.systemDisabled) ? hr.pendingTaskJson : null;
    }

    public HeartbeatResult heartbeatDetailed(String mac, String anydeskId, long ramMb, long storageMb,
                                             String currentTask, String appVersion, String ip,
                                             String software, String macIcs) {
        HeartbeatResult res = new HeartbeatResult();
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "heartbeat");
            payload.put("mac", mac);
            payload.put("anydesk_id", anydeskId);
            payload.put("ram_mb", ramMb);
            payload.put("storage_mb", storageMb);
            payload.put("current_task", currentTask);
            payload.put("app_version", appVersion);
            payload.put("ip", ip);
            if (software != null && !software.isEmpty()) {
                payload.put("software", software);
            }
            if (macIcs != null && !macIcs.isEmpty()) {
                payload.put("mac_ics", macIcs);
            }

            HttpResult httpRes = postDetailedWithSslRecovery(payload.toString());
            res.networkOk = httpRes.networkOk;
            if (!httpRes.networkOk || httpRes.body == null || httpRes.body.trim().isEmpty()) {
                res.message = httpRes.errorMessage;
                return res;
            }

            JSONObject resp = new JSONObject(httpRes.body.trim());
            String code = resp.optString("code", "");
            if ("SYSTEM_DISABLED".equalsIgnoreCase(code)
                    || (resp.has("system_enabled") && !resp.optBoolean("system_enabled", true))) {
                res.systemDisabled = true;
                res.pendingTaskJson = null;
                res.message = resp.optString("message", "Hệ thống đang tạm ngưng hoạt động.");
                return res;
            }
            if (resp.has("pending_task") && !resp.isNull("pending_task")) {
                res.pendingTaskJson = resp.getJSONObject("pending_task").toString();
            }
            return res;
        } catch (Exception e) {
            logError("heartbeat error: " + e.getMessage(), e);
            return res;
        }
    }

    public static class SyncBoxResult {
        public boolean success;
        public boolean systemDisabled;
        public boolean matchedByAnydesk;
        public String mac;
        public String anydeskId;
        public String iotId;
        public String project;
        public String software;
        public String macIcs;
        public String message;
    }

    /**
     * Tự động tìm mã AnyDesk của Box cũ trên Google Sheet theo từng dự án,
     * đồng bộ MAC thật, phần mềm đang sử dụng (Radio 3.6 / 1.66 / 2.0 / VNPT ICS) và trạng thái Online.
     */
    public SyncBoxResult syncOldBoxByAnydesk(String mac, String anydeskId, String detectedSoftware,
                                             String macIcs, String appVersion, long storageMb,
                                             long ramMb, String ip) {
        String defaultSoftware = (detectedSoftware != null && !detectedSoftware.isEmpty()) ? detectedSoftware : "Radio 3.6";
        String cleanAd = anydeskId != null ? anydeskId.replaceAll("[\\s\\-]", "").trim() : "";

        try {
            JSONObject regPayload = new JSONObject();
            regPayload.put("action", "register_device");
            regPayload.put("mac", mac);
            regPayload.put("anydesk_id", cleanAd);
            regPayload.put("software", defaultSoftware);
            regPayload.put("status", "online");
            if (appVersion != null && !appVersion.isEmpty()) regPayload.put("app_version", appVersion);
            if (storageMb > 0) regPayload.put("storage_mb", storageMb);
            if (macIcs != null && !macIcs.isEmpty()) {
                regPayload.put("mac_ics", macIcs);
                regPayload.put("ics_code", macIcs);
            }

            return postRegisterDeviceWithRetry(regPayload, "Kho thiết bị", defaultSoftware, macIcs);
        } catch (Exception e) {
            SyncBoxResult res = new SyncBoxResult();
            res.project = "Kho thiết bị";
            res.software = defaultSoftware;
            res.macIcs = macIcs != null ? macIcs : "";
            res.success = false;
            res.message = "Lỗi đồng bộ: " + e.getMessage();
            logError("syncOldBoxByAnydesk error: " + e.getMessage(), e);
            return res;
        }
    }

    /**
     * Gửi đăng ký thiết bị theo dự án (Giai đoạn 1 / Giai đoạn 2: Radio 3.6, Radio 1.66, VNPT ICS)
     * bằng OkHttp + retry tự động và xác thực JSON từ Google Sheet.
     */
    public SyncBoxResult registerProjectDevice(String mac, String anydeskId, String sheetName,
                                               String software, String macIcs, String appVersion, long storageMb) {
        String defaultSoftware = (software != null && !software.isEmpty()) ? software : "Radio 3.6";
        String cleanAd = anydeskId != null ? anydeskId.replaceAll("[\\s\\-]", "").trim() : "";

        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "register_device");
            payload.put("mac", mac);
            payload.put("anydesk_id", cleanAd);
            payload.put("project", "Kho thiết bị");
            payload.put("software", defaultSoftware);
            payload.put("status", "online");
            payload.put("sheet_name", sheetName);
            payload.put("sheet_type", "ICS".equals(sheetName) ? "ICS" : "MAIN");
            if (appVersion != null && !appVersion.isEmpty()) payload.put("app_version", appVersion);
            if (storageMb > 0) payload.put("storage_mb", storageMb);
            if (macIcs != null && !macIcs.isEmpty()) {
                payload.put("mac_ics", macIcs);
                payload.put("ics_code", macIcs);
            }

            return postRegisterDeviceWithRetry(payload, "Kho thiết bị", defaultSoftware, macIcs);
        } catch (Exception e) {
            SyncBoxResult res = new SyncBoxResult();
            res.project = "Kho thiết bị";
            res.software = defaultSoftware;
            res.macIcs = macIcs != null ? macIcs : "";
            res.success = false;
            res.message = "Lỗi gửi dữ liệu: " + e.getMessage();
            logError("registerProjectDevice error: " + e.getMessage(), e);
            return res;
        }
    }

    private SyncBoxResult postRegisterDeviceWithRetry(JSONObject payload, String defaultProject,
                                                      String defaultSoftware, String expectedMacIcs) {
        SyncBoxResult res = new SyncBoxResult();
        res.project = defaultProject;
        res.software = defaultSoftware;
        res.macIcs = expectedMacIcs != null ? expectedMacIcs : "";

        if (webhookUrl.isEmpty() || webhookUrl.contains("DAN_LINK_GOOGLE_SCRIPT")) {
            res.success = false;
            res.message = "Chưa cấu hình URL Google Apps Script.";
            return res;
        }

        String lastFailure = "Phản hồi không hợp lệ từ Google Sheet";
        for (int attempt = 1; attempt <= REGISTER_MAX_ATTEMPTS; attempt++) {
            HttpResult httpRes = postDetailedWithSslRecovery(payload.toString());

            if (!httpRes.networkOk) {
                lastFailure = httpRes.errorMessage;
            } else if (httpRes.httpCode >= 500 || httpRes.httpCode == 429) {
                lastFailure = "Google Sheet phản hồi HTTP " + httpRes.httpCode;
            } else if (httpRes.body == null || httpRes.body.trim().isEmpty()) {
                lastFailure = "Google Sheet trả về phản hồi rỗng (HTTP " + httpRes.httpCode + ")";
            } else {
                String trimmed = httpRes.body.trim();
                if (trimmed.startsWith("{")) {
                    try {
                        JSONObject regResp = new JSONObject(trimmed);
                        String status = regResp.optString("status", "");
                        if ("ok".equalsIgnoreCase(status)) {
                            String serverMac = regResp.optString("mac", "");
                            String serverAd = regResp.optString("anydesk_id", "");
                            String serverIot = regResp.optString("iot_id", "");
                            String serverProj = regResp.optString("project", "");
                            String serverSoft = regResp.optString("software", "");
                            String serverIcs = regResp.optString("mac_ics", "");
                            if (!serverMac.isEmpty()) res.mac = serverMac;
                            if (!serverAd.isEmpty()) res.anydeskId = serverAd;
                            if (!serverIot.isEmpty()) res.iotId = serverIot;
                            if (!serverProj.isEmpty()) res.project = serverProj;
                            if (!serverSoft.isEmpty()) res.software = serverSoft;
                            if (!serverIcs.isEmpty()) res.macIcs = serverIcs;
                            res.matchedByAnydesk = regResp.optBoolean("matched_by_anydesk", false)
                                    || (!serverProj.isEmpty() && !"Kho thiết bị".equals(serverProj));
                            res.success = true;
                            res.message = "Đã đồng bộ thành công lên dự án: " + res.project;

                            // Nếu đang đồng bộ trực tiếp lên Supabase, tự động chuyển tiếp MAC thật + Mã ICS sang cầu nối Google Sheet Ngoài
                            if (isSupabaseRpcUrl(webhookUrl) && Constants.GAS_EXTERNAL_SYNC_URL != null && !Constants.GAS_EXTERNAL_SYNC_URL.isEmpty()) {
                                String syncMac = (res.mac != null && !res.mac.isEmpty()) ? res.mac : payload.optString("mac", "");
                                String syncAd = (res.anydeskId != null && !res.anydeskId.isEmpty()) ? res.anydeskId : payload.optString("anydesk_id", "");
                                String syncIcs = (res.macIcs != null && !res.macIcs.isEmpty()) ? res.macIcs : payload.optString("mac_ics", "");
                                String syncIot = res.iotId != null ? res.iotId : "";
                                String syncProj = res.project != null ? res.project : "";
                                triggerExternalSheetSyncAsync(syncMac, syncAd, syncIot, syncIcs, syncProj);
                            }
                            return res;
                        }

                        String serverCode = regResp.optString("code", "").trim();
                        String serverMsg = regResp.optString("message", "").trim();
                        if ("SYSTEM_DISABLED".equalsIgnoreCase(serverCode)) {
                            res.success = false;
                            res.systemDisabled = true;
                            res.message = serverMsg.isEmpty() ? "Hệ thống đang tạm ngưng hoạt động." : serverMsg;
                            return res;
                        }
                        lastFailure = serverMsg.isEmpty()
                                ? ("Google Sheet trả về trạng thái '" + status + "'")
                                : serverMsg;
                        if (!isTransientServerMessage(serverMsg)) {
                            res.success = false;
                            res.message = lastFailure;
                            return res;
                        }
                    } catch (Exception parseEx) {
                        lastFailure = "Lỗi phân tích JSON từ Google Sheet: " + parseEx.getMessage();
                    }
                } else {
                    lastFailure = "Google Sheet không trả về JSON (HTTP " + httpRes.httpCode + ")";
                }
            }

            if (attempt < REGISTER_MAX_ATTEMPTS && retryBaseDelayMs > 0L) {
                try {
                    Thread.sleep(retryBaseDelayMs * attempt);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }

        res.success = false;
        res.message = lastFailure;
        return res;
    }

    private static boolean isTransientServerMessage(String msg) {
        if (msg == null) return false;
        String lower = msg.toLowerCase(Locale.ROOT);
        return lower.contains("bận")
                || lower.contains("busy")
                || lower.contains("timeout")
                || lower.contains("thử lại")
                || lower.contains("try again")
                || lower.contains("giới hạn");
    }

    /**
     * Claim task, trả về kết quả chi tiết (kèm cờ systemDisabled khi bật Phích cắm).
     */
    public ClaimTaskResult claimTaskDetailed(String mac, String taskId) {
        ClaimTaskResult res = new ClaimTaskResult();
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "claim_task");
            payload.put("mac", mac);
            payload.put("task_id", taskId);

            HttpResult httpRes = postDetailedWithSslRecovery(payload.toString());
            res.networkOk = httpRes.networkOk;
            if (!httpRes.networkOk || httpRes.body == null || httpRes.body.trim().isEmpty()) {
                res.message = httpRes.errorMessage != null ? httpRes.errorMessage : "Không thể kết nối máy chủ.";
                return res;
            }

            JSONObject resp = new JSONObject(httpRes.body.trim());
            String code = resp.optString("code", "");
            if ("SYSTEM_DISABLED".equalsIgnoreCase(code)
                    || (resp.has("system_enabled") && !resp.optBoolean("system_enabled", true))) {
                res.systemDisabled = true;
                res.claimed = false;
                res.message = resp.optString("message", "Hệ thống đang tạm ngưng hoạt động.");
                return res;
            }
            res.claimed = "ok".equalsIgnoreCase(resp.optString("status", ""));
            res.message = resp.optString("message", "");
            return res;
        } catch (Exception e) {
            res.message = e.getMessage();
            logError("claimTask error: " + e.getMessage(), e);
            return res;
        }
    }

    /**
     * Claim task, trả về true nếu thành công
     */
    public boolean claimTask(String mac, String taskId) {
        return claimTaskDetailed(mac, taskId).claimed;
    }

    /**
     * Báo cáo task hoàn thành kèm kết quả chi tiết để caller retry bền vững khi rớt 4G.
     */
    public CompleteTaskResult completeTaskDetailed(String mac, String taskId, String result, boolean success) {
        CompleteTaskResult res = new CompleteTaskResult();
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "complete_task");
            payload.put("mac", mac);
            payload.put("task_id", taskId);
            payload.put("result", result != null ? result : "");
            payload.put("success", success);

            HttpResult httpRes = postDetailedWithSslRecovery(payload.toString());
            res.networkOk = httpRes.networkOk;
            if (!httpRes.networkOk || httpRes.body == null || httpRes.body.trim().isEmpty()) {
                res.message = httpRes.errorMessage != null ? httpRes.errorMessage : "Không thể kết nối máy chủ.";
                return res;
            }

            JSONObject resp = new JSONObject(httpRes.body.trim());
            String code = resp.optString("code", "");
            res.errorCode = code;
            if ("SYSTEM_DISABLED".equalsIgnoreCase(code)
                    || (resp.has("system_enabled") && !resp.optBoolean("system_enabled", true))) {
                res.systemDisabled = true;
                res.success = false;
                res.message = resp.optString("message", "Hệ thống đang tạm ngưng hoạt động.");
                return res;
            }
            res.success = "ok".equalsIgnoreCase(resp.optString("status", ""));
            res.message = resp.optString("message", "");
            if (!res.success) {
                String lowerMsg = res.message.toLowerCase(Locale.ROOT);
                if ("INVALID_STATE".equalsIgnoreCase(code)
                        || "FORBIDDEN".equalsIgnoreCase(code)
                        || "INVALID_MAC".equalsIgnoreCase(code)
                        || (!isTransientServerMessage(res.message)
                        && (lowerMsg.contains("không tìm thấy task")
                        || lowerMsg.contains("thiếu task_id")
                        || lowerMsg.contains("đã kết thúc trước đó")))) {
                    res.terminalRejection = true;
                }
            }
            return res;
        } catch (Exception e) {
            res.message = e.getMessage();
            logError("completeTask error: " + e.getMessage(), e);
            return res;
        }
    }

    /**
     * Báo cáo task hoàn thành
     */
    public void completeTask(String mac, String taskId, String result, boolean success) {
        completeTaskDetailed(mac, taskId, result, success);
    }

    /**
     * Đăng ký thiết bị mới
     */
    public void registerDevice(String mac, String anydeskId) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "register_device");
            payload.put("mac", mac);
            payload.put("anydesk_id", anydeskId);

            post(payload.toString());
        } catch (Exception e) {
            Log.e(Constants.TAG, "registerDevice error: " + e.getMessage(), e);
        }
    }

    /**
     * Lấy danh sách devices (cho PC App, không dùng trong agent)
     */
    public String getDevices() {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "get_devices");
            return post(payload.toString());
        } catch (Exception e) {
            Log.e(Constants.TAG, "getDevices error: " + e.getMessage(), e);
            return null;
        }
    }

    /**
     * Lấy templates
     */
    public String getTemplates() {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "get_templates");
            return post(payload.toString());
        } catch (Exception e) {
            Log.e(Constants.TAG, "getTemplates error: " + e.getMessage(), e);
            return null;
        }
    }

    /**
     * Tạo task mới (cho PC App)
     */
    public String createTask(String templateName, String[] targetMacs) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "create_task");
            payload.put("template_name", templateName);
            JSONArray macsArray = new JSONArray();
            for (String m : targetMacs) macsArray.put(m);
            payload.put("target_macs", macsArray);
            return post(payload.toString());
        } catch (Exception e) {
            Log.e(Constants.TAG, "createTask error: " + e.getMessage(), e);
            return null;
        }
    }

    /**
     * Lưu template
     */
    public boolean saveTemplate(String name, String stepsJson, String description) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("action", "save_template");
            payload.put("template_name", name);
            payload.put("steps_json", stepsJson);
            payload.put("description", description);

            String responseBody = post(payload.toString());
            if (responseBody == null) return false;

            JSONObject resp = new JSONObject(responseBody);
            return "ok".equalsIgnoreCase(resp.optString("status", ""));
        } catch (Exception e) {
            Log.e(Constants.TAG, "saveTemplate error: " + e.getMessage(), e);
            return false;
        }
    }

    // -------------------------------------------------------------------------
    // Internal helper & SSL / Clock recovery
    // -------------------------------------------------------------------------
    private static class HttpResult {
        boolean networkOk;
        boolean sslError;
        int httpCode;
        String body;
        String errorMessage;
    }

    private boolean isHttpsWebhook() {
        return webhookUrl.toLowerCase(Locale.ROOT).startsWith("https://");
    }

    private static boolean isGoogleScriptUrl(String url) {
        if (url == null) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.startsWith("https://script.google.com/")
                || lower.startsWith("https://script.googleusercontent.com/");
    }

    static boolean isSupabaseRpcUrl(String url) {
        if (url == null) return false;
        String lower = url.toLowerCase(Locale.ROOT);
        return lower.contains(".supabase.co/rest/v1/rpc/")
                || lower.contains("/rest/v1/rpc/sgl_webhook");
    }

    private HttpResult postDetailedWithSslRecovery(String jsonBody) {
        if (isHttpsWebhook() && DeviceInfo.isSystemClockSuspect()) {
            DeviceInfo.ensureClockSyncedIfSuspect(false);
        }

        OkHttpClient initialClient = (gtsFallbackClient != null) ? gtsFallbackClient : client;
        HttpResult res = postDetailed(initialClient, jsonBody);

        if (res.sslError && isHttpsWebhook()) {
            long serverTimeMs = DeviceInfo.syncSystemDateTimeBangkok(true).serverTimeMillis;
            if (isGoogleScriptUrl(webhookUrl) || isSupabaseRpcUrl(webhookUrl)) {
                OkHttpClient fallback = getOrBuildGtsFallbackClient(serverTimeMs);
                if (fallback != null) {
                    res = postDetailed(fallback, jsonBody);
                }
            } else if (serverTimeMs > 0L) {
                res = postDetailed(client, jsonBody);
            }
        }
        return res;
    }

    private HttpResult postDetailed(OkHttpClient activeClient, String jsonBody) {
        HttpResult res = new HttpResult();
        try {
            boolean isSupabase = isSupabaseRpcUrl(webhookUrl);
            String wireBody = isSupabase ? ("{\"payload\":" + jsonBody + "}") : jsonBody;
            RequestBody body = RequestBody.create(wireBody, JSON);
            Request.Builder reqBuilder = new Request.Builder()
                    .url(webhookUrl)
                    .post(body);
            if (isSupabase && Constants.SUPABASE_PUBLISHABLE_KEY != null && !Constants.SUPABASE_PUBLISHABLE_KEY.isEmpty()) {
                reqBuilder.header("apikey", Constants.SUPABASE_PUBLISHABLE_KEY);
            }
            Request request = reqBuilder.build();
            try (Response response = activeClient.newCall(request).execute()) {
                res.networkOk = true;
                res.httpCode = response.code();
                if (response.body() != null) {
                    res.body = response.body().string();
                }
            }
        } catch (SSLException e) {
            res.networkOk = false;
            res.sslError = true;
            res.errorMessage = e.getClass().getSimpleName() + ": " + e.getMessage();
            logError("HTTP POST SSL error: " + e.getMessage(), e);
        } catch (InterruptedIOException e) {
            res.networkOk = false;
            res.errorMessage = "Timeout kết nối tới Google Sheet (" + e.getMessage() + ")";
            logError("HTTP POST timeout: " + e.getMessage(), e);
        } catch (Exception e) {
            res.networkOk = false;
            res.errorMessage = e.getClass().getSimpleName() + ": " + e.getMessage();
            logError("HTTP POST error: " + e.getMessage(), e);
        }
        return res;
    }

    static OkHttpClient buildGtsFallbackClient(OkHttpClient baseClient, long referenceTimeMs) {
        try {
            X509TrustManager tm = createGoogleTrustManager(referenceTimeMs);
            SSLContext sslContext = SSLContext.getInstance("TLS");
            sslContext.init(null, new TrustManager[]{tm}, new SecureRandom());
            return baseClient.newBuilder()
                    .sslSocketFactory(sslContext.getSocketFactory(), tm)
                    .build();
        } catch (Exception e) {
            logError("Failed to build GTS fallback SSL client: " + e.getMessage(), e);
            return null;
        }
    }

    private OkHttpClient getOrBuildGtsFallbackClient(long referenceTimeMs) {
        if (gtsFallbackClient != null && (referenceTimeMs <= 0L || gtsFallbackTimeMs > 0L)) {
            return gtsFallbackClient;
        }
        OkHttpClient built = buildGtsFallbackClient(client, referenceTimeMs);
        if (built != null) {
            gtsFallbackTimeMs = referenceTimeMs;
            gtsFallbackClient = built;
        }
        return gtsFallbackClient;
    }

    static X509TrustManager createGoogleTrustManager(long referenceTimeMs) throws Exception {
        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        List<X509Certificate> extraRoots = new ArrayList<>();
        extraRoots.add((X509Certificate) cf.generateCertificate(
                new ByteArrayInputStream(GTS_ROOT_R1_PEM.getBytes(StandardCharsets.US_ASCII))));
        extraRoots.add((X509Certificate) cf.generateCertificate(
                new ByteArrayInputStream(GTS_ROOT_R4_PEM.getBytes(StandardCharsets.US_ASCII))));
        return createPkixTrustManagerWithExtraRoots(extraRoots, referenceTimeMs, true);
    }

    static X509TrustManager createPkixTrustManagerWithExtraRoots(
            List<X509Certificate> extraRoots, long referenceTimeMs, boolean includeSystemStore) throws Exception {
        Set<TrustAnchor> trustAnchors = new HashSet<>();
        List<X509Certificate> issuers = new ArrayList<>();

        if (includeSystemStore) {
            TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            tmf.init((KeyStore) null);
            for (TrustManager tm : tmf.getTrustManagers()) {
                if (tm instanceof X509TrustManager) {
                    X509Certificate[] sysAccepted = ((X509TrustManager) tm).getAcceptedIssuers();
                    if (sysAccepted != null) {
                        for (X509Certificate c : sysAccepted) {
                            trustAnchors.add(new TrustAnchor(c, null));
                            issuers.add(c);
                        }
                    }
                }
            }
        }

        if (extraRoots != null) {
            for (X509Certificate c : extraRoots) {
                trustAnchors.add(new TrustAnchor(c, null));
                issuers.add(c);
            }
        }

        final CertificateFactory cf = CertificateFactory.getInstance("X.509");
        final X509Certificate[] acceptedIssuersArr = issuers.toArray(new X509Certificate[0]);

        return new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("Client auth not supported");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (chain == null || chain.length == 0) {
                    throw new CertificateException("Empty server certificate chain");
                }
                Exception lastEx = null;
                try {
                    validateChainWithAnchors(Arrays.asList(chain), trustAnchors, referenceTimeMs, cf);
                    return;
                } catch (Exception e) {
                    lastEx = e;
                }

                // Nếu chuỗi gửi về có kèm root/cross-sign ở cuối trùng với TrustAnchor, thử cắt phần đuôi đó
                for (int end = chain.length - 1; end >= 1; end--) {
                    if (matchesAnyAnchor(chain[end], trustAnchors)) {
                        try {
                            validateChainWithAnchors(Arrays.asList(chain).subList(0, end), trustAnchors, referenceTimeMs, cf);
                            return;
                        } catch (Exception e) {
                            lastEx = e;
                        }
                    }
                }
                throw new CertificateException("PKIX validation failed: " + (lastEx != null ? lastEx.getMessage() : ""), lastEx);
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return acceptedIssuersArr.clone();
            }
        };
    }

    private static void validateChainWithAnchors(
            List<X509Certificate> certs, Set<TrustAnchor> trustAnchors, long referenceTimeMs, CertificateFactory cf)
            throws Exception {
        CertPath certPath = cf.generateCertPath(certs);
        PKIXParameters params = new PKIXParameters(trustAnchors);
        params.setRevocationEnabled(false);
        if (referenceTimeMs > 0L) {
            params.setDate(new Date(referenceTimeMs));
        }
        CertPathValidator.getInstance("PKIX").validate(certPath, params);
    }

    private static boolean matchesAnyAnchor(X509Certificate cert, Set<TrustAnchor> anchors) {
        for (TrustAnchor anchor : anchors) {
            X509Certificate trusted = anchor.getTrustedCert();
            if (trusted != null
                    && trusted.getSubjectX500Principal().equals(cert.getSubjectX500Principal())
                    && trusted.getPublicKey().equals(cert.getPublicKey())) {
                return true;
            }
        }
        return false;
    }

    private void triggerExternalSheetSyncAsync(final String mac, final String anydeskId,
                                               final String iotId, final String macIcs, final String project) {
        if ((mac == null || mac.isEmpty()) && (macIcs == null || macIcs.isEmpty())) {
            return;
        }
        // Không gửi thật ra Internet khi chạy unit test với localhost
        if (webhookUrl.contains("127.0.0.1") || webhookUrl.contains("localhost")) {
            return;
        }
        new Thread(() -> {
            try {
                JSONObject extPayload = new JSONObject();
                extPayload.put("action", "box_external_sync");
                extPayload.put("mac", mac != null ? mac : "");
                extPayload.put("anydesk_id", anydeskId != null ? anydeskId : "");
                extPayload.put("iot_id", iotId != null ? iotId : "");
                extPayload.put("mac_ics", macIcs != null ? macIcs : "");
                extPayload.put("project", project != null ? project : "");
                WebhookClient gasBridge = new WebhookClient(Constants.GAS_EXTERNAL_SYNC_URL, 1000L);
                gasBridge.post(extPayload.toString());
            } catch (Exception e) {
                logError("triggerExternalSheetSyncAsync warning: " + e.getMessage(), e);
            }
        }, "SGL-ExtSheet-Bridge").start();
    }

    private String post(String jsonBody) {
        HttpResult res = postDetailedWithSslRecovery(jsonBody);
        return res.networkOk ? res.body : null;
    }

    private static void logError(String msg, Throwable t) {
        try {
            Log.e(Constants.TAG, msg, t);
        } catch (Throwable ignored) {
            // Avoid JVM unit test crash when android.util.Log is not mocked
        }
    }
}
