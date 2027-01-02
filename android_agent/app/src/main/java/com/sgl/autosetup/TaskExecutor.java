package com.sgl.autosetup;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.util.Log;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.BufferedReader;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import javax.net.ssl.SSLException;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

public class TaskExecutor {

    private static final String PREFS_NAME = "sgl_agent_prefs";
    static final int MAX_DOWNLOAD_REDIRECTS = 5;
    private static final Pattern SHA256_HEX_PATTERN = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern GOOGLE_DRIVE_ID_PATTERN = Pattern.compile("(?:[?&]id=|/file/d/)([a-zA-Z0-9_-]{20,})");

    private static final Set<String> DEFAULT_ALLOWED_DOWNLOAD_HOSTS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "drive.google.com",
            "drive.usercontent.google.com",
            "docs.google.com",
            "github.com",
            "raw.githubusercontent.com",
            "objects.githubusercontent.com",
            "release-assets.githubusercontent.com",
            "ecxzwxjalcifpiuskdty.supabase.co"
    )));

    private static final List<String> DEFAULT_ALLOWED_DOWNLOAD_SUFFIXES = Collections.singletonList(
            ".googleusercontent.com"
    );

    interface UrlValidator {
        String validate(String rawUrl);
    }

    static final class ApkInfo {
        final String packageName;
        final List<String> signerSha256List;

        ApkInfo(String packageName, List<String> signerSha256List) {
            this.packageName = packageName != null ? packageName : "";
            this.signerSha256List = signerSha256List != null ? signerSha256List : Collections.emptyList();
        }
    }

    interface ApkSignatureInspector {
        ApkInfo inspect(Context context, File apkFile);
    }

    @SuppressWarnings("deprecation")
    private static final ApkSignatureInspector DEFAULT_SIGNER_INSPECTOR = (context, apkFile) -> {
        if (context == null || apkFile == null) {
            return null;
        }
        PackageManager pm = context.getPackageManager();
        if (pm == null) {
            return null;
        }
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo info = pm.getPackageArchiveInfo(apkFile.getAbsolutePath(), flags);
        if (info == null) {
            return null;
        }
        Signature[] signatures = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            SigningInfo signingInfo = info.signingInfo;
            if (signingInfo != null) {
                signatures = signingInfo.hasMultipleSigners()
                        ? signingInfo.getApkContentsSigners()
                        : signingInfo.getSigningCertificateHistory();
            }
        } else {
            signatures = info.signatures;
        }
        List<String> fps = new ArrayList<>();
        if (signatures != null) {
            for (Signature sig : signatures) {
                if (sig != null) {
                    String hex = sha256Hex(sig.toByteArray());
                    if (!hex.isEmpty()) {
                        fps.add(hex);
                    }
                }
            }
        }
        return new ApkInfo(info.packageName, fps);
    };

    // -------------------------------------------------------------------------
    // Public entry point
    // -------------------------------------------------------------------------
    public ExecutionResult execute(Context context, String taskId, String templateName,
                                   String stepsJson, String mac, WebhookClient webhookClient) {
        ExecutionResult result = new ExecutionResult();
        StringBuilder log = new StringBuilder();

        try {
            JSONArray steps = new JSONArray(stepsJson);
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String checkpointKey = "checkpoint_" + taskId;
            int startFrom = prefs.getInt(checkpointKey, 0);

            log.append("Task: ").append(templateName).append(" (").append(taskId).append(")\n");
            log.append("Steps: ").append(steps.length()).append(", resuming from: ").append(startFrom).append("\n");

            for (int i = startFrom; i < steps.length(); i++) {
                JSONObject step = steps.getJSONObject(i);
                String action = step.getString("action");
                JSONObject params = step.optJSONObject("params");
                if (params == null) params = new JSONObject();

                log.append("[Step ").append(i + 1).append("/").append(steps.length())
                   .append("] action=").append(action).append("\n");
                Log.i(Constants.TAG, "Executing step " + (i + 1) + ": " + action);

                boolean stepOk = false;
                String stepOutput = "";

                try {
                    switch (action) {
                        case "download_apk":
                            stepOutput = executeDownloadApk(context, params);
                            stepOk = !stepOutput.startsWith("ERROR");
                            break;
                        case "install_apk":
                            stepOutput = executeInstallApk(context, params);
                            stepOk = stepOutput.contains("Success");
                            break;
                        case "uninstall_pkg":
                            stepOutput = executeUninstallPkg(context, params);
                            stepOk = true; // best-effort
                            break;
                        case "report_field":
                            stepOutput = executeReportField(params, mac, taskId, webhookClient);
                            stepOk = true; // best-effort
                            break;
                        case "shell_cmd":
                        case "exec_cmd":
                            stepOutput = executeShellCmd(params);
                            stepOk = true; // best-effort
                            break;
                        case "start_app":
                            stepOutput = executeStartApp(params);
                            stepOk = !stepOutput.startsWith("ERROR");
                            break;
                        case "extract_ics_mac":
                            stepOutput = executeExtractIcsMac(context, params);
                            stepOk = !stepOutput.startsWith("ERROR");
                            break;
                        case "register_ics_device":
                            stepOutput = executeRegisterIcsDevice(context, params);
                            stepOk = !stepOutput.startsWith("ERROR");
                            break;
                        case "grant_anydesk_perms":
                            stepOutput = executeGrantAnydeskPerms();
                            stepOk = !stepOutput.startsWith("ERROR");
                            break;
                        case "fetch_config":
                            stepOutput = "Fetched config for " + params.optString("sheet", "Config_Radio20") + " (best-effort)";
                            stepOk = true;
                            break;
                        default:
                            stepOutput = "Unknown action: " + action;
                            stepOk = false;
                    }
                } catch (Exception e) {
                    stepOutput = "Exception: " + e.getMessage();
                    stepOk = false;
                    Log.e(Constants.TAG, "Step " + (i + 1) + " exception", e);
                }

                log.append("  → ").append(stepOutput).append("\n");

                if (!stepOk) {
                    result.success = false;
                    result.failedStep = action + " (step " + (i + 1) + ")";
                    result.error = stepOutput;
                    result.result = log.toString();
                    return result;
                }

                // Save checkpoint after each successful step
                prefs.edit().putInt(checkpointKey, i + 1).apply();
            }

            // All steps done — clear checkpoint
            prefs.edit().remove(checkpointKey).apply();
            result.success = true;
            result.result = log.toString();

        } catch (Exception e) {
            result.success = false;
            result.error = "Parse/setup error: " + e.getMessage();
            result.result = log.toString();
            Log.e(Constants.TAG, "execute() error", e);
        }

        return result;
    }

    private static boolean isSafePackageOrComponent(String val) {
        return val != null && !val.isEmpty() && val.matches("^[a-zA-Z0-9_./]+$") && !val.contains("..");
    }

    private static String sanitizeApkFileName(String rawName) {
        if (rawName == null) return "";
        String baseName = new File(rawName.trim()).getName();
        if (!baseName.matches("^[a-zA-Z0-9._\\- ()]+\\.apk$")) {
            return "";
        }
        return baseName;
    }

    static String normalizeFileSha256(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().toLowerCase(Locale.ROOT);
        return SHA256_HEX_PATTERN.matcher(cleaned).matches() ? cleaned : "";
    }

    static String normalizeSignerSha256(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace(":", "").toLowerCase(Locale.ROOT);
        return SHA256_HEX_PATTERN.matcher(cleaned).matches() ? cleaned : "";
    }

    private static boolean hasControlOrWhitespace(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c <= 0x20 || c == 0x7f) {
                return true;
            }
        }
        return false;
    }

    private static boolean isAllowedDownloadHost(String host, Set<String> allowedHosts, List<String> allowedSuffixes) {
        if (host == null || host.isEmpty()) return false;
        if (allowedHosts != null && allowedHosts.contains(host)) {
            return true;
        }
        if (allowedSuffixes != null) {
            for (String suffix : allowedSuffixes) {
                if (suffix != null && !suffix.isEmpty() && host.endsWith(suffix) && host.length() > suffix.length()) {
                    return true;
                }
            }
        }
        return false;
    }

    static String validateAndNormalizeDownloadUrl(String rawUrl) {
        return validateAndNormalizeDownloadUrl(
                rawUrl,
                DEFAULT_ALLOWED_DOWNLOAD_HOSTS,
                DEFAULT_ALLOWED_DOWNLOAD_SUFFIXES,
                true
        );
    }

    static String validateAndNormalizeDownloadUrl(
            String rawUrl,
            Set<String> allowedHosts,
            List<String> allowedSuffixes,
            boolean requireHttps
    ) {
        if (rawUrl == null) return "";
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty() || hasControlOrWhitespace(trimmed)) {
            return "";
        }
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (Exception e) {
            return "";
        }
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (requireHttps) {
            if (!"https".equals(scheme)) {
                return "";
            }
        } else if (!"https".equals(scheme) && !"http".equals(scheme)) {
            return "";
        }
        String rawAuthority = uri.getRawAuthority();
        if (uri.getRawUserInfo() != null || (rawAuthority != null && rawAuthority.indexOf('@') >= 0)) {
            return "";
        }
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        if (host.isEmpty() || !isAllowedDownloadHost(host, allowedHosts, allowedSuffixes)) {
            return "";
        }

        // Normalize Google Drive share links to direct HTTPS download URL
        if ("https".equals(scheme) && ("drive.google.com".equals(host) || "drive.usercontent.google.com".equals(host))) {
            Matcher m = GOOGLE_DRIVE_ID_PATTERN.matcher(trimmed);
            if ("drive.google.com".equals(host) && m.find()) {
                String normalized = "https://drive.usercontent.google.com/download?id=" + m.group(1) + "&export=download&confirm=t";
                return isAllowedDownloadHost("drive.usercontent.google.com", allowedHosts, allowedSuffixes)
                        ? normalized
                        : "";
            }
        }
        return trimmed;
    }

    private static String sha256Hex(byte[] data) {
        if (data == null) return "";
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return bytesToLowerHex(md.digest(data));
        } catch (Exception e) {
            return "";
        }
    }

    static String computeFileSha256Hex(File file) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[8192];
            try (InputStream is = new FileInputStream(file)) {
                int len;
                while ((len = is.read(buf)) != -1) {
                    md.update(buf, 0, len);
                }
            }
            return bytesToLowerHex(md.digest());
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("SHA-256 unavailable: " + e.getMessage(), e);
        }
    }

    private static String bytesToLowerHex(byte[] bytes) {
        char[] hexChars = "0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            out[i * 2] = hexChars[v >>> 4];
            out[i * 2 + 1] = hexChars[v & 0x0F];
        }
        return new String(out);
    }

    private static boolean constantTimeEquals(String a, String b) {
        if (a == null || b == null) return false;
        return MessageDigest.isEqual(
                a.getBytes(StandardCharsets.US_ASCII),
                b.getBytes(StandardCharsets.US_ASCII)
        );
    }

    private static boolean hasValidApkManifestEntry(File apkFile) {
        try (ZipFile zipFile = new ZipFile(apkFile)) {
            ZipEntry manifest = zipFile.getEntry("AndroidManifest.xml");
            return manifest != null && !manifest.isDirectory();
        } catch (Exception e) {
            return false;
        }
    }

    static String verifyApkIntegrity(
            Context context,
            File apkFile,
            String rawExpectedSha256,
            String rawExpectedSignerSha256,
            String rawExpectedPackage,
            ApkSignatureInspector inspector
    ) {
        if (apkFile == null || !apkFile.exists() || apkFile.length() <= 0L) {
            return "ERROR: APK file missing or empty";
        }
        String cleanRawSha = rawExpectedSha256 != null ? rawExpectedSha256.trim() : "";
        String normSha = "";
        if (!cleanRawSha.isEmpty()) {
            normSha = normalizeFileSha256(cleanRawSha);
            if (normSha.isEmpty()) {
                return "ERROR: Invalid sha256 format (expected 64 hex chars)";
            }
        }
        String cleanRawSigner = rawExpectedSignerSha256 != null ? rawExpectedSignerSha256.trim() : "";
        String normSigner = "";
        if (!cleanRawSigner.isEmpty()) {
            normSigner = normalizeSignerSha256(cleanRawSigner);
            if (normSigner.isEmpty()) {
                return "ERROR: Invalid signer_sha256 format (expected 64 hex chars)";
            }
        }
        String cleanPkg = rawExpectedPackage != null ? rawExpectedPackage.trim() : "";
        if (!cleanPkg.isEmpty() && !isSafePackageOrComponent(cleanPkg)) {
            return "ERROR: Invalid expected_package name";
        }

        if (!hasValidApkManifestEntry(apkFile)) {
            return "ERROR: Downloaded file is not a valid APK archive";
        }

        if (!normSha.isEmpty()) {
            try {
                String actualSha = computeFileSha256Hex(apkFile);
                if (!constantTimeEquals(actualSha, normSha)) {
                    return "ERROR: APK SHA-256 mismatch (expected " + normSha + ", actual " + actualSha + ")";
                }
            } catch (IOException e) {
                return "ERROR: Failed to compute APK SHA-256: " + e.getMessage();
            }
        }

        ApkSignatureInspector activeInspector = (inspector != null) ? inspector : DEFAULT_SIGNER_INSPECTOR;
        boolean mustInspect = !normSigner.isEmpty() || !cleanPkg.isEmpty();
        if (mustInspect || (context != null && inspector != null) || context != null) {
            ApkInfo info = activeInspector.inspect(context, apkFile);
            if (info == null) {
                if (mustInspect) {
                    return "ERROR: Unable to inspect APK signature/package metadata";
                }
            } else {
                if (info.signerSha256List == null || info.signerSha256List.isEmpty()) {
                    return "ERROR: APK has no signing certificates";
                }
                if (!cleanPkg.isEmpty() && !cleanPkg.equals(info.packageName)) {
                    return "ERROR: APK package mismatch (expected " + cleanPkg + ", actual " + info.packageName + ")";
                }
                if (!normSigner.isEmpty()) {
                    boolean signerMatched = false;
                    for (String fp : info.signerSha256List) {
                        String normFp = normalizeSignerSha256(fp);
                        if (!normFp.isEmpty() && constantTimeEquals(normFp, normSigner)) {
                            signerMatched = true;
                            break;
                        }
                    }
                    if (!signerMatched) {
                        return "ERROR: APK signing certificate SHA-256 mismatch";
                    }
                }
            }
        }
        return "";
    }

    static String downloadFileWithValidatedRedirects(
            OkHttpClient baseClient,
            String initialUrl,
            File targetFile,
            UrlValidator validator,
            int maxRedirects,
            boolean allowGtsFallback
    ) {
        String currentUrl = validator.validate(initialUrl);
        if (currentUrl.isEmpty()) {
            return "ERROR: Rejected download URL (HTTPS and allowlisted host required)";
        }

        OkHttpClient activeClient = baseClient.newBuilder()
                .followRedirects(false)
                .followSslRedirects(false)
                .build();
        boolean usedGtsFallback = false;

        int redirects = 0;
        while (true) {
            HttpUrl currentHttpUrl = HttpUrl.parse(currentUrl);
            if (currentHttpUrl == null) {
                return "ERROR: Invalid download URL";
            }

            Request request = new Request.Builder()
                    .url(currentHttpUrl)
                    .header("User-Agent", "Mozilla/5.0 (Android; Linux)")
                    .get()
                    .build();

            try (Response response = activeClient.newCall(request).execute()) {
                int code = response.code();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    if (redirects >= maxRedirects) {
                        return "ERROR: Too many redirects while downloading APK";
                    }
                    String location = response.header("Location");
                    if (location == null || location.trim().isEmpty()) {
                        return "ERROR: Redirect response missing Location header";
                    }
                    HttpUrl resolved = currentHttpUrl.resolve(location.trim());
                    if (resolved == null) {
                        return "ERROR: Invalid redirect Location URL";
                    }
                    if (currentHttpUrl.isHttps() && !resolved.isHttps()) {
                        return "ERROR: Refusing HTTPS to HTTP redirect downgrade";
                    }
                    String nextValidated = validator.validate(resolved.toString());
                    if (nextValidated.isEmpty()) {
                        return "ERROR: Redirect target rejected (HTTPS and allowlisted host required)";
                    }
                    currentUrl = nextValidated;
                    redirects++;
                    continue;
                }

                if (!response.isSuccessful()) {
                    return "ERROR: HTTP " + code;
                }
                if (response.body() == null) {
                    return "ERROR: Empty response body";
                }
                try (InputStream is = response.body().byteStream();
                     FileOutputStream fos = new FileOutputStream(targetFile)) {
                    byte[] buf = new byte[8192];
                    int len;
                    while ((len = is.read(buf)) != -1) {
                        fos.write(buf, 0, len);
                    }
                    fos.flush();
                }
                if (!targetFile.exists() || targetFile.length() <= 0L) {
                    safeDelete(targetFile);
                    return "ERROR: Zero-size APK download";
                }
                return "";
            } catch (SSLException e) {
                safeDelete(targetFile);
                if (allowGtsFallback && !usedGtsFallback && currentHttpUrl.isHttps()) {
                    usedGtsFallback = true;
                    long serverTimeMs = 0L;
                    if (DeviceInfo.isSystemClockSuspect()) {
                        serverTimeMs = DeviceInfo.syncSystemDateTimeBangkok(true).serverTimeMillis;
                    }
                    OkHttpClient fallback = WebhookClient.buildGtsFallbackClient(activeClient, serverTimeMs);
                    if (fallback != null) {
                        activeClient = fallback.newBuilder()
                                .followRedirects(false)
                                .followSslRedirects(false)
                                .build();
                        continue;
                    }
                }
                return "ERROR: SSL failure: " + e.getMessage();
            } catch (IOException e) {
                safeDelete(targetFile);
                return "ERROR: " + e.getClass().getSimpleName() + ": " + e.getMessage();
            }
        }
    }

    private static void safeDelete(File file) {
        if (file != null && file.exists()) {
            try {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            } catch (Exception ignored) {}
        }
    }

    private static void copyFileJava(File src, File dst) throws IOException {
        try (InputStream is = new FileInputStream(src);
             FileOutputStream fos = new FileOutputStream(dst)) {
            byte[] buf = new byte[8192];
            int len;
            while ((len = is.read(buf)) != -1) {
                fos.write(buf, 0, len);
            }
            fos.flush();
        }
    }

    // -------------------------------------------------------------------------
    // Action: download_apk
    // -------------------------------------------------------------------------
    String executeDownloadApk(Context context, JSONObject params) throws Exception {
        String rawUrl = params.getString("url").trim();
        String saveAs = sanitizeApkFileName(params.getString("save_as"));
        if (saveAs.isEmpty()) {
            return "ERROR: Invalid or unsafe APK filename";
        }

        String rawSha256 = params.optString("sha256", "").trim();
        String rawSignerSha256 = params.optString("signer_sha256", "").trim();
        String rawExpectedPkg = params.optString("expected_package", "").trim();

        boolean hasSha = !rawSha256.isEmpty();
        boolean hasSigner = !rawSignerSha256.isEmpty();
        if (!hasSha && !hasSigner) {
            return "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum";
        }
        if (hasSha && normalizeFileSha256(rawSha256).isEmpty()) {
            return "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum";
        }
        if (hasSigner && normalizeSignerSha256(rawSignerSha256).isEmpty()) {
            return "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum";
        }

        String validatedUrl = validateAndNormalizeDownloadUrl(rawUrl);
        if (validatedUrl.isEmpty()) {
            return "ERROR: Rejected download URL (HTTPS and allowlisted host required)";
        }

        File stageDir = (context != null && context.getCacheDir() != null)
                ? new File(context.getCacheDir(), "sgl_ota")
                : new File(Constants.LOCAL_TASK_DIR);
        if (!stageDir.exists() && !stageDir.mkdirs()) {
            return "ERROR: Could not create OTA staging directory";
        }

        File stageFile = new File(stageDir, ".tmp_" + UUID.randomUUID().toString().replace("-", "") + "_" + saveAs);
        File destDir = new File(Constants.LOCAL_TASK_DIR);
        File destFile = new File(destDir, saveAs);

        OkHttpClient dlClient = WebhookClient.getSharedHttpClient().newBuilder()
                .connectTimeout(30, TimeUnit.SECONDS)
                .readTimeout(120, TimeUnit.SECONDS)
                .callTimeout(0, TimeUnit.SECONDS)
                .followRedirects(false)
                .followSslRedirects(false)
                .build();

        try {
            String lastError = "";
            for (int attempt = 1; attempt <= Constants.MAX_RETRY; attempt++) {
                safeDelete(stageFile);
                lastError = downloadFileWithValidatedRedirects(
                        dlClient,
                        validatedUrl,
                        stageFile,
                        TaskExecutor::validateAndNormalizeDownloadUrl,
                        MAX_DOWNLOAD_REDIRECTS,
                        true
                );
                if (lastError.isEmpty()) {
                    break;
                }
                if (lastError.contains("Rejected download URL")
                        || lastError.contains("redirect downgrade")
                        || lastError.contains("Redirect target rejected")) {
                    safeDelete(stageFile);
                    return lastError;
                }
                try { Log.w(Constants.TAG, "download attempt " + attempt + " failed: " + lastError); } catch (Throwable ignored) {}
            }

            if (!lastError.isEmpty()) {
                safeDelete(stageFile);
                return "ERROR: download failed after " + Constants.MAX_RETRY + " attempts (" + lastError + ")";
            }

            String verifyErr = verifyApkIntegrity(
                    context,
                    stageFile,
                    rawSha256,
                    rawSignerSha256,
                    rawExpectedPkg,
                    DEFAULT_SIGNER_INSPECTOR
            );
            if (!verifyErr.isEmpty()) {
                safeDelete(stageFile);
                safeDelete(destFile);
                return verifyErr;
            }

            if (!destDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                destDir.mkdirs();
            }

            boolean placed = false;
            try {
                copyFileJava(stageFile, destFile);
                placed = destFile.exists() && destFile.length() == stageFile.length();
            } catch (IOException ioEx) {
                try { Log.w(Constants.TAG, "Direct copy to SGL_Tasks failed, copying verified staging file via root: " + ioEx.getMessage()); } catch (Throwable ignored) {}
            }

            if (!placed) {
                String qStage = ApkInstallHelper.shDoubleQuote(stageFile.getAbsolutePath());
                String qDest = ApkInstallHelper.shDoubleQuote(destFile.getAbsolutePath());
                String qDir = ApkInstallHelper.shDoubleQuote(Constants.LOCAL_TASK_DIR);
                String cpCmd = "mkdir -p \"" + qDir + "\" && chmod 750 \"" + qDir + "\" && "
                        + "cp -f \"" + qStage + "\" \"" + qDest + "\" && chmod 644 \"" + qDest + "\" && "
                        + "stat -c %s \"" + qDest + "\"";
                String cpOut = runRootCommand(cpCmd);
                long expectedSize = stageFile.length();
                placed = cpOut.trim().endsWith(String.valueOf(expectedSize));
                if (!placed) {
                    safeDelete(destFile);
                    return "ERROR: Failed to place verified APK into " + Constants.LOCAL_TASK_DIR;
                }
            }

            return "Downloaded and verified " + saveAs + " (" + stageFile.length() + " bytes)";
        } finally {
            safeDelete(stageFile);
        }
    }

    // -------------------------------------------------------------------------
    // Action: install_apk
    // -------------------------------------------------------------------------
    String executeInstallApk(Context context, JSONObject params) throws Exception {
        String file = sanitizeApkFileName(params.getString("file"));
        if (file.isEmpty()) {
            return "ERROR: Invalid or unsafe APK filename";
        }
        String rawSha256 = params.optString("sha256", "").trim();
        String rawSignerSha256 = params.optString("signer_sha256", "").trim();
        boolean hasSha = !rawSha256.isEmpty();
        boolean hasSigner = !rawSignerSha256.isEmpty();
        if ((!hasSha && !hasSigner)
                || (hasSha && normalizeFileSha256(rawSha256).isEmpty())
                || (hasSigner && normalizeSignerSha256(rawSignerSha256).isEmpty())) {
            return "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum";
        }
        File srcFile = new File(Constants.LOCAL_TASK_DIR, file);
        if (!srcFile.exists()) {
            srcFile = new File("/sdcard/SGL_Backup_Apks", file);
        }
        if (!srcFile.exists()) {
            srcFile = new File("/data/local/tmp", file);
        }
        if (!srcFile.exists()) {
            return "ERROR: APK file not found in SGL_Tasks, SGL_Backup_Apks, or /data/local/tmp: " + file;
        }
        String verifyErr = verifyApkIntegrity(
                context,
                srcFile,
                rawSha256,
                rawSignerSha256,
                params.optString("expected_package", ""),
                DEFAULT_SIGNER_INSPECTOR
        );
        if (!verifyErr.isEmpty()) {
            return verifyErr;
        }
        boolean allowDowngrade = params.optBoolean("allow_downgrade", false);
        String pmFlags = allowDowngrade ? "-r -d -g" : "-r -g";
        String qSrc = ApkInstallHelper.shDoubleQuote(srcFile.getAbsolutePath());
        String cmd = "cp \"" + qSrc + "\" /data/local/tmp/sgl_task_install.apk && "
                + "chmod 644 /data/local/tmp/sgl_task_install.apk && "
                + "pm install " + pmFlags + " /data/local/tmp/sgl_task_install.apk 2>&1 ; "
                + "rm -f /data/local/tmp/sgl_task_install.apk";
        return runRootCommand(cmd);
    }

    // -------------------------------------------------------------------------
    // Action: uninstall_pkg
    // -------------------------------------------------------------------------
    private String executeUninstallPkg(Context context, JSONObject params) throws Exception {
        String pkg = params.getString("package").trim();
        if (!isSafePackageOrComponent(pkg)) {
            return "ERROR: Invalid package name: " + pkg;
        }
        String cmd;
        if ("com.radiostation".equals(pkg) || "vn.phitn.app.radiostation".equals(pkg)) {
            cmd = "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation ; pm uninstall vn.phitn.app.radiostation || true ; pm uninstall com.radiostation || true";
        } else {
            cmd = "am force-stop " + pkg + " ; pm uninstall " + pkg + " || true";
        }
        if (pkg.contains("ics_content_management") || pkg.contains("vnpt.smartcomm.radio")) {
            DeviceInfo.clearCachedIcsCode(context);
        }
        return runRootCommand(cmd);
    }

    // -------------------------------------------------------------------------
    // Action: report_field
    // -------------------------------------------------------------------------
    private String executeReportField(JSONObject params, String mac, String taskId,
                                      WebhookClient webhookClient) {
        String field = params.optString("field", "").trim();
        String value = params.optString("value", "").trim();
        return field + "=" + value;
    }

    // -------------------------------------------------------------------------
    // Action: shell_cmd / exec_cmd
    // -------------------------------------------------------------------------
    private String executeShellCmd(JSONObject params) throws Exception {
        String cmd = params.optString("cmd", params.optString("command", ""));
        if (cmd.isEmpty()) return "Empty command";
        return runRootCommand(cmd);
    }

    // -------------------------------------------------------------------------
    // Action: start_app
    // -------------------------------------------------------------------------
    private String executeStartApp(JSONObject params) {
        String pkg = params.optString("package", "").trim();
        String fallbackPkg = params.optString("fallback_package", "").trim();
        String activity = params.optString("activity", "").trim();
        if (pkg.isEmpty() || !isSafePackageOrComponent(pkg)) return "ERROR: Invalid or missing package name";
        if (!fallbackPkg.isEmpty() && !isSafePackageOrComponent(fallbackPkg)) return "ERROR: Invalid fallback package";
        if (!activity.isEmpty() && !isSafePackageOrComponent(activity)) return "ERROR: Invalid activity name";
        String cmd;
        if (!activity.isEmpty()) {
            cmd = "am start -n " + pkg + "/" + activity + " >/dev/null 2>&1 || monkey -p " + pkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || monkey -p com.app.ics_content_management -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1";
        } else {
            cmd = "monkey -p " + pkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || monkey -p com.app.ics_content_management -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1";
        }
        if (!fallbackPkg.isEmpty()) {
            cmd += " || monkey -p " + fallbackPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1";
        }
        runRootCommand(cmd);
        return "Started app: " + pkg;
    }

    // -------------------------------------------------------------------------
    // Action: extract_ics_mac
    // -------------------------------------------------------------------------
    private String executeExtractIcsMac(Context context, JSONObject params) {
        String pkg = params.optString("package", "com.app.ics_content_management").trim();
        String fallbackPkg = params.optString("fallback_package", "vnpt.smartcomm.radio").trim();
        if (!isSafePackageOrComponent(pkg)) pkg = "com.app.ics_content_management";
        if (!isSafePackageOrComponent(fallbackPkg)) fallbackPkg = "vnpt.smartcomm.radio";

        String icsCode = DeviceInfo.extractIcsCodeFromUi(context, pkg, fallbackPkg);
        if (icsCode.isEmpty() || icsCode.startsWith("ERROR")) {
            return "ERROR: Could not extract ICS MAC from UI";
        }
        return "mac_ics=" + icsCode;
    }

    // -------------------------------------------------------------------------
    // Action: grant_anydesk_perms
    // -------------------------------------------------------------------------
    private static final String GRANT_ANYDESK_PERMS_CMD =
            "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; "
                    + "appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; "
                    + "settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; "
                    + "settings put secure accessibility_enabled 1 ; "
                    + "dumpsys deviceidle whitelist +com.anydesk.anydeskandroid >/dev/null 2>&1 ; "
                    + "cmd appops set com.anydesk.anydeskandroid RUN_IN_BACKGROUND allow >/dev/null 2>&1 ; "
                    + "cmd appops set com.anydesk.anydeskandroid RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 ; true";

    String executeGrantAnydeskPerms() {
        return runRootCommand(GRANT_ANYDESK_PERMS_CMD);
    }

    // -------------------------------------------------------------------------
    // Action: register_ics_device
    // -------------------------------------------------------------------------
    private String executeRegisterIcsDevice(Context context, JSONObject params) {
        String pkg = params.optString("package", "com.app.ics_content_management").trim();
        String fallbackPkg = params.optString("fallback_package", "vnpt.smartcomm.radio").trim();
        if (!isSafePackageOrComponent(pkg)) pkg = "com.app.ics_content_management";
        if (!isSafePackageOrComponent(fallbackPkg)) fallbackPkg = "vnpt.smartcomm.radio";

        IcsUiAutomator.RegistrationResult res = IcsUiAutomator.registerDevice(context, pkg, fallbackPkg, null);
        if (!res.success) {
            return "ERROR: " + res.message;
        }
        return res.message;
    }

    // -------------------------------------------------------------------------
    // Root command helper — same pattern as MainActivity
    // -------------------------------------------------------------------------
    private String runRootCommand(String cmd) {
        StringBuilder output = new StringBuilder();
        Process process = null;
        String marker = "EOF_SGL_CMD_" + UUID.randomUUID().toString().replace("-", "");
        try {
            process = new ProcessBuilder("su").redirectErrorStream(true).start();
            try (DataOutputStream os = new DataOutputStream(process.getOutputStream())) {
                os.writeBytes("if command -v nsenter >/dev/null 2>&1; then\n");
                os.writeBytes("  nsenter -t 1 -m -- /system/bin/sh << '" + marker + "'\n");
                os.writeBytes(cmd + "\n");
                os.writeBytes(marker + "\n");
                os.writeBytes("else\n");
                os.writeBytes(cmd + "\n");
                os.writeBytes("fi\n");
                os.writeBytes("exit\n");
                os.flush();
            }

            final Process procRef = process;
            Thread readerThread = new Thread(() -> {
                try (BufferedReader stdout = new BufferedReader(new InputStreamReader(procRef.getInputStream()))) {
                    String line;
                    while ((line = stdout.readLine()) != null) {
                        output.append(line).append("\n");
                    }
                } catch (Exception ignored) {}
            }, "SGL-RootRead-Exec");
            readerThread.start();

            boolean finished = process.waitFor(60, TimeUnit.SECONDS);
            if (!finished) {
                process.destroyForcibly();
                output.append("ERROR: Root command timed out\n");
            }
            readerThread.join(1000);
        } catch (Exception e) {
            output.append("ERROR: ").append(e.getMessage());
            Log.e(Constants.TAG, "runRootCommand error: " + cmd, e);
        } finally {
            if (process != null) {
                try { process.destroy(); } catch (Exception ignored) {}
            }
        }
        return output.toString().trim();
    }

    // -------------------------------------------------------------------------
    // Result
    // -------------------------------------------------------------------------
    public static class ExecutionResult {
        public boolean success;
        public String failedStep;
        public String error;
        public String result; // log tổng hợp
    }
}
