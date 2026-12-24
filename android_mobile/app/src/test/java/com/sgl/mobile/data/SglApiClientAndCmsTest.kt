package com.sgl.mobile.data

import com.sgl.mobile.domain.CmsIotInterpreter
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.CmsIotTone
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class SglApiClientAndCmsTest {

    private lateinit var server: MockWebServer
    private lateinit var client: SglApiClient

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        client = SglApiClient(
            supabaseUrl = server.url("/rest/v1/rpc/sgl_webhook").toString(),
            supabaseApiKey = "test_publishable_key",
            gasUrl = server.url("/exec").toString(),
            httpClient = OkHttpClient()
        )
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun login_wrapsPayloadAndParsesSessionPermissionsAndProjects() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "status": "ok",
                      "session_token": "sgl_sess_abc123",
                      "expires_at": "2026-12-17T03:00:00.000Z",
                      "user": {
                        "id": 7,
                        "username": "kythuat",
                        "full_name": "Nguyễn Văn A",
                        "role": "technician",
                        "permissions": ["devices.view", "devices.check_iot"],
                        "allowed_projects": ["Quảng Nam", "Đà Nẵng"]
                      }
                    }
                    """.trimIndent()
                )
        )

        val result = client.login("kythuat", "secret123", remember = true)
        assertTrue(result is ApiResult.Success)
        val session = (result as ApiResult.Success).data.session
        assertEquals("sgl_sess_abc123", session.token)
        assertEquals("2026-12-17T03:00:00.000Z", session.expiresAt)
        assertEquals(7L, session.user.id)
        assertEquals("kythuat", session.user.username)
        assertEquals("Nguyễn Văn A", session.user.fullName)
        assertEquals("technician", session.user.role)
        assertEquals(setOf("devices.view", "devices.check_iot"), session.user.permissions)
        assertEquals(listOf("Quảng Nam", "Đà Nẵng"), session.user.allowedProjects)

        val recorded = server.takeRequest()
        assertEquals("POST", recorded.method)
        assertEquals("/rest/v1/rpc/sgl_webhook", recorded.path)
        assertEquals("test_publishable_key", recorded.getHeader("apikey"))
        assertTrue(recorded.getHeader("Content-Type").orEmpty().contains("application/json"))

        val requestJson = JSONObject(recorded.body.readUtf8())
        val payload = requestJson.getJSONObject("payload")
        assertEquals("login", payload.getString("action"))
        assertEquals("kythuat", payload.getString("username"))
        assertEquals("secret123", payload.getString("password"))
        assertEquals(true, payload.getBoolean("remember"))
        assertEquals("SGLMobile/1.0 (Android)", payload.getString("user_agent"))

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"INVALID_CREDENTIALS","message":"Sai tài khoản hoặc mật khẩu."}""")
        )
        val invalidResult = client.login("kythuat", "wrong", remember = false)
        assertEquals(
            ApiResult.ApiError("INVALID_CREDENTIALS", "Sai tài khoản hoặc mật khẩu."),
            invalidResult
        )
    }

    @Test
    fun getDevices_returnsUnauthorizedVsForbiddenDistinctly() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"UNAUTHORIZED","message":"Phiên đăng nhập không hợp lệ."}""")
        )
        val unauthResult = client.getDevices("sgl_sess_expired")
        assertEquals(ApiResult.Unauthorized("Phiên đăng nhập không hợp lệ."), unauthResult)

        val req1 = server.takeRequest()
        val payload1 = JSONObject(req1.body.readUtf8()).getJSONObject("payload")
        assertEquals("get_devices", payload1.getString("action"))
        assertEquals("sgl_sess_expired", payload1.getString("auth_token"))

        server.enqueue(
            MockResponse()
                .setResponseCode(403)
                .setBody("""{"status":"error","code":"FORBIDDEN","message":"Bạn không có quyền xem danh sách thiết bị."}""")
        )
        val forbiddenResult = client.getDevices("sgl_sess_limited")
        assertEquals(
            ApiResult.Forbidden("Bạn không có quyền xem danh sách thiết bị."),
            forbiddenResult
        )

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "status": "ok",
                      "server_time": "2026-12-10T02:30:00Z",
                      "devices": [
                        {
                          "mac": "aa:bb:cc:11:22:33",
                          "anydesk_id": "1482930412",
                          "project": "",
                          "software": null,
                          "mac_ics": "11:22:33:44:55:66",
                          "iot_id": "SGL-QN-042",
                          "imei_sim": "8984010000123",
                          "status": "online",
                          "last_seen": "2026-12-10T02:29:00Z",
                          "app_version": "2.1.0",
                          "storage_mb": "2048",
                          "task_id": "",
                          "notes": null,
                          "qa_date": "2026-12-09"
                        }
                      ]
                    }
                    """.trimIndent()
                )
        )
        val okResult = client.getDevices("sgl_sess_valid")
        assertTrue(okResult is ApiResult.Success)
        val snapshot = (okResult as ApiResult.Success).data
        assertEquals("2026-12-10T02:30:00Z", snapshot.serverTime)
        assertEquals(1, snapshot.devices.size)
        val dev = snapshot.devices.first()
        assertEquals("AABBCC112233", dev.mac)
        assertEquals("1482930412", dev.anydeskId)
        assertEquals("Kho thiết bị", dev.project)
        assertEquals("Radio 3.6", dev.software)
        assertEquals("SGL-QN-042", dev.iotId)
        assertEquals("online", dev.rawStatus)
        assertEquals("", dev.notes)
    }

    @Test
    fun getDeviceUpdates_parsesNextCursorAndDevices() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "status": "ok",
                      "server_time": "2026-12-10T02:30:06Z",
                      "next_cursor": "2026-12-10T02:30:05Z",
                      "devices": [
                        {
                          "mac": "de:ad:be:ef:00:01",
                          "anydesk_id": "998877665",
                          "project": "Quảng Nam",
                          "software": "Radio 4.0",
                          "mac_ics": "",
                          "iot_id": "IOT-99",
                          "imei_sim": "",
                          "status": "busy",
                          "last_seen": "2026-12-10T02:30:04Z",
                          "app_version": "2.2.0",
                          "storage_mb": "1024",
                          "task_id": "T-10",
                          "notes": "Đang cập nhật",
                          "qa_date": "2026-12-10",
                          "updated_at": "2026-12-10T02:30:05Z"
                        }
                      ]
                    }
                    """.trimIndent()
                )
        )

        val result = client.getDeviceUpdates("sgl_sess_valid", since = "2026-12-10T02:30:00Z")
        assertTrue(result is ApiResult.Success)
        val delta = (result as ApiResult.Success).data
        assertEquals("2026-12-10T02:30:06Z", delta.serverTime)
        assertEquals("2026-12-10T02:30:05Z", delta.nextCursor)
        assertEquals(1, delta.devices.size)
        assertEquals("DEADBEEF0001", delta.devices[0].mac)
        assertEquals("busy", delta.devices[0].rawStatus)
        assertEquals("2026-12-10T02:30:05Z", delta.devices[0].updatedAt)

        val recorded = server.takeRequest()
        val payload = JSONObject(recorded.body.readUtf8()).getJSONObject("payload")
        assertEquals("get_device_updates", payload.getString("action"))
        assertEquals("sgl_sess_valid", payload.getString("auth_token"))
        assertEquals("2026-12-10T02:30:00Z", payload.getString("since"))

        // Minimal delta response without server_time
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"ok","next_cursor":"2026-12-10T02:31:00Z","devices":[]}""")
        )
        val minimalDelta = client.getDeviceUpdates("sgl_sess_valid", since = "2026-12-10T02:30:05Z")
        assertEquals(
            ApiResult.Success(
                DeltaUpdatesResponse(
                    serverTime = "",
                    nextCursor = "2026-12-10T02:31:00Z",
                    devices = emptyList()
                )
            ),
            minimalDelta
        )
    }

    @Test
    fun getIotStatus_mapsAllCmsStatusesAndHandlesHtmlOrConfiguredFalse() = runTest {
        // 1. status = 1 -> ONLINE + query parameters check
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "status": "ok",
                      "configured": true,
                      "items": {
                        "SGL-QN-042": {
                          "id": "SGL-QN-042",
                          "name": "Trạm Tam Kỳ",
                          "status": 1,
                          "signal": 24,
                          "temp": 38,
                          "humidity": 65,
                          "firmware": "3.6.1",
                          "last_ping": "10/12/2026 09:30:00",
                          "android_status": 1
                        }
                      }
                    }
                    """.trimIndent()
                )
        )
        val onlineRes = client.getIotStatus("sgl_sess_tok", "SGL-QN-042", force = true)
        assertTrue(onlineRes is ApiResult.Success)
        val onlineStatus = (onlineRes as ApiResult.Success).data
        assertEquals(CmsIotTone.ONLINE, onlineStatus.tone)
        assertEquals("CMS IoT: Online", onlineStatus.shortLabel)
        assertTrue(onlineStatus.detail.contains("Trạm: Trạm Tam Kỳ"))
        assertTrue(onlineStatus.detail.contains("Sóng 4G: 24"))
        assertTrue(onlineStatus.detail.contains("Nhiệt độ: 38°C"))

        val gasReq = server.takeRequest()
        assertEquals("GET", gasReq.method)
        val url = gasReq.requestUrl!!
        assertEquals("/exec", url.encodedPath)
        assertEquals("get_iot_statuses", url.queryParameter("action"))
        assertEquals("SGL-QN-042", url.queryParameter("ids"))
        assertEquals("true", url.queryParameter("force"))
        assertEquals("sgl_sess_tok", url.queryParameter("auth_token"))

        // 2. status = 0 and android_status = 1 -> ONLINE
        val androidOnline = CmsIotInterpreter.interpret(
            "IOT-A",
            """{"status":"ok","configured":true,"items":{"IOT-A":{"status":0,"android_status":1}}}"""
        )
        assertEquals(CmsIotTone.ONLINE, androidOnline.tone)
        assertEquals("CMS IoT: Online", androidOnline.shortLabel)

        // 3. status = 2 -> WARNING
        val warning = CmsIotInterpreter.interpret(
            "IOT-W",
            """{"status":"ok","configured":true,"items":{"IOT-W":{"status":2,"name":"Trạm B"}}}"""
        )
        assertEquals(CmsIotTone.WARNING, warning.tone)
        assertEquals("CMS IoT: Cảnh báo", warning.shortLabel)

        // 4. status = 3 or 4 -> ERROR ("CMS IoT: Lỗi / Alarm")
        val alarm3 = CmsIotInterpreter.interpret(
            "IOT-E3",
            """{"status":"ok","configured":true,"items":{"IOT-E3":{"status":3}}}"""
        )
        val alarm4 = CmsIotInterpreter.interpret(
            "IOT-E4",
            """{"status":"ok","configured":true,"items":{"IOT-E4":{"status":4}}}"""
        )
        assertEquals(CmsIotTone.ERROR, alarm3.tone)
        assertEquals("CMS IoT: Lỗi / Alarm", alarm3.shortLabel)
        assertEquals(CmsIotTone.ERROR, alarm4.tone)
        assertEquals("CMS IoT: Lỗi / Alarm", alarm4.shortLabel)

        // 5. status = 0 and android_status = 0 -> ERROR ("CMS IoT: Offline")
        val offline = CmsIotInterpreter.interpret(
            "IOT-OFF",
            """{"status":"ok","configured":true,"items":{"IOT-OFF":{"status":0,"android_status":0}}}"""
        )
        assertEquals(CmsIotTone.ERROR, offline.tone)
        assertEquals("CMS IoT: Offline", offline.shortLabel)

        // 6. _notFound or missing item -> NEUTRAL ("Không thấy trên CMS")
        val notFound = CmsIotInterpreter.interpret(
            "IOT-404",
            """{"status":"ok","configured":true,"items":{"IOT-404":{"_notFound":true}}}"""
        )
        assertEquals(
            CmsIotStatus(
                tone = CmsIotTone.NEUTRAL,
                shortLabel = "Không thấy trên CMS",
                detail = "Không tìm thấy Mã IoT IOT-404 trên cmsiot.saigoniot.vn"
            ),
            notFound
        )
        val missing = CmsIotInterpreter.interpret(
            "IOT-MISS",
            """{"status":"ok","configured":true,"items":{}}"""
        )
        assertEquals(CmsIotTone.NEUTRAL, missing.tone)
        assertEquals("Không thấy trên CMS", missing.shortLabel)

        // 7. configured = false -> NEUTRAL ("CMS chưa cấu hình")
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"ok","configured":false,"items":{}}""")
        )
        val notConfigured = client.getIotStatus("sgl_sess_tok", "IOT-1", force = false)
        server.takeRequest()
        assertEquals(
            ApiResult.Success(
                CmsIotStatus(
                    tone = CmsIotTone.NEUTRAL,
                    shortLabel = "CMS chưa cấu hình",
                    detail = "Chưa cấu hình tài khoản SaigonIoT CMS."
                )
            ),
            notConfigured
        )

        // 8. GAS FORBIDDEN (does not degrade to Unauthorized) vs UNAUTHORIZED
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"FORBIDDEN","message":"Thiếu quyền devices.check_iot."}""")
        )
        val gasForbidden = client.getIotStatus("sgl_sess_tok", "IOT-1", force = false)
        server.takeRequest()
        assertEquals(ApiResult.Forbidden("Thiếu quyền devices.check_iot."), gasForbidden)

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"UNAUTHORIZED","message":"Phiên hết hạn."}""")
        )
        val gasUnauth = client.getIotStatus("sgl_sess_tok", "IOT-1", force = false)
        server.takeRequest()
        assertEquals(ApiResult.Unauthorized("Phiên hết hạn."), gasUnauth)

        // 9. GAS HTML 500 error page and HTML 200 page -> ApiError without throwing JSONException
        server.enqueue(
            MockResponse()
                .setResponseCode(500)
                .setBody("<html><body><h1>500 Internal Server Error</h1></body></html>")
        )
        val html500 = client.getIotStatus("sgl_sess_tok", "IOT-1", force = true)
        server.takeRequest()
        assertTrue(html500 is ApiResult.ApiError)

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("<!DOCTYPE html><html><title>Google Sign-In</title></html>")
        )
        val html200 = client.getIotStatus("sgl_sess_tok", "IOT-1", force = false)
        server.takeRequest()
        assertTrue(html200 is ApiResult.ApiError)

        // 10. Direct CmsIotInterpreter on malformed HTML & numeric signal=0, plus 302 redirect on GAS
        val badHtmlStatus = CmsIotInterpreter.interpret("IOT-1", "<html>error</html>")
        assertEquals(CmsIotTone.ERROR, badHtmlStatus.tone)

        val unactiveStatus = CmsIotInterpreter.interpret(
            "IOT-U",
            """{"status":"ok","configured":true,"items":{"IOT-U":{"status":0,"is_active":false,"cms_tab":"unactive"}}}"""
        )
        assertEquals(CmsIotTone.WARNING, unactiveStatus.tone)
        assertEquals("CMS IoT: Unactive", unactiveStatus.shortLabel)

        val disabledStatus = CmsIotInterpreter.interpret(
            "IOT-DIS",
            """{"status":"error","code":"CMS_IOT_DISABLED","disabled":true,"message":"Đang tạm tắt"}"""
        )
        assertEquals(CmsIotTone.NEUTRAL, disabledStatus.tone)
        assertEquals("CMS IoT đang tạm tắt", disabledStatus.shortLabel)
        assertEquals("Đang tạm tắt", disabledStatus.detail)

        val zeroSignal = CmsIotInterpreter.interpret(
            "IOT-Z",
            """{"items":{"IOT-Z":{"status":1,"signal":0}}}"""
        )
        assertEquals(CmsIotTone.ONLINE, zeroSignal.tone)
        assertEquals("Sóng 4G: 0", zeroSignal.detail)

        server.enqueue(
            MockResponse()
                .setResponseCode(302)
                .addHeader("Location", server.url("/gas-final").toString())
        )
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"ok","configured":true,"items":{"IOT-R":{"status":1,"name":"Trạm Redirect"}}}""")
        )
        val redirectRes = client.getIotStatus("sgl_sess_tok", "IOT-R", force = false)
        assertTrue(redirectRes is ApiResult.Success)
        assertEquals("CMS IoT: Online", (redirectRes as ApiResult.Success).data.shortLabel)
        val initialReq = server.takeRequest()
        assertEquals("/exec", initialReq.requestUrl!!.encodedPath)
        val redirectedReq = server.takeRequest()
        assertEquals("/gas-final", redirectedReq.path)
    }

    @Test
    fun logout_andNetworkFailure_behaveSafely() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"status":"ok","logged_out":true}"""))
        client.logout("sgl_sess_bye")
        val req = server.takeRequest()
        val payload = JSONObject(req.body.readUtf8()).getJSONObject("payload")
        assertEquals("logout", payload.getString("action"))
        assertEquals("sgl_sess_bye", payload.getString("auth_token"))

        // Shutdown server to simulate IOException network failure
        server.shutdown()
        client.logout("sgl_sess_bye") // best-effort must not throw
        val netErr = client.getDevices("sgl_sess_bye")
        assertTrue(netErr is ApiResult.NetworkError)
    }

    @Test
    fun executeJsonRequest_cancelsInFlightOkHttpCallWhenCoroutineIsCancelled() = runTest {
        val requestStarted = CompletableDeferred<Unit>()
        val callCanceled = CompletableDeferred<Unit>()
        val releaseServerLatch = CountDownLatch(1)
        val instrumentedClient = OkHttpClient.Builder()
            .eventListener(object : EventListener() {
                override fun requestHeadersEnd(call: Call, request: okhttp3.Request) {
                    requestStarted.complete(Unit)
                }

                override fun canceled(call: Call) {
                    callCanceled.complete(Unit)
                }

                override fun callFailed(call: Call, ioe: IOException) {
                    if (call.isCanceled()) {
                        callCanceled.complete(Unit)
                    }
                }
            })
            .build()
        val cancellableApiClient = SglApiClient(
            supabaseUrl = server.url("/rest/v1/rpc/sgl_webhook").toString(),
            supabaseApiKey = "test_publishable_key",
            gasUrl = server.url("/exec").toString(),
            httpClient = instrumentedClient
        )

        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                releaseServerLatch.await(10, TimeUnit.SECONDS)
                return MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"status":"ok","server_time":"2026-12-10T02:30:00Z","devices":[]}""")
            }
        }

        try {
            val elapsedMs = withContext(Dispatchers.Default) {
                val job = launch {
                    cancellableApiClient.getDevices("sgl_sess_valid")
                }
                withTimeout(3_000L) {
                    requestStarted.await()
                }
                val startNanos = System.nanoTime()
                job.cancelAndJoin()
                withTimeout(2_000L) {
                    callCanceled.await()
                }
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)
            }

            assertTrue("Expected OkHttp call cancellation in < 2000ms, was ${elapsedMs}ms", elapsedMs < 2_000L)
        } finally {
            releaseServerLatch.countDown()
        }
    }

    @Test
    fun logout_timesOutQuicklyWhenServerStalls() = runTest {
        val releaseServerLatch = CountDownLatch(1)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                releaseServerLatch.await(10, TimeUnit.SECONDS)
                return MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"status":"ok"}""")
            }
        }

        try {
            val elapsedMs = withContext(Dispatchers.IO) {
                val startNanos = System.nanoTime()
                client.logout("sgl_sess_stalled")
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)
            }

            assertTrue("Expected logout() short timeout < 6000ms, was ${elapsedMs}ms", elapsedMs < 6_000L)
        } finally {
            releaseServerLatch.countDown()
        }
    }

    @Test
    fun assignProject_sendsNormalizedPayloadAndHandlesErrors() = runTest {
        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody(
                    """
                    {
                      "status": "ok",
                      "updated_count": 1,
                      "project": "Box lỗi",
                      "software": "",
                      "notes": "Hỏng LAN, Mất nguồn",
                      "clear_notes": false
                    }
                    """.trimIndent()
                )
        )

        val okRes = client.assignProject(
            authToken = "sgl_sess_admin",
            targetMacs = listOf("aa:bb:cc:11:22:33"),
            project = "Box lỗi",
            notes = "Hỏng LAN, Mất nguồn",
            clearNotes = false
        )
        assertTrue(okRes is ApiResult.Success)
        assertEquals(
            AssignProjectResponse(1, "Box lỗi", "", "Hỏng LAN, Mất nguồn", false),
            (okRes as ApiResult.Success).data
        )

        val recorded = server.takeRequest()
        val payload = JSONObject(recorded.body.readUtf8()).getJSONObject("payload")
        assertEquals("assign_project", payload.getString("action"))
        assertEquals("sgl_sess_admin", payload.getString("auth_token"))
        assertEquals("Box lỗi", payload.getString("project"))
        assertEquals("Hỏng LAN, Mất nguồn", payload.getString("notes"))
        assertEquals(false, payload.getBoolean("clear_notes"))
        assertEquals("AABBCC112233", payload.getJSONArray("target_macs").getString(0))

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"FORBIDDEN","message":"Không có quyền sửa."}""")
        )
        val forbidden = client.assignProject("sgl_sess_viewer", listOf("AABBCC112233"), "Box lỗi")
        assertEquals(ApiResult.Forbidden("Không có quyền sửa."), forbidden)
        server.takeRequest()

        server.enqueue(
            MockResponse()
                .setResponseCode(200)
                .setBody("""{"status":"error","code":"SYSTEM_DISABLED","message":"Hệ thống đang khóa."}""")
        )
        val locked = client.assignProject("sgl_sess_admin", listOf("AABBCC112233"), "Box lỗi")
        assertEquals(ApiResult.ApiError("SYSTEM_DISABLED", "Hệ thống đang khóa."), locked)
    }
}
