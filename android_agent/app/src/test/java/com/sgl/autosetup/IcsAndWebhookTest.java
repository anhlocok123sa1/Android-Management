package com.sgl.autosetup;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.X509TrustManager;

import static org.junit.Assert.*;

public class IcsAndWebhookTest {

    @Test
    public void normalizeIcsCode_handles16CharIdAndColonMac() {
        assertEquals("c760e8d4b13baab2", DeviceInfo.normalizeIcsCode("  c760e8d4b13baab2 \n"));
        assertEquals("900EB3D52A16", DeviceInfo.normalizeIcsCode("90:0e:b3:d5:2a:16"));
        assertEquals("", DeviceInfo.normalizeIcsCode("1383002824"));
        assertEquals("", DeviceInfo.normalizeIcsCode(""));
    }

    @Test
    public void extractIcsTokenFromStorageDump_readsFlutterDataStoreAndIgnoresTimestamps() {
        String dump =
                "flutter.last_sync_ts\n" +
                "1794818041531\n" +
                "flutter._uniqueAndroidId\n" +
                "c760e8d4b13baab2\n" +
                "flutter.other\n" +
                "1383002824\n";
        assertEquals("c760e8d4b13baab2", DeviceInfo.extractIcsTokenFromStorageDump(dump));
    }

    @Test
    public void extractIcsTokenFromStorageDump_fallsBackTo16HexWithLettersIgnoringDigitsOnly() {
        String dump =
                "timestamp\n" +
                "2026111615401900\n" +
                "c760e8d4b13baab2\n";
        assertEquals("c760e8d4b13baab2", DeviceInfo.extractIcsTokenFromStorageDump(dump));
    }

    @Test
    public void extractIcsCodeFromUiDumpXml_reads16CharIcsId() {
        String xml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" text=\"\" class=\"android.widget.FrameLayout\" content-desc=\"\">" +
                "<node index=\"4\" text=\"c760e8d4b13baab2\" class=\"android.view.View\" content-desc=\"\" />" +
                "<node index=\"5\" text=\"1383002824\" class=\"android.view.View\" content-desc=\"\" />" +
                "</node></hierarchy>";
        assertEquals("c760e8d4b13baab2", DeviceInfo.extractIcsCodeFromUiDumpXml(xml));
    }

