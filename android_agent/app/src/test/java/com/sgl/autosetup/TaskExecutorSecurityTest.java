package com.sgl.autosetup;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import okhttp3.OkHttpClient;

import static org.junit.Assert.*;

public class TaskExecutorSecurityTest {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private File writeDummyApk(String name, String manifestContent) throws IOException {
        File f = tmp.newFile(name);
        try (ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(f))) {
            zos.putNextEntry(new ZipEntry("AndroidManifest.xml"));
            zos.write(manifestContent.getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
        }
        return f;
    }

    @Test
    public void validateAndNormalizeDownloadUrl_enforcesHttpsAndAllowlist() {
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("http://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view"));
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("https://evil.example/app.apk"));
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("https://drive.google.com@evil.example/app.apk"));
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("https://googleusercontent.com/fake.apk"));
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("https://evilgoogleusercontent.com/fake.apk"));
        assertEquals("", TaskExecutor.validateAndNormalizeDownloadUrl("https://drive.google.com/file/d/abc\r\nInjected: 1"));

        String normalized = TaskExecutor.validateAndNormalizeDownloadUrl(
                "https://drive.google.com/file/d/1fU02IfohDL0FnLFmkz1TZ3tlSrpDfRdD/view?usp=sharing"
        );
        assertEquals(
                "https://drive.usercontent.google.com/download?id=1fU02IfohDL0FnLFmkz1TZ3tlSrpDfRdD&export=download&confirm=t",
                normalized
        );
        assertEquals(
                "https://doc-0a-0b-docs.googleusercontent.com/docs/securesc/sample",
                TaskExecutor.validateAndNormalizeDownloadUrl("https://doc-0a-0b-docs.googleusercontent.com/docs/securesc/sample")
        );
        assertEquals(
                "https://objects.githubusercontent.com/github-production-release-asset/123/app.apk",
                TaskExecutor.validateAndNormalizeDownloadUrl("https://objects.githubusercontent.com/github-production-release-asset/123/app.apk")
        );
    }

    @Test
    public void downloadFileWithValidatedRedirects_blocksOffAllowlistAndFollowsValidHop() throws Exception {
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket sock = server.accept()) {
                    byte[] buf = new byte[4096];
                    int n = sock.getInputStream().read(buf);
                    String req = n > 0 ? new String(buf, 0, n, StandardCharsets.US_ASCII) : "";
                    OutputStream os = sock.getOutputStream();
                    if (req.startsWith("GET /redir-evil ")) {
                        String hdr = "HTTP/1.1 302 Found\r\nLocation: http://evil.example/bad.apk\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        os.write(hdr.getBytes(StandardCharsets.US_ASCII));
                    } else if (req.startsWith("GET /redir-ok ")) {
                        String hdr = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:" + port + "/payload\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        os.write(hdr.getBytes(StandardCharsets.US_ASCII));
                    } else if (req.startsWith("GET /payload ")) {
                        byte[] body = "OK_APK_DATA".getBytes(StandardCharsets.UTF_8);
                        String hdr = "HTTP/1.1 200 OK\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
                        os.write(hdr.getBytes(StandardCharsets.US_ASCII));
                        os.write(body);
                    }
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            OkHttpClient client = new OkHttpClient();
            TaskExecutor.UrlValidator localValidator = raw -> TaskExecutor.validateAndNormalizeDownloadUrl(
                    raw,
                    new HashSet<>(Collections.singletonList("127.0.0.1")),
                    Collections.emptyList(),
                    false
            );

            File blockedTarget = new File(tmp.getRoot(), "blocked.apk");
            String blockedErr = TaskExecutor.downloadFileWithValidatedRedirects(
                    client,
                    "http://127.0.0.1:" + port + "/redir-evil",
                    blockedTarget,
                    localValidator,
                    TaskExecutor.MAX_DOWNLOAD_REDIRECTS,
                    false
            );
            assertTrue("Expected redirect rejection, got: " + blockedErr, blockedErr.startsWith("ERROR:"));
            assertFalse(blockedTarget.exists());

            File okTarget = new File(tmp.getRoot(), "ok.apk");
            String okErr = TaskExecutor.downloadFileWithValidatedRedirects(
                    client,
                    "http://127.0.0.1:" + port + "/redir-ok",
                    okTarget,
                    localValidator,
                    TaskExecutor.MAX_DOWNLOAD_REDIRECTS,
                    false
            );
            assertEquals("", okErr);
            assertTrue(okTarget.exists());
            assertTrue(okTarget.length() > 0);
        } finally {
            server.close();
        }
    }

    @Test
    public void verifyApkIntegrity_validatesArchiveHashSignerAndPackage() throws Exception {
        File htmlFile = tmp.newFile("warning.apk");
        try (FileOutputStream fos = new FileOutputStream(htmlFile)) {
            fos.write("<html>Google Drive quota warning</html>".getBytes(StandardCharsets.UTF_8));
        }
        String htmlErr = TaskExecutor.verifyApkIntegrity(null, htmlFile, "", "", "", null);
        assertTrue("Expected non-APK rejection: " + htmlErr, htmlErr.contains("not a valid APK"));

        File dummyApk = writeDummyApk("valid.apk", "manifest-v1");
        String realSha = TaskExecutor.computeFileSha256Hex(dummyApk);
        String wrongSha = "0000000000000000000000000000000000000000000000000000000000000000";
        String goodSigner = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        String badSigner = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

        TaskExecutor.ApkSignatureInspector mockInspector = (ctx, f) ->
                new TaskExecutor.ApkInfo("com.sgl.sample", Collections.singletonList(goodSigner));

        assertTrue(TaskExecutor.verifyApkIntegrity(null, dummyApk, "not-hex", "", "", mockInspector).contains("Invalid sha256"));
        assertTrue(TaskExecutor.verifyApkIntegrity(null, dummyApk, wrongSha, "", "", mockInspector).contains("SHA-256 mismatch"));
        assertTrue(TaskExecutor.verifyApkIntegrity(null, dummyApk, realSha, badSigner, "com.sgl.sample", mockInspector).contains("signing certificate"));
        assertTrue(TaskExecutor.verifyApkIntegrity(null, dummyApk, realSha, goodSigner, "com.evil.other", mockInspector).contains("package mismatch"));

        // Fail closed when signer verification is requested and PackageInfo is unavailable
        assertTrue(TaskExecutor.verifyApkIntegrity(null, dummyApk, realSha, goodSigner, "com.sgl.sample", (ctx, f) -> null).contains("Unable to inspect"));

        // Valid APK + SHA-256 + signer + package
        assertEquals("", TaskExecutor.verifyApkIntegrity(
                null,
                dummyApk,
                realSha,
                "AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA:AA",
                "com.sgl.sample",
                mockInspector
        ));
    }

    @Test
    public void executeDownloadApk_requiresChecksumBeforeDownloading() throws Exception {
        TaskExecutor exec = new TaskExecutor();
        org.json.JSONObject params = new org.json.JSONObject()
                .put("url", "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download&confirm=t")
                .put("save_as", "test.apk");
        String res = exec.executeDownloadApk(null, params);
        assertEquals("ERROR: Missing or invalid sha256/signer_sha256 integrity checksum", res);

        params.put("sha256", "not-a-valid-hash");
        String badHashRes = exec.executeDownloadApk(null, params);
        assertEquals("ERROR: Missing or invalid sha256/signer_sha256 integrity checksum", badHashRes);

        params.put("sha256", "a".repeat(64));
        params.put("url", "http://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download&confirm=t");
        String httpRes = exec.executeDownloadApk(null, params);
        assertEquals("ERROR: Rejected download URL (HTTPS and allowlisted host required)", httpRes);
    }

    @Test
    public void executeInstallApk_requiresChecksumBeforeInstalling() throws Exception {
        TaskExecutor exec = new TaskExecutor();
        org.json.JSONObject params = new org.json.JSONObject()
                .put("file", "test.apk");
        assertEquals(
                "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum",
                exec.executeInstallApk(null, params)
        );

        params.put("sha256", "bad-sha");
        assertEquals(
                "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum",
                exec.executeInstallApk(null, params)
        );

        params.remove("sha256");
        params.put("signer_sha256", "short");
        assertEquals(
                "ERROR: Missing or invalid sha256/signer_sha256 integrity checksum",
                exec.executeInstallApk(null, params)
        );

        // Valid sha256 proceeds past checksum gate to file lookup
        params.remove("signer_sha256");
        params.put("sha256", "a".repeat(64));
        String res = exec.executeInstallApk(null, params);
        assertTrue("Expected file-not-found after passing checksum gate, got: " + res, res.contains("APK file not found"));
    }

    @Test
    public void selectTrustedHttpTimeMillis_boundsAndCrossChecksSamples() {
        long base = 1780000000000L; // mid-2026
        assertEquals(0L, DeviceInfo.selectTrustedHttpTimeMillis(null));
        assertEquals(0L, DeviceInfo.selectTrustedHttpTimeMillis(Collections.emptyList()));

        // Reject out-of-range past/future samples
        assertEquals(0L, DeviceInfo.selectTrustedHttpTimeMillis(java.util.Arrays.asList(
                1767225600000L, // exact MIN bound (exclusive)
                2082758400000L  // exact MAX bound (exclusive)
        )));

        // Accept single valid reachable sample (ignoring out-of-range sample)
        assertEquals(base, DeviceInfo.selectTrustedHttpTimeMillis(java.util.Arrays.asList(
                1700000000000L,
                base,
                2100000000000L
        )));

        // Reject conflicting pair differing by > 120s
        assertEquals(0L, DeviceInfo.selectTrustedHttpTimeMillis(java.util.Arrays.asList(
                base,
                base + 120_001L
        )));

        // Accept pair agreeing within <= 120s
        assertEquals(base, DeviceInfo.selectTrustedHttpTimeMillis(java.util.Arrays.asList(
                base,
                base + 120_000L
        )));

        // Ignore single spoofed outlier when two other endpoints agree
        assertEquals(base + 500_000L, DeviceInfo.selectTrustedHttpTimeMillis(java.util.Arrays.asList(
                base,
                base + 500_000L,
                base + 505_000L
        )));
    }
}
