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
    public void executeInstallApk_requiresChecksumOrSignerMetadata() throws Exception {
        TaskExecutor exec = new TaskExecutor();
        org.json.JSONObject params = new org.json.JSONObject().put("file", "sample.apk");
        String res = exec.executeInstallApk(null, params);
        assertEquals("ERROR: Missing or invalid sha256/signer_sha256 integrity checksum", res);

        params.put("sha256", "invalid-sha");
        assertEquals("ERROR: Missing or invalid sha256/signer_sha256 integrity checksum", exec.executeInstallApk(null, params));
    }

    @Test
    public void downloadFileWithValidatedRedirects_enforcesMaxDownloadSize() throws Exception {
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket sock = server.accept()) {
                    byte[] buf = new byte[1024];
                    sock.getInputStream().read(buf);
                    byte[] body = "0123456789ABCDEFGH".getBytes(StandardCharsets.UTF_8);
                    String hdr = "HTTP/1.1 200 OK\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
                    OutputStream os = sock.getOutputStream();
                    os.write(hdr.getBytes(StandardCharsets.US_ASCII));
                    os.write(body);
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
            File target = new File(tmp.getRoot(), "oversized.apk");
            String err = TaskExecutor.downloadFileWithValidatedRedirects(
                    client,
                    "http://127.0.0.1:" + port + "/big.apk",
                    target,
                    localValidator,
                    TaskExecutor.MAX_DOWNLOAD_REDIRECTS,
                    false,
                    10L
            );
            assertEquals("ERROR: Downloaded APK exceeds maximum allowed size", err);
            assertFalse(target.exists());
        } finally {
            server.close();
        }
    }

    @Test
    public void execute_stopsImmediatelyOnKillSwitchAndFailsInvalidUninstallPkg() throws Exception {
        TaskExecutor exec = new TaskExecutor();
        String steps = "[{\"action\":\"uninstall_pkg\",\"params\":{\"package\":\"bad;rm -rf /\"}}]";

        TaskExecutor.ExecutionResult cancelled = exec.execute(
                null, "t1", "tpl", steps, "900EB3D52A16", null,
                new TaskExecutor.CancellationCheck() {
                    @Override
                    public boolean isCancelled() { return true; }
                    @Override
                    public String getCancelReason() { return "Kill switch bật"; }
                }
        );
        assertFalse(cancelled.success);
        assertEquals("kill_switch", cancelled.failedStep);
        assertTrue(cancelled.error.contains("CANCELLED"));

        TaskExecutor.ExecutionResult badPkg = exec.execute(null, "t2", "tpl", steps, "900EB3D52A16", null);
        assertFalse(badPkg.success);
        assertTrue(badPkg.error.contains("Invalid package name"));
    }

    @Test
    public void verifiedMetaKeys_areScopedByTaskId_andStageCopyEnforcesMaxSize() throws Exception {
        String k1 = TaskExecutor.buildVerifiedMetaKey("verified_sha256_", "task-A", "app.apk");
        String k2 = TaskExecutor.buildVerifiedMetaKey("verified_sha256_", "task-B", "app.apk");
        assertNotEquals(k1, k2);
        assertTrue(k1.contains("task-A"));
        assertTrue(k2.contains("task-B"));

        File src = tmp.newFile("big_src.apk");
        try (FileOutputStream fos = new FileOutputStream(src)) {
            fos.write("0123456789ABCDEF".getBytes(StandardCharsets.UTF_8));
        }
        File dst = new File(tmp.getRoot(), "staged_dst.apk");
        try {
            TaskExecutor.copyFileJavaWithLimit(src, dst, 8L);
            fail("Expected IOException for oversized staging file");
        } catch (IOException expected) {
            assertTrue(expected.getMessage().contains("exceeds maximum allowed size"));
            assertFalse(dst.exists());
        }
    }

    @Test
    public void buildOtaInstallCommand_escapesPathsAndUsesSafeFallback() {
        String cmd = TaskExecutor.buildOtaInstallCommand(
                "/sdcard/staged dir/app.apk",
                123456L,
                "-r -g",
                "/data/local/tmp/sgl_inst_test.apk"
        );

        assertTrue(cmd.contains("SRC=\"/sdcard/staged dir/app.apk\""));
        assertTrue(cmd.contains("SZ=123456"));
        assertTrue(cmd.contains("RES=$( (cat \"$SRC\" | pm install -r -g -S \"$SZ\") 2>&1 )"));
        assertTrue(cmd.contains("TMP_APK=\"/data/local/tmp/sgl_inst_test.apk\""));
        assertTrue(cmd.contains("unknown option|unknown command|unrecognized option|usage:"));
        assertTrue(cmd.contains("Failed to parse|INSTALL_PARSE_FAILED|Invalid APK|ZipException|INSTALL_FAILED_"));
        assertFalse(cmd.contains("RES=$((cat"));
        assertFalse(cmd.contains("IOException"));

        try {
            TaskExecutor.buildOtaInstallCommand("/sdcard/app.apk", 10L, "-r; reboot", "/data/local/tmp/app.apk");
            fail("Expected IllegalArgumentException for unsafe pmFlags");
        } catch (IllegalArgumentException expected) {
            // expected
        }
    }
}
