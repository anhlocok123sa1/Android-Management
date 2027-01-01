package com.sgl.autosetup;

import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class SmartWifiHelperTest {

    @Test
    public void isAllowedRouterUrl_allowsOnlyHttp19216881Port80() {
        assertTrue(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1"));
        assertTrue(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1/"));
        assertTrue(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1:80/index.html?tab=wifi"));

        assertFalse(SmartWifiHelper.isAllowedRouterUrl(null));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl(""));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("https://192.168.8.1"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1:8080/"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1.evil.com/"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("http://admin@192.168.8.1/"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("javascript:alert(1)"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("file:///etc/hosts"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("about:blank"));
        assertFalse(SmartWifiHelper.isAllowedRouterUrl("http://192.168.8.1/\r\nInjected: 1"));
    }

    @Test
    public void parseStepStatus_andTerminalSuccess_handleAllValuesAndInvalidInputs() {
        for (SmartWifiHelper.StepStatus status : SmartWifiHelper.StepStatus.values()) {
            assertEquals(status, SmartWifiHelper.parseStepStatus(status.name()));
            assertEquals(status, SmartWifiHelper.parseStepStatus("\"" + status.name() + "\""));
        }
        assertEquals(SmartWifiHelper.StepStatus.WAITING, SmartWifiHelper.parseStepStatus(null));
        assertEquals(SmartWifiHelper.StepStatus.WAITING, SmartWifiHelper.parseStepStatus(""));
        assertEquals(SmartWifiHelper.StepStatus.WAITING, SmartWifiHelper.parseStepStatus("null"));
        assertEquals(SmartWifiHelper.StepStatus.WAITING, SmartWifiHelper.parseStepStatus("\"undefined\""));
        assertEquals(SmartWifiHelper.StepStatus.WAITING, SmartWifiHelper.parseStepStatus("UNKNOWN_STEP"));

        assertTrue(SmartWifiHelper.isTerminalSuccess(SmartWifiHelper.StepStatus.SAVE_SUCCESSFUL));
        assertTrue(SmartWifiHelper.isTerminalSuccess(SmartWifiHelper.StepStatus.ALREADY_DISABLED));
        assertFalse(SmartWifiHelper.isTerminalSuccess(SmartWifiHelper.StepStatus.CLICKED_SAVE));
        assertFalse(SmartWifiHelper.isTerminalSuccess(SmartWifiHelper.StepStatus.WAITING));
    }

    @Test
    public void buildAutomationJs_escapesPasswordAndPersistsSaveState() {
        String jsBefore = SmartWifiHelper.buildAutomationJs("a'b\\c\r\n");
        assertTrue(jsBefore.contains("var PASS = 'a\\'b\\\\c';"));
        assertTrue(jsBefore.contains("var CLICKED_SAVE = false || !!window.__sglClickedSave;"));

        String jsAfter = SmartWifiHelper.buildAutomationJs("admin", true);
        assertTrue(jsAfter.contains("var CLICKED_SAVE = true || !!window.__sglClickedSave;"));
        assertTrue(jsAfter.contains("lowerBody.indexOf('save successful') !== -1"));
        assertTrue(jsAfter.contains("lowerBody.indexOf('saved successfully') !== -1"));
    }

    @Test
    public void buildAutomationJs_includesIframeSafetyVisibleCheckboxAndConservativeAlreadyDisabled() {
        String js = SmartWifiHelper.buildAutomationJs("admin", false);

        // iframe-safe helpers
        assertTrue(js.contains("el.ownerDocument && el.ownerDocument.defaultView"));
        assertTrue(js.contains("input.ownerDocument && input.ownerDocument.defaultView"));
        assertTrue(js.contains("win.getComputedStyle"));
        assertTrue(js.contains("win.HTMLInputElement"));

        // <label for="..."> lookup and visible checkbox selection
        assertTrue(js.contains("el.getAttribute('for')"));
        assertTrue(js.contains("doc.getElementById(forId)"));
        assertTrue(js.contains("isVisible(cbs[c])"));

        // conservative ALREADY_DISABLED settle + no shortcut after CLICKED_SAVE
        assertTrue(js.contains("now - window.__sglPanelSeenAt >= 1500"));
        assertTrue(js.contains("window.__sglUncheckedStreak >= 4"));
        assertTrue(js.contains("if (CLICKED_SAVE) {\n          return 'WAITING';"));

        // re-login allowed even after panel seen once, blocked only after CLICKED_SAVE
        assertTrue(js.contains("if (!CLICKED_SAVE) {"));
        assertFalse(js.contains("if (!window.__sglPanelSeenAt && !window.__sglClickedSave)"));
    }

    private static final class MockResponse {
        final int status;
        final String contentType;
        final String body;
        final String setCookie;

        MockResponse(int status, String contentType, String body, String setCookie) {
            this.status = status;
            this.contentType = contentType;
            this.body = body;
            this.setCookie = setCookie;
        }
    }

    private interface MockHandler {
        MockResponse handle(String query, String body, String cookie);
    }

    private static final class MiniHttpServer implements AutoCloseable {
        final ServerSocket ss;
        volatile boolean running = true;

        MiniHttpServer(MockHandler handler) throws IOException {
            this.ss = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"));
            Thread t = new Thread(() -> {
                while (running) {
                    try (Socket sock = ss.accept()) {
                        sock.setSoTimeout(3000);
                        handleClient(sock, handler);
                    } catch (IOException ignored) {
                        if (!running) break;
                    }
                }
            }, "SmartWifiMockServer");
            t.setDaemon(true);
            t.start();
        }

        String baseUrl() {
            return "http://127.0.0.1:" + ss.getLocalPort();
        }

        @Override
        public void close() throws IOException {
            running = false;
            ss.close();
        }

        private static void handleClient(Socket sock, MockHandler handler) throws IOException {
            InputStream in = sock.getInputStream();
            ByteArrayOutputStream hdrBuf = new ByteArrayOutputStream();
            int prev3 = 0, prev2 = 0, prev1 = 0, cur;
            while ((cur = in.read()) != -1) {
                hdrBuf.write(cur);
                if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && cur == '\n') {
                    break;
                }
                prev3 = prev2;
                prev2 = prev1;
                prev1 = cur;
            }
            String headerText = hdrBuf.toString("ISO-8859-1");
            String[] lines = headerText.split("\r\n");
            String query = "";
            if (lines.length > 0) {
                String[] reqParts = lines[0].split(" ");
                if (reqParts.length >= 2) {
                    int qIdx = reqParts[1].indexOf('?');
                    if (qIdx >= 0) {
                        query = reqParts[1].substring(qIdx + 1);
                    }
                }
            }
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    headers.put(
                            lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT),
                            lines[i].substring(colon + 1).trim()
                    );
                }
            }
            int contentLength = 0;
            if (headers.containsKey("content-length")) {
                try {
                    contentLength = Integer.parseInt(headers.get("content-length"));
                } catch (NumberFormatException ignored) {}
            }
            byte[] bodyBytes = new byte[contentLength];
            int read = 0;
            while (read < contentLength) {
                int n = in.read(bodyBytes, read, contentLength - read);
                if (n < 0) break;
                read += n;
            }
            String body = new String(bodyBytes, 0, read, StandardCharsets.UTF_8);
            String cookie = headers.getOrDefault("cookie", "");

            MockResponse resp = handler.handle(query, body, cookie);
            byte[] respBytes = resp.body.getBytes(StandardCharsets.UTF_8);
            StringBuilder outHdr = new StringBuilder();
            outHdr.append("HTTP/1.1 ").append(resp.status).append(resp.status == 200 ? " OK" : " Error").append("\r\n");
            outHdr.append("Content-Type: ").append(resp.contentType).append("\r\n");
            if (resp.setCookie != null && !resp.setCookie.isEmpty()) {
                outHdr.append("Set-Cookie: ").append(resp.setCookie).append("\r\n");
            }
            outHdr.append("Content-Length: ").append(respBytes.length).append("\r\n");
            outHdr.append("Connection: close\r\n\r\n");

            OutputStream out = sock.getOutputStream();
            out.write(outHdr.toString().getBytes(StandardCharsets.ISO_8859_1));
            out.write(respBytes);
            out.flush();
        }
    }

    @Test
    public void disableWifi24gViaApi_disablesEnabledWifiAndForwardsCookies() throws Exception {
        List<String> cookiesSeen = new ArrayList<>();
        List<String> setBodies = new ArrayList<>();
        try (MiniHttpServer server = new MiniHttpServer((query, body, cookie) -> {
            if (body.contains("opt=login&function=set")) {
                assertTrue(body.contains("name=admin&password=admin"));
                assertTrue("login query must be non-empty for lighttpd/1.4.32", !query.isEmpty());
                return new MockResponse(200, "application/json", "{\"error\":0}", "sid=abc123; Path=/");
            } else if (query.contains("opt=wifi_ap&function=get")) {
                cookiesSeen.add(cookie);
                return new MockResponse(200, "application/json", "{\"error\":0,\"enable\":1,\"ssid\":\"WIFI-013D0E\"}", null);
            } else if (body.contains("opt=wifi_ap&function=set")) {
                assertTrue("set query must be non-empty for lighttpd/1.4.32", !query.isEmpty());
                cookiesSeen.add(cookie);
                setBodies.add(body);
                return new MockResponse(200, "application/json", "{\"error\":0}", null);
            }
            return new MockResponse(404, "text/plain", "not found", null);
        })) {
            SmartWifiHelper.ApiResult res = SmartWifiHelper.disableWifi24gViaApi(server.baseUrl(), "admin");
            assertEquals(SmartWifiHelper.ApiStatus.DISABLED_NOW, res.status);
            assertTrue(res.isSuccess());
            assertEquals(2, cookiesSeen.size());
            assertTrue(cookiesSeen.get(0).contains("sid=abc123"));
            assertTrue(cookiesSeen.get(0).contains("lstatus=true"));
            assertTrue(cookiesSeen.get(1).contains("sid=abc123"));
            assertEquals(1, setBodies.size());
            assertEquals("fname=net&opt=wifi_ap&function=set&enable=0", setBodies.get(0));
        }
    }

    @Test
    public void disableWifi24gViaApi_skipsSetWhenAlreadyDisabled() throws Exception {
        AtomicInteger setCount = new AtomicInteger(0);
        try (MiniHttpServer server = new MiniHttpServer((query, body, cookie) -> {
            if (body.contains("opt=login&function=set")) {
                return new MockResponse(200, "application/json", "{\"error\":0}", null);
            } else if (query.contains("opt=wifi_ap&function=get")) {
                return new MockResponse(200, "application/json", "{\"error\":\"0\",\"enable\":\"0\"}", null);
            } else if (body.contains("opt=wifi_ap&function=set")) {
                setCount.incrementAndGet();
                return new MockResponse(200, "application/json", "{\"error\":0}", null);
            }
            return new MockResponse(404, "text/plain", "not found", null);
        })) {
            SmartWifiHelper.ApiResult res = SmartWifiHelper.disableWifi24gViaApi(server.baseUrl(), "admin");
            assertEquals(SmartWifiHelper.ApiStatus.ALREADY_DISABLED, res.status);
            assertTrue(res.isSuccess());
            assertEquals(0, setCount.get());
        }
    }

    @Test
    public void disableWifi24gViaApi_returnsAuthFailedOnError10001() throws Exception {
        try (MiniHttpServer server = new MiniHttpServer((query, body, cookie) ->
                new MockResponse(200, "application/json", "{\"error\":10001}", null))) {
            SmartWifiHelper.ApiResult res = SmartWifiHelper.disableWifi24gViaApi(server.baseUrl(), "wrong");
            assertEquals(SmartWifiHelper.ApiStatus.AUTH_FAILED, res.status);
            assertFalse(res.isSuccess());
        }
    }

    @Test
    public void disableWifi24gViaApi_returnsUnsupportedOnNonCspRouter() throws Exception {
        try (MiniHttpServer server = new MiniHttpServer((query, body, cookie) ->
                new MockResponse(404, "text/html", "<html>Not Found</html>", null))) {
            SmartWifiHelper.ApiResult res = SmartWifiHelper.disableWifi24gViaApi(server.baseUrl(), "admin");
            assertEquals(SmartWifiHelper.ApiStatus.UNSUPPORTED, res.status);
            assertFalse(res.isSuccess());
        }
    }

    @Test
    public void disableWifi24gViaApi_returnsApiErrorWhenSetFails() throws Exception {
        try (MiniHttpServer server = new MiniHttpServer((query, body, cookie) -> {
            if (body.contains("opt=login&function=set")) {
                return new MockResponse(200, "application/json", "{\"error\":0}", null);
            } else if (query.contains("opt=wifi_ap&function=get")) {
                return new MockResponse(200, "application/json", "{\"error\":0,\"enable\":1}", null);
            } else if (body.contains("opt=wifi_ap&function=set")) {
                return new MockResponse(200, "application/json", "{\"error\":10007}", null);
            }
            return new MockResponse(404, "text/plain", "not found", null);
        })) {
            SmartWifiHelper.ApiResult res = SmartWifiHelper.disableWifi24gViaApi(server.baseUrl(), "admin");
            assertEquals(SmartWifiHelper.ApiStatus.API_ERROR, res.status);
            assertFalse(res.isSuccess());
        }
    }
}