    @Test
    public void webhookClient_handles302RedirectAndTransientBusyRetry() throws Exception {
        AtomicInteger postHits = new AtomicInteger(0);
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    String requestLine = readHttpRequestHeadersAndBody(socket.getInputStream());
                    if (requestLine == null) continue;

                    OutputStream os = socket.getOutputStream();
                    if (requestLine.startsWith("POST /exec")) {
                        int attempt = postHits.incrementAndGet();
                        if (attempt == 1) {
                            byte[] body = "{\"status\":\"error\",\"message\":\"Hệ thống đang bận, vui lòng thử lại sau.\"}"
                                    .getBytes(StandardCharsets.UTF_8);
                            String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                                    + body.length + "\r\nConnection: close\r\n\r\n";
                            os.write(headers.getBytes(StandardCharsets.UTF_8));
                            os.write(body);
                        } else {
                            String headers = "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:" + port
                                    + "/echo\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                            os.write(headers.getBytes(StandardCharsets.UTF_8));
                        }
                    } else if (requestLine.startsWith("GET /echo")) {
                        byte[] body = ("{\"status\":\"ok\",\"project\":\"Cam Lâm (141 box)\"," +
                                "\"software\":\"VNPT ICS\",\"mac_ics\":\"c760e8d4b13baab2\",\"matched_by_anydesk\":true}")
                                .getBytes(StandardCharsets.UTF_8);
                        String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                                + body.length + "\r\nConnection: close\r\n\r\n";
                        os.write(headers.getBytes(StandardCharsets.UTF_8));
                        os.write(body);
                    }
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            WebhookClient client = new WebhookClient("http://127.0.0.1:" + port + "/exec", 10L);
            WebhookClient.SyncBoxResult res = client.syncOldBoxByAnydesk(
                    "900EB3D52A16", "1383002824", "VNPT ICS",
                    "c760e8d4b13baab2", "1.0", 4096, 1024, "192.168.1.50"
            );
            assertTrue("Expected retry to succeed: " + res.message, res.success);
            assertEquals(2, postHits.get());
            assertEquals("Cam Lâm (141 box)", res.project);
            assertEquals("VNPT ICS", res.software);
            assertEquals("c760e8d4b13baab2", res.macIcs);
            assertTrue(res.matchedByAnydesk);

            WebhookClient.SyncBoxResult projRes = client.registerProjectDevice(
                    "900EB3D52A16", "1383002824", "ICS", "VNPT ICS", "c760e8d4b13baab2", "1.0", 4096
            );
            assertTrue("Expected registerProjectDevice to succeed: " + projRes.message, projRes.success);
            assertEquals("Cam Lâm (141 box)", projRes.project);
            assertEquals("c760e8d4b13baab2", projRes.macIcs);
        } finally {
            server.close();
        }
    }

    @Test
    public void webhookClient_surfacesNonTransientServerErrorWithoutMisleadingMessage() throws Exception {
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    readHttpRequestHeadersAndBody(socket.getInputStream());
                    byte[] body = "{\"status\":\"error\",\"code\":\"UNAUTHORIZED\",\"message\":\"MAC không hợp lệ\"}"
                            .getBytes(StandardCharsets.UTF_8);
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                            + body.length + "\r\nConnection: close\r\n\r\n";
                    OutputStream os = socket.getOutputStream();
                    os.write(headers.getBytes(StandardCharsets.UTF_8));
                    os.write(body);
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            WebhookClient client = new WebhookClient("http://127.0.0.1:" + port + "/exec", 10L);
            WebhookClient.SyncBoxResult res = client.syncOldBoxByAnydesk(
                    "UNKNOWN", "1383002824", "VNPT ICS",
                    "c760e8d4b13baab2", "1.0", 4096, 1024, "192.168.1.50"
            );
            assertFalse(res.success);
            assertEquals("MAC không hợp lệ", res.message);
        } finally {
            server.close();
        }
    }

    @Test
    public void icsUiAutomator_detectsRegistrationFormAndSubmitButtonBounds() {
        String xmlWithFab =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"IMEI gốc thiết bị\" content-desc=\"\" clickable=\"true\" bounds=\"[60,120][350,170]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"e2f4fd466a67939e\" content-desc=\"\" clickable=\"false\" bounds=\"[60,190][1220,250]\" />" +
                "  <node index=\"3\" class=\"android.view.View\" text=\"\" content-desc=\"HTTTN ICS\" clickable=\"true\" bounds=\"[60,480][1220,560]\" />" +
                "  <node index=\"4\" class=\"android.view.View\" text=\"Đăng ký thiết bị\" content-desc=\"\" clickable=\"false\" bounds=\"[60,600][350,650]\" />" +
                "  <node index=\"5\" class=\"android.widget.Button\" text=\"\" content-desc=\"\" clickable=\"true\" bounds=\"[1160,570][1248,658]\" />" +
                "</node></hierarchy>";

        assertEquals(IcsUiAutomator.UiState.REGISTRATION_FORM, IcsUiAutomator.detectScreenState(xmlWithFab));
        assertTrue(IcsUiAutomator.isRegistrationFormReady(xmlWithFab));
        IcsUiAutomator.UiPoint fabPt = IcsUiAutomator.findRegisterSubmitButton(xmlWithFab);
        assertEquals(1204, fabPt.x);
        assertEquals(614, fabPt.y);

        // Fallback when FAB has no clickable="true" semantics node
        String xmlFallback =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1920,1080]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"\" content-desc=\"Đăng ký thiết bị\" clickable=\"false\" bounds=\"[80,880][420,960]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"IMEI gốc thiết bị\" content-desc=\"\" clickable=\"false\" bounds=\"[80,150][400,220]\" />" +
                "</node></hierarchy>";
        IcsUiAutomator.UiPoint fallbackPt = IcsUiAutomator.findRegisterSubmitButton(xmlFallback);
        assertEquals((int) Math.round(1920 * 0.949), fallbackPt.x);
        assertEquals(920, fallbackPt.y);
    }

    @Test
    public void icsUiAutomator_parsesStep1TokenAndStep2TopicDialogsAndDashboard() {
        String step1Xml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"\" content-desc=\"Bước 1: Token Response\" clickable=\"false\" bounds=\"[250,180][1030,240]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"\" content-desc=\"Status: 200&#10;Site: https://tttm-api.vnptics.vn/&#10;Body: {TrangThaiGui: 0, MoTa: Thành công, NoiDung: {Token: ******, ExpirationTime: 1794887022, Message: Successful issue}, NoiDungLoi: []}\" clickable=\"false\" bounds=\"[250,250][1030,430]\" />" +
                "  <node index=\"3\" class=\"android.widget.Button\" text=\"OK\" content-desc=\"\" clickable=\"true\" bounds=\"[920,450][1010,510]\" />" +
                "</node></hierarchy>";

        assertEquals(IcsUiAutomator.UiState.STEP1_TOKEN_DIALOG, IcsUiAutomator.detectScreenState(step1Xml));
        IcsUiAutomator.DialogCheckResult r1 = IcsUiAutomator.evaluateDialogSuccess(step1Xml, true);
        assertTrue("Expected Step 1 success: " + r1.summary, r1.success);
        IcsUiAutomator.UiPoint ok1 = IcsUiAutomator.findOkButton(step1Xml);
        assertNotNull(ok1);
        assertEquals(965, ok1.x);
        assertEquals(480, ok1.y);

        String step1ErrXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"Bước 1: Token Response\" content-desc=\"\" clickable=\"false\" bounds=\"[250,180][1030,240]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"Status: 500\nBody: {TrangThaiGui: 1}\" content-desc=\"\" clickable=\"false\" bounds=\"[250,250][1030,430]\" />" +
                "  <node index=\"3\" class=\"android.widget.Button\" text=\"OK\" content-desc=\"\" clickable=\"true\" bounds=\"[920,450][1010,510]\" />" +
                "</node></hierarchy>";
        assertFalse(IcsUiAutomator.evaluateDialogSuccess(step1ErrXml, true).success);

        String step2Xml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"Bước 2: Topic Response\" content-desc=\"\" clickable=\"false\" bounds=\"[440,220][840,270]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"Status: 200\nSite: https://tttm-api.vnptics.vn/\" content-desc=\"\" clickable=\"false\" bounds=\"[440,280][840,360]\" />" +
                "  <node index=\"3\" class=\"android.widget.Button\" text=\"\" content-desc=\"OK\" clickable=\"true\" bounds=\"[730,380][820,440]\" />" +
                "</node></hierarchy>";
        assertEquals(IcsUiAutomator.UiState.STEP2_TOPIC_DIALOG, IcsUiAutomator.detectScreenState(step2Xml));
        assertTrue(IcsUiAutomator.evaluateDialogSuccess(step2Xml, false).success);
        IcsUiAutomator.UiPoint ok2 = IcsUiAutomator.findOkButton(step2Xml);
        assertNotNull(ok2);
        assertEquals(775, ok2.x);
        assertEquals(410, ok2.y);

        String dashboardXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,150]\" />" +
                "</node></hierarchy>";
        assertEquals(IcsUiAutomator.UiState.MAIN_OR_OTHER, IcsUiAutomator.detectScreenState(dashboardXml));
    }

    @Test
    public void webhookClient_gtsTrustManagerValidatesWithReferenceTimeAndRejectsUntrustedCerts() throws Exception {
        String testCaPem =
                "-----BEGIN CERTIFICATE-----\n" +
                "MIIC2zCCAcOgAwIBAgIJAKtbCciWW4jnMA0GCSqGSIb3DQEBCwUAMBMxETAPBgNV\n" +
                "BAMTCFRlc3RSb290MB4XDTE5MTIzMTE3MDAwMFoXDTIwMTIzMDE3MDAwMFowEzER\n" +
                "MA8GA1UEAxMIVGVzdFJvb3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIB\n" +
                "AQCp1Sq/vq6qsTWNPtI+M0HprieBpU2jigtd0/QXpNDTGD3ZkVhwfKZ5f8wvLJDn\n" +
                "bonwLANuekhwkB/B1G7rXg6kMmGATotlojO6o6bxqNf+Eg0RoXtWc6v4Cl8707rK\n" +
                "OvoI8qsU9emc4TnPe7WzLevTlc2+U5/eiWgWUUJHWS0BRp1zNeCjceqIJPu1M7D7\n" +
                "/Vubd4yKVrOg2NlVERSOO7pS+Vj80yheKF3SudENYZKiHeXOSaeHKM07oqZnG84N\n" +
                "ALdQG+18VjXnFFYl3mvMK8Rli8oYsjNwMuRXLG5seKQAWcntI0poDIzCdYprywNL\n" +
                "xL44IEBTK0L9xYiDFNlyvp5BAgMBAAGjMjAwMB0GA1UdDgQWBBR7NN3HdNis2KhU\n" +
                "8ZCeXcAMPwedZDAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQBu\n" +
                "bzMSICwoP8rAc8ONM1uqaTIseHE7rnd8HaVJj1uyxe7gsq7qYTfweo908ADO6vR7\n" +
                "i/5U7CRQ+yMDoKJLjlm6gUwwaWL/N1mIZL3dBuddKmDGwtgXdvhYhbvmtnbkjU3Y\n" +
                "oZi+ka47UJ6CQ1hYhkA7PKSGn0gl/alIlgfnEQotzYP9Y0unBsLu7LPNI72hTVae\n" +
                "RAKvqcEu65pxh8ZBO4VQ+03tp/g74TYX/VuY+vW1OZ0cXrVtk0/oWnRGZYHr/ysP\n" +
                "s7pjqH7K2rtkzYwzA2Vi2yY1kC4PJHOYrzwn3Ck7wF3/0U7e4k13HDJ293fpClW9\n" +
                "9T6rO2ltCvzveOXc8yf0\n" +
                "-----END CERTIFICATE-----";
        String testLeafPem =
                "-----BEGIN CERTIFICATE-----\n" +
                "MIIC8zCCAdugAwIBAgIJANSjohAWR8weMA0GCSqGSIb3DQEBCwUAMBMxETAPBgNV\n" +
                "BAMTCFRlc3RSb290MB4XDTE5MTIzMTE3MDAwMFoXDTIwMTIzMDE3MDAwMFowGzEZ\n" +
                "MBcGA1UEAxMQdGVzdC5leGFtcGxlLmNvbTCCASIwDQYJKoZIhvcNAQEBBQADggEP\n" +
                "ADCCAQoCggEBALP/AyscvDwW7p/G2EvDIlioHojLffYD0tucte44BmCvnv1rWM5a\n" +
                "6zk0uqacdkD1P2chcQDOsn0FBeLCBmVV1nmbna+PtjFNA9lYMfk1Mbschf0XZCKb\n" +
                "qQFwHKzrxSoMVfi2CQJEwU8gyhN7ajAt5GOhEU4ChM2RLu1U7MVNhLbEoGFdCvPA\n" +
                "IiTDOQNfZYBB3+9bIYKwu4NLwN6c6Js2VGq0fcTDuTD1YVM1TA50hvOD+BbKLC/1\n" +
                "bmVPSFKPCxHPIDu19FIVmRypI+4Da9SzNgRMq0On7caEBf7nMuWpor8vZA03wNqG\n" +
                "CsjaN+h8NpkMQ9p36jqfTxdWvknajJk+g9ECAwEAAaNCMEAwHQYDVR0OBBYEFEBU\n" +
                "Wbfon+fsVHJV303bQrzMfsYuMB8GA1UdIwQYMBaAFHs03cd02KzYqFTxkJ5dwAw/\n" +
                "B51kMA0GCSqGSIb3DQEBCwUAA4IBAQBDAtYm140ESTkBzGmISdq/gIyLUo1QpVPq\n" +
                "4pafkz5JbwmoZYtUQv1/8b5lBIxAxFOosMQDkSDBaHfDgTQcJaMFNq84YzFOpqD5\n" +
                "tfvMfB03/ZVb1dROahV5XShJX1eam3ejplQF1/3yDrB8hGY9Tm/NessgkKR2ZpnH\n" +
                "1SHFdb3yOQ0JHCdyXMpCnqGUPkqA1lXPj5xgIu+8sDjnrLAQ0cYrrbpkdRWX3jee\n" +
                "wn50cb/NS1Y1Acbi+WBpJ2tXi9UghjIolTnRvWiYqGwqzXP7/H8RsdDQSwrZsOII\n" +
                "c4CD2Nae6Pewkmwmy1QkkHQBTKIdmeMUJ7tMtZ7En6FzNY+BB+kS\n" +
                "-----END CERTIFICATE-----";

        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        X509Certificate caCert = (X509Certificate) cf.generateCertificate(
                new ByteArrayInputStream(testCaPem.getBytes(StandardCharsets.US_ASCII)));
        X509Certificate leafCert = (X509Certificate) cf.generateCertificate(
                new ByteArrayInputStream(testLeafPem.getBytes(StandardCharsets.US_ASCII)));

        // 1. Dùng thời gian hiện tại -> cert hết hạn từ 2020 nên phải bị từ chối
        X509TrustManager tmSystemTime = WebhookClient.createPkixTrustManagerWithExtraRoots(
                Collections.singletonList(caCert), 0L, false);
        try {
            tmSystemTime.checkServerTrusted(new X509Certificate[]{leafCert, caCert}, "RSA");
            fail("Expected expired cert to fail under system time");
        } catch (CertificateException expected) {
            // Expected
        }

        // 2. Dùng referenceTimeMs (2020-06-01) -> PKIX phải hợp lệ và chấp nhận cả chuỗi [leaf, ca]
        long mid2020Ms = 1590969600000L;
        X509TrustManager tmWithRefTime = WebhookClient.createPkixTrustManagerWithExtraRoots(
                Collections.singletonList(caCert), mid2020Ms, false);
        tmWithRefTime.checkServerTrusted(new X509Certificate[]{leafCert, caCert}, "RSA");

        // 3. Google TrustManager mặc định phải nạp đủ GTS Root R1 & R4 và từ chối CA lạ
        X509TrustManager googleTm = WebhookClient.createGoogleTrustManager(mid2020Ms);
        boolean foundGtsR1 = false;
        boolean foundGtsR4 = false;
        for (X509Certificate issuer : googleTm.getAcceptedIssuers()) {
            String dn = issuer.getSubjectX500Principal().getName();
            if (dn.contains("GTS Root R1")) foundGtsR1 = true;
            if (dn.contains("GTS Root R4")) foundGtsR4 = true;
        }
        assertTrue(foundGtsR1);
        assertTrue(foundGtsR4);
        try {
            googleTm.checkServerTrusted(new X509Certificate[]{leafCert, caCert}, "RSA");
            fail("Expected Google TrustManager to reject untrusted TestRoot CA");
        } catch (CertificateException expected) {
            // Expected
        }
    }

    @Test
    public void webhookClient_wrapsPayloadAndAddsApikeyForSupabaseRpc() throws Exception {
        assertTrue(WebhookClient.isSupabaseRpcUrl(Constants.WEBHOOK_URL));
        assertTrue(WebhookClient.isSupabaseRpcUrl("http://127.0.0.1:9999/rest/v1/rpc/sgl_webhook"));
        assertFalse(WebhookClient.isSupabaseRpcUrl("https://script.google.com/macros/s/abc/exec"));

        final String[] capturedHeaderAndBody = new String[2];
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    InputStream is = socket.getInputStream();
                    ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
                    int b, st = 0;
                    while ((b = is.read()) != -1) {
                        headerBuf.write(b);
                        if ((st == 0 && b == '\r') || (st == 2 && b == '\r')) st++;
                        else if ((st == 1 && b == '\n') || (st == 3 && b == '\n')) st++;
                        else st = (b == '\r') ? 1 : 0;
                        if (st == 4) break;
                    }
                    String hdrs = headerBuf.toString(StandardCharsets.US_ASCII.name());
                    int contentLen = 0;
                    for (String line : hdrs.split("\r\n")) {
                        if (line.toLowerCase().startsWith("content-length:")) {
                            contentLen = Integer.parseInt(line.substring("content-length:".length()).trim());
                        }
                    }
                    byte[] bodyBytes = new byte[contentLen];
                    int read = 0;
                    while (read < contentLen) {
                        int r = is.read(bodyBytes, read, contentLen - read);
                        if (r < 0) break;
                        read += r;
                    }
                    capturedHeaderAndBody[0] = hdrs;
                    capturedHeaderAndBody[1] = new String(bodyBytes, StandardCharsets.UTF_8);

                    byte[] respBody = "{\"status\":\"ok\",\"project\":\"Cam Lâm (141 box)\",\"software\":\"Radio 3.6\",\"matched_by_anydesk\":true}"
                            .getBytes(StandardCharsets.UTF_8);
                    String respHdr = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                            + respBody.length + "\r\nConnection: close\r\n\r\n";
                    OutputStream os = socket.getOutputStream();
                    os.write(respHdr.getBytes(StandardCharsets.UTF_8));
                    os.write(respBody);
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            WebhookClient client = new WebhookClient("http://127.0.0.1:" + port + "/rest/v1/rpc/sgl_webhook", 10L);
            WebhookClient.SyncBoxResult res = client.syncOldBoxByAnydesk(
                    "900EB3D52A16", "1383002824", "Radio 3.6", "", "1.0", 4096, 1024, "192.168.1.50"
            );
            assertTrue("Expected Supabase RPC call to succeed: " + res.message, res.success);
            assertEquals("Cam Lâm (141 box)", res.project);
            assertNotNull(capturedHeaderAndBody[0]);
            assertTrue("Missing apikey header", capturedHeaderAndBody[0].toLowerCase().contains("apikey: " + Constants.SUPABASE_PUBLISHABLE_KEY.toLowerCase()));
            assertNotNull(capturedHeaderAndBody[1]);
            assertTrue("Expected wrapped {\"payload\":...} body, got: " + capturedHeaderAndBody[1],
                    capturedHeaderAndBody[1].startsWith("{\"payload\":{") && capturedHeaderAndBody[1].contains("\"action\":\"register_device\""));
        } finally {
            server.close();
        }
    }

    @Test
    public void webhookClient_handlesSystemDisabledKillSwitchAndStatusProbe() throws Exception {
        AtomicInteger hits = new AtomicInteger(0);
        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();

        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    readHttpRequestHeadersAndBody(socket.getInputStream());
                    int n = hits.incrementAndGet();
                    String json;
                    if (n == 1) {
                        json = "{\"status\":\"ok\",\"system_enabled\":false,\"kill_switch\":{\"enabled\":true,\"message\":\"Ngắt bảo trì\"}}";
                    } else if (n == 2) {
                        json = "{\"status\":\"error\",\"code\":\"SYSTEM_DISABLED\",\"system_enabled\":false,\"pending_task\":null,\"message\":\"Ngắt bảo trì\"}";
                    } else if (n == 3) {
                        json = "{\"status\":\"error\",\"code\":\"SYSTEM_DISABLED\",\"message\":\"Ngắt bảo trì\"}";
                    } else {
                        json = "{\"status\":\"ok\",\"system_enabled\":true,\"kill_switch\":{\"enabled\":false,\"message\":\"\"}}";
                    }
                    byte[] body = json.getBytes(StandardCharsets.UTF_8);
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                            + body.length + "\r\nConnection: close\r\n\r\n";
                    OutputStream os = socket.getOutputStream();
                    os.write(headers.getBytes(StandardCharsets.UTF_8));
                    os.write(body);
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            WebhookClient client = new WebhookClient("http://127.0.0.1:" + port + "/rest/v1/rpc/sgl_webhook", 10L);

            WebhookClient.SystemStatusResult stOff = client.checkSystemStatus();
            assertTrue(stOff.reachable);
            assertTrue(stOff.killSwitchEnabled);
            assertFalse(stOff.systemEnabled);
            assertEquals("Ngắt bảo trì", stOff.message);

            WebhookClient.HeartbeatResult hb = client.heartbeatDetailed(
                    "900EB3D52A16", "1383002824", 1024, 4096, "idle", "1.0", "192.168.1.50", "Radio 3.6", ""
            );
            assertTrue(hb.networkOk);
            assertTrue(hb.systemDisabled);
            assertNull(hb.pendingTaskJson);

            WebhookClient.SyncBoxResult sync = client.syncOldBoxByAnydesk(
                    "900EB3D52A16", "1383002824", "Radio 3.6", "", "1.0", 4096, 1024, "192.168.1.50"
            );
            assertFalse(sync.success);
            assertTrue(sync.systemDisabled);
            assertEquals(3, hits.get()); // Must NOT retry on SYSTEM_DISABLED

            WebhookClient.SystemStatusResult stOn = client.checkSystemStatus();
            assertTrue(stOn.reachable);
            assertFalse(stOn.killSwitchEnabled);
            assertTrue(stOn.systemEnabled);
        } finally {
            server.close();
        }
    }

    @Test
    public void deviceInfo_strictMacAndRootScriptAvoidDuplicateExecution() {
        assertEquals("900EB3D52A16", DeviceInfo.normalizeStrictMac12("90:0e:b3:d5:2a:16"));
        assertEquals("900EB3D52A16", DeviceInfo.normalizeStrictMac12("90-0E-B3-D5-2A-16"));
        assertEquals("", DeviceInfo.normalizeStrictMac12("900EB3D52A16FF"));
        assertEquals("", DeviceInfo.normalizeStrictMac12("900EB3D52A"));
        assertEquals("", DeviceInfo.normalizeStrictMac12("00:00:00:00:00:00"));
        assertEquals("", DeviceInfo.normalizeStrictMac12("02:00:00:00:00:00"));
        assertEquals("", DeviceInfo.normalizeStrictMac12("FF:FF:FF:FF:FF:FF"));

        String script = DeviceInfo.buildRootShellScript("echo hi", "SGL_TEST_MARK");
        assertTrue(script.contains("nsenter -t 1 -m -- /system/bin/sh -c 'true'"));
        assertFalse(script.contains("if [ $? -ne 0 ]"));
    }

    @Test
    public void webhookClient_allowlistAndFailClosedPredicateAndDetailedTaskMethods() throws Exception {
        assertTrue(WebhookClient.isAllowedWebhookUrl(Constants.WEBHOOK_URL));
        assertTrue(WebhookClient.isAllowedWebhookUrl(Constants.GAS_EXTERNAL_SYNC_URL));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://script.google.com/macros/s/AKfycb123/exec"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/other_fn"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("http://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://evil.example/rest/v1/rpc/sgl_webhook"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://script.google.com@evil.example/macros/s/x/exec"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://ecxzwxjalcifpiuskdty.supabase.co:8443/rest/v1/rpc/sgl_webhook"));
        assertFalse(WebhookClient.isAllowedWebhookUrl("https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook\n"));

        assertTrue(WebhookClient.shouldLockUiForSystemStatus(null));
        WebhookClient.SystemStatusResult st = new WebhookClient.SystemStatusResult();
        st.reachable = false; st.systemEnabled = true; st.killSwitchEnabled = false;
        assertTrue(WebhookClient.shouldLockUiForSystemStatus(st));
        st.reachable = true; st.systemEnabled = false; st.killSwitchEnabled = false;
        assertTrue(WebhookClient.shouldLockUiForSystemStatus(st));
        st.reachable = true; st.systemEnabled = true; st.killSwitchEnabled = true;
        assertTrue(WebhookClient.shouldLockUiForSystemStatus(st));
        st.reachable = true; st.systemEnabled = true; st.killSwitchEnabled = false;
        assertFalse(WebhookClient.shouldLockUiForSystemStatus(st));

        ServerSocket server = new ServerSocket(0, 10, InetAddress.getByName("127.0.0.1"));
        int port = server.getLocalPort();
        AtomicInteger calls = new AtomicInteger(0);
        Thread serverThread = new Thread(() -> {
            while (!server.isClosed()) {
                try (Socket socket = server.accept()) {
                    readHttpRequestHeadersAndBody(socket.getInputStream());
                    int n = calls.incrementAndGet();
                    String json;
                    if (n == 1) {
                        json = "{\"status\":\"error\",\"code\":\"SYSTEM_DISABLED\",\"message\":\"Đã ngắt\"}";
                    } else if (n == 2) {
                        json = "{\"status\":\"ok\",\"message\":\"done\"}";
                    } else if (n == 3) {
                        json = "{\"status\":\"error\",\"code\":\"INVALID_STATE\",\"message\":\"Task đã kết thúc trước đó\"}";
                    } else {
                        json = "{\"status\":\"error\",\"message\":\"Hệ thống đang bận, vui lòng thử lại sau.\"}";
                    }
                    byte[] body = json.getBytes(StandardCharsets.UTF_8);
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=UTF-8\r\nContent-Length: "
                            + body.length + "\r\nConnection: close\r\n\r\n";
                    OutputStream os = socket.getOutputStream();
                    os.write(headers.getBytes(StandardCharsets.UTF_8));
                    os.write(body);
                    os.flush();
                } catch (Exception ignored) {}
            }
        });
        serverThread.setDaemon(true);
        serverThread.start();

        try {
            WebhookClient client = new WebhookClient("http://127.0.0.1:" + port + "/rest/v1/rpc/sgl_webhook", 10L);
            WebhookClient.ClaimTaskResult claimDisabled = client.claimTaskDetailed("900EB3D52A16", "task-1");
            assertFalse(claimDisabled.claimed);
            assertTrue(claimDisabled.systemDisabled);

            WebhookClient.CompleteTaskResult compOk = client.completeTaskDetailed("900EB3D52A16", "task-1", "ok", true);
            assertTrue(compOk.success);
            assertTrue(compOk.networkOk);
            assertFalse(compOk.systemDisabled);
            assertFalse(compOk.terminalRejection);

            WebhookClient.CompleteTaskResult compTerm = client.completeTaskDetailed("900EB3D52A16", "task-2", "ok", true);
            assertFalse(compTerm.success);
            assertTrue(compTerm.terminalRejection);
            assertEquals("INVALID_STATE", compTerm.errorCode);

            WebhookClient.CompleteTaskResult compBusy = client.completeTaskDetailed("900EB3D52A16", "task-3", "ok", true);
            assertFalse(compBusy.success);
            assertFalse(compBusy.terminalRejection);
        } finally {
            server.close();
        }
    }

    @Test
    public void icsUiAutomator_rejectsWrongPackageAndNegativeTrangThaiGui() {
        String launcherXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" package=\"com.android.launcher3\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" package=\"com.android.launcher3\" class=\"android.widget.TextView\" text=\"Settings\" content-desc=\"\" clickable=\"true\" bounds=\"[10,10][200,80]\" />" +
                "</node></hierarchy>";
        assertEquals(
                IcsUiAutomator.UiState.UNKNOWN_SCREEN,
                IcsUiAutomator.detectScreenState(launcherXml, "com.app.ics_content_management")
        );

        String icsMainXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" package=\"com.app.ics_content_management\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" package=\"com.app.ics_content_management\" class=\"android.view.View\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,150]\" />" +
                "</node></hierarchy>";
        assertEquals(
                IcsUiAutomator.UiState.MAIN_OR_OTHER,
                IcsUiAutomator.detectScreenState(icsMainXml, "com.app.ics_content_management")
        );

        String step1NegTtXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" text=\"Bước 1: Token Response\" content-desc=\"\" clickable=\"false\" bounds=\"[250,180][1030,240]\" />" +
                "  <node index=\"2\" class=\"android.view.View\" text=\"Status: 200\nBody: {TrangThaiGui: -1}\" content-desc=\"\" clickable=\"false\" bounds=\"[250,250][1030,430]\" />" +
                "  <node index=\"3\" class=\"android.widget.Button\" text=\"OK\" content-desc=\"\" clickable=\"true\" bounds=\"[920,450][1010,510]\" />" +
                "</node></hierarchy>";
        assertFalse(IcsUiAutomator.evaluateDialogSuccess(step1NegTtXml, true).success);
    }

    private static String readHttpRequestHeadersAndBody(InputStream is) throws Exception {
        ByteArrayOutputStream headerBuf = new ByteArrayOutputStream();
        int b;
        int state = 0;
        while ((b = is.read()) != -1) {
            headerBuf.write(b);
            if ((state == 0 && b == '\r') || (state == 2 && b == '\r')) state++;
            else if ((state == 1 && b == '\n') || (state == 3 && b == '\n')) state++;
            else state = (b == '\r') ? 1 : 0;
            if (state == 4) break;
        }
        String headerStr = headerBuf.toString(StandardCharsets.US_ASCII.name());
        if (headerStr.isEmpty()) return null;
        String[] lines = headerStr.split("\r\n");
        int contentLength = 0;
        for (String line : lines) {
            if (line.toLowerCase().startsWith("content-length:")) {
                contentLength = Integer.parseInt(line.substring("content-length:".length()).trim());
            }
        }
        byte[] body = new byte[contentLength];
        int read = 0;
        while (read < contentLength) {
            int r = is.read(body, read, contentLength - read);
            if (r < 0) break;
            read += r;
        }
        return lines[0];
    }

    @Test
    public void parseIcsHomeStorageJson_extractsFinalImeiAndLoggedStatus() {
        String registeredJson = "{\"imei\":\"a1b2c3d4e5f60789\",\"finalImeiKey\":\"a1b2c3d4e5f60789\",\"loggedStatus\":true}";
        DeviceInfo.IcsStorageState ok = DeviceInfo.parseIcsHomeStorageJson(registeredJson);
        assertEquals("a1b2c3d4e5f60789", ok.icsCode);
        assertTrue(ok.loggedIn);

        String pendingJson = "{\"imei\":\"a1b2c3d4e5f60789\",\"loggedStatus\":false}";
        DeviceInfo.IcsStorageState pending = DeviceInfo.parseIcsHomeStorageJson(pendingJson);
        assertEquals("a1b2c3d4e5f60789", pending.icsCode);
        assertFalse(pending.loggedIn);

        DeviceInfo.IcsStorageState blank = DeviceInfo.parseIcsHomeStorageJson("{}");
        assertEquals("", blank.icsCode);
        assertFalse(blank.loggedIn);

        DeviceInfo.IcsStorageState invalid = DeviceInfo.parseIcsHomeStorageJson("{bad");
        assertEquals("", invalid.icsCode);
        assertFalse(invalid.loggedIn);
    }

    @Test
    public void extractIcsTokenFromStorageDump_readsGetStorageImeiKey() {
        String dump =
                "imei\n" +
                ":\n" +
                "a1b2c3d4e5f60789\n" +
                "finalImeiKey\n" +
                ":\n" +
                "a1b2c3d4e5f60789\n" +
                "imeiModeKey\n" +
                ":\n" +
                "original\n";
        assertEquals("a1b2c3d4e5f60789", DeviceInfo.extractIcsTokenFromStorageDump(dump));
    }

    @Test
    public void icsUiAutomator_skipsRedumpWhenPreCapturedXmlAlreadyConfirmedDashboard() {
        String dashboardXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" package=\"com.app.ics_content_management\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" package=\"com.app.ics_content_management\" text=\"\" content-desc=\"Trang chủ\" clickable=\"false\" bounds=\"[0,0][1280,150]\" />" +
                "</node></hierarchy>";
        IcsUiAutomator.RegistrationResult res = IcsUiAutomator.registerDevice(
                null, "com.app.ics_content_management", "vnpt.smartcomm.radio", dashboardXml, null);
        assertTrue("Expected immediate success on confirmed dashboard XML", res.success);
        assertTrue("Expected alreadyRegistered=true", res.alreadyRegistered);
    }

    @Test
    public void extractIcsCodeFromNodes_matchesXmlExtractionPriority() {
        java.util.List<IcsUiAutomator.UiNode> nodes = java.util.Arrays.asList(
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", "1383002824", "", false, 0, 0, 100, 40),
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", "a1b2c3d4e5f60789", "", false, 0, 40, 200, 80)
        );
        assertEquals("a1b2c3d4e5f60789", DeviceInfo.extractIcsCodeFromNodes(nodes));
    }

    @Test
    public void icsUiAutomator_acceptsPreCapturedNodesDashboardShortcut() {
        java.util.List<IcsUiAutomator.UiNode> nodes = java.util.Arrays.asList(
                new IcsUiAutomator.UiNode("android.widget.FrameLayout", "com.app.ics_content_management", "", "", false, 0, 0, 1280, 720),
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", "", "Trang chủ", false, 0, 0, 1280, 150)
        );
        IcsUiAutomator.RegistrationResult res = IcsUiAutomator.registerDevice(
                null, "com.app.ics_content_management", "vnpt.smartcomm.radio", null, nodes, null);
        assertTrue("Expected immediate success on preCapturedNodes dashboard", res.success);
        assertTrue("Expected alreadyRegistered=true", res.alreadyRegistered);
    }

    @Test
    public void icsUiAutomator_treatsLoadingSiteScreenAsEmptyOrLoading() {
        String loadingXml =
                "<hierarchy rotation=\"0\">" +
                "<node index=\"0\" class=\"android.widget.FrameLayout\" package=\"com.app.ics_content_management\" text=\"\" content-desc=\"\" clickable=\"false\" bounds=\"[0,0][1280,720]\">" +
                "  <node index=\"1\" class=\"android.view.View\" package=\"com.app.ics_content_management\" text=\"\" content-desc=\"Đang tải danh sách site...\" clickable=\"false\" bounds=\"[300,320][980,380]\" />" +
                "</node></hierarchy>";
        assertEquals(IcsUiAutomator.UiState.EMPTY_OR_LOADING,
                IcsUiAutomator.detectScreenState(loadingXml, "com.app.ics_content_management"));
    }
}
