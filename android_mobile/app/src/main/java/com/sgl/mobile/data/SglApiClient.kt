package com.sgl.mobile.data

import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.CmsIotInterpreter
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.domain.SglUser
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

interface SglRemoteApi {
    suspend fun login(username: String, password: String, remember: Boolean): ApiResult<LoginResponse>
    suspend fun logout(authToken: String)
    suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot>
    suspend fun getDeviceUpdates(authToken: String, since: String): ApiResult<DeltaUpdatesResponse>
    suspend fun getIotStatus(authToken: String, iotId: String, force: Boolean): ApiResult<CmsIotStatus>
    suspend fun assignProject(
        authToken: String,
        targetMacs: List<String>,
        project: String,
        software: String = "",
        notes: String = "",
        clearNotes: Boolean = false
    ): ApiResult<AssignProjectResponse>
}

class SglApiClient(
    private val supabaseUrl: String,
    private val supabaseApiKey: String,
    private val gasUrl: String,
    private val httpClient: OkHttpClient
) : SglRemoteApi {

    private val supabaseClient: OkHttpClient = httpClient.newBuilder()
        .callTimeout(SUPABASE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val logoutClient: OkHttpClient = httpClient.newBuilder()
        .connectTimeout(LOGOUT_CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(LOGOUT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .callTimeout(LOGOUT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    private val gasClient: OkHttpClient = httpClient.newBuilder()
        .callTimeout(GAS_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    /**
     * Authenticates a user against Supabase RPC `sgl_webhook` (`login`) and returns an [AuthSession].
     */
    override suspend fun login(username: String, password: String, remember: Boolean): ApiResult<LoginResponse> {
        val payload = JSONObject()
            .put("action", "login")
            .put("username", username)
            .put("password", password)
            .put("remember", remember)
            .put("user_agent", USER_AGENT)

        return executeSupabaseAction(payload).flatMapSuccess(::parseLoginResponse)
    }

    /**
     * Best-effort session revocation via Supabase RPC `logout`; network/server errors are ignored.
     */
    override suspend fun logout(authToken: String) {
        if (authToken.isBlank()) return
        val payload = JSONObject()
            .put("action", "logout")
            .put("auth_token", authToken)
        val request = buildSupabasePostRequest(payload) ?: return
        suspendCancellableCoroutine { continuation ->
            val call = logoutClient.newCall(request)
            continuation.invokeOnCancellation {
                call.cancel()
            }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) {
                        continuation.resume(Unit)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    response.close()
                    if (continuation.isActive) {
                        continuation.resume(Unit)
                    }
                }
            })
        }
    }

    /**
     * Fetches the full read-only device inventory scoped to the caller's session token.
     */
    override suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot> {
        val payload = JSONObject()
            .put("action", "get_devices")
            .put("auth_token", authToken)

        return executeSupabaseAction(payload).flatMapSuccess { json ->
            ApiResult.Success(
                DevicesSnapshot(
                    serverTime = json.optSafeString("server_time").trim(),
                    devices = parseDevices(json.optJSONArray("devices"))
                )
            )
        }
    }

    /**
     * Fetches incremental device updates since [since] via Supabase RPC `get_device_updates`.
     */
    override suspend fun getDeviceUpdates(authToken: String, since: String): ApiResult<DeltaUpdatesResponse> {
        val payload = JSONObject()
            .put("action", "get_device_updates")
            .put("auth_token", authToken)
            .put("since", since)

        return executeSupabaseAction(payload).flatMapSuccess { json ->
            val serverTime = json.optSafeString("server_time").trim()
            val nextCursor = json.optSafeString("next_cursor").trim().ifEmpty { serverTime }
            ApiResult.Success(
                DeltaUpdatesResponse(
                    serverTime = serverTime,
                    nextCursor = nextCursor,
                    devices = parseDevices(json.optJSONArray("devices"))
                )
            )
        }
    }

    /**
     * Queries SaigonIoT CMS live status through the GAS Bridge (`get_iot_statuses`).
     * Distinguishes `UNAUTHORIZED` from `FORBIDDEN` and turns non-JSON/5xx responses into [ApiResult.ApiError].
     */
    override suspend fun getIotStatus(
        authToken: String,
        iotId: String,
        force: Boolean
    ): ApiResult<CmsIotStatus> {
        val cleanIotId = iotId.trim()
        if (cleanIotId.isEmpty()) {
            return ApiResult.ApiError("INVALID_IOT_ID", "Thiếu Mã IoT để kiểm tra.")
        }

        val urlBuilder = gasUrl.toHttpUrlOrNull()?.newBuilder()
            ?: return ApiResult.ApiError("INVALID_URL", "URL GAS Bridge không hợp lệ.")

        val url = urlBuilder
            .addQueryParameter("action", "get_iot_statuses")
            .addQueryParameter("ids", cleanIotId)
            .addQueryParameter("force", force.toString())
            .addQueryParameter("auth_token", authToken)
            .build()

        val request = Request.Builder()
            .url(url)
            .get()
            .build()

        return executeJsonRequest(gasClient, request, "GAS Bridge").flatMapSuccess { json ->
            ApiResult.Success(CmsIotInterpreter.interpret(cleanIotId, json))
        }
    }

    /**
     * Transfers one or more devices to [project] and optionally updates or clears their technical notes
     * via Supabase RPC `assign_project`.
     */
    override suspend fun assignProject(
        authToken: String,
        targetMacs: List<String>,
        project: String,
        software: String,
        notes: String,
        clearNotes: Boolean
    ): ApiResult<AssignProjectResponse> {
        val cleanProject = project.trim()
        if (cleanProject.isEmpty()) {
            return ApiResult.ApiError("INVALID_PROJECT", "Vui lòng nhập tên dự án.")
        }
        val normalizedMacs = targetMacs
            .map { SglNormalizer.normalizeMac(it) }
            .filter { it.isNotEmpty() }
            .distinct()
        if (normalizedMacs.isEmpty()) {
            return ApiResult.ApiError("INVALID_MAC", "Thiếu địa chỉ MAC thiết bị.")
        }

        val cleanSoftware = software.trim()
        val cleanNotes = notes.trim().take(MAX_NOTES_LENGTH)
        val effectiveClear = clearNotes && cleanNotes.isEmpty()

        val macArray = JSONArray()
        for (mac in normalizedMacs) {
            macArray.put(mac)
        }

        val payload = JSONObject()
            .put("action", "assign_project")
            .put("auth_token", authToken)
            .put("project", cleanProject)
            .put("software", cleanSoftware)
            .put("notes", cleanNotes)
            .put("clear_notes", effectiveClear)
            .put("target_macs", macArray)

        return executeSupabaseAction(payload).flatMapSuccess { json ->
            val responseProject = json.optSafeString("project").trim().ifEmpty { cleanProject }
            val responseSoftware = json.optSafeString("software").trim().ifEmpty { cleanSoftware }
            val responseNotes = if (json.has("notes") && !json.isNull("notes")) {
                json.optSafeString("notes").trim().take(MAX_NOTES_LENGTH)
            } else {
                cleanNotes
            }
            val responseClear = if (json.has("clear_notes") && !json.isNull("clear_notes")) {
                json.optBoolean("clear_notes", effectiveClear) && responseNotes.isEmpty()
            } else {
                effectiveClear
            }
            ApiResult.Success(
                AssignProjectResponse(
                    updatedCount = json.optInt("updated_count", normalizedMacs.size),
                    project = responseProject,
                    software = responseSoftware,
                    notes = responseNotes,
                    clearNotes = responseClear
                )
            )
        }
    }

    private inline fun <T, R> ApiResult<T>.flatMapSuccess(
        transform: (T) -> ApiResult<R>
    ): ApiResult<R> = when (this) {
        is ApiResult.Success -> transform(data)
        is ApiResult.Unauthorized -> this
        is ApiResult.Forbidden -> this
        is ApiResult.NetworkError -> this
        is ApiResult.ApiError -> this
    }

    private suspend fun executeSupabaseAction(payload: JSONObject): ApiResult<JSONObject> {
        val request = buildSupabasePostRequest(payload)
            ?: return ApiResult.ApiError("INVALID_URL", "URL Supabase RPC không hợp lệ.")
        return executeJsonRequest(supabaseClient, request, "Supabase")
    }

    private fun buildSupabasePostRequest(payload: JSONObject): Request? {
        val url = supabaseUrl.toHttpUrlOrNull() ?: return null
        val wrappedBody = JSONObject().put("payload", payload).toString()
        return Request.Builder()
            .url(url)
            .header("apikey", supabaseApiKey)
            .post(wrappedBody.toRequestBody(JSON_MEDIA_TYPE))
            .build()
    }

    private suspend fun executeJsonRequest(
        client: OkHttpClient,
        request: Request,
        serverLabel: String
    ): ApiResult<JSONObject> = suspendCancellableCoroutine { continuation ->
        val call = client.newCall(request)
        continuation.invokeOnCancellation {
            call.cancel()
        }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!continuation.isActive) return
                continuation.resume(
                    ApiResult.NetworkError(e.message ?: "Lỗi kết nối mạng tới $serverLabel.")
                )
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    val result = response.use { res ->
                        parseJsonResponse(res, serverLabel)
                    }
                    if (continuation.isActive) {
                        continuation.resume(result)
                    }
                } catch (e: IOException) {
                    if (continuation.isActive) {
                        continuation.resume(
                            ApiResult.NetworkError(e.message ?: "Lỗi kết nối mạng tới $serverLabel.")
                        )
                    }
                } catch (e: CancellationException) {
                    if (continuation.isActive) {
                        continuation.cancel(e)
                    }
                } catch (t: Throwable) {
                    if (continuation.isActive) {
                        continuation.resumeWithException(t)
                    }
                }
            }
        })
    }

    private fun parseJsonResponse(
        response: Response,
        serverLabel: String
    ): ApiResult<JSONObject> {
        val statusCode = response.code
        val bodyText = response.body?.string().orEmpty()
        val json = try {
            if (bodyText.isBlank()) null else JSONObject(bodyText)
        } catch (_: JSONException) {
            null
        }

        if (statusCode >= 500) {
            val code = json?.optSafeString("code")?.trim().orEmpty().ifEmpty { "HTTP_$statusCode" }
            val message = json?.optSafeString("message")?.trim().orEmpty()
                .ifEmpty { "Máy chủ $serverLabel gặp lỗi (HTTP $statusCode)." }
            return ApiResult.ApiError(code, message)
        }

        if (json == null) {
            return ApiResult.ApiError(
                code = "INVALID_JSON",
                message = "Phản hồi từ $serverLabel không phải JSON hợp lệ (HTTP $statusCode)."
            )
        }

        val status = json.optSafeString("status").trim()
        if (!status.equals("ok", ignoreCase = true)) {
            val code = json.optSafeString("code").trim().uppercase(Locale.US)
            val message = json.optSafeString("message").trim()
                .ifEmpty { json.optSafeString("error").trim() }
                .ifEmpty { "Lỗi máy chủ $serverLabel (HTTP $statusCode)." }
            return when (code) {
                "UNAUTHORIZED" -> ApiResult.Unauthorized(message)
                "FORBIDDEN" -> ApiResult.Forbidden(message)
                else -> ApiResult.ApiError(
                    code = code.ifEmpty {
                        if (statusCode >= 400) "HTTP_$statusCode" else "API_ERROR"
                    },
                    message = message
                )
            }
        }

        if (!response.isSuccessful) {
            return ApiResult.ApiError(
                code = "HTTP_$statusCode",
                message = "Lỗi HTTP $statusCode từ $serverLabel."
            )
        }

        return ApiResult.Success(json)
    }

    private fun parseLoginResponse(json: JSONObject): ApiResult<LoginResponse> {
        val token = json.optSafeString("session_token").trim()
        val userObj = json.optJSONObject("user")
        if (token.isEmpty() || userObj == null) {
            return ApiResult.ApiError(
                code = "INVALID_RESPONSE",
                message = "Phản hồi đăng nhập thiếu thông tin phiên."
            )
        }
        val session = AuthSession(
            token = token,
            expiresAt = json.optSafeString("expires_at").trim(),
            user = parseUser(userObj)
        )
        return ApiResult.Success(LoginResponse(session))
    }

    private fun parseUser(userObj: JSONObject): SglUser =
        SglUser(
            id = userObj.optLong("id", 0L),
            username = userObj.optSafeString("username").trim(),
            fullName = userObj.optSafeString("full_name").trim(),
            role = userObj.optSafeString("role").trim(),
            permissions = parseStringArray(userObj.optJSONArray("permissions")).toSet(),
            allowedProjects = parseStringArray(userObj.optJSONArray("allowed_projects"))
        )

    private fun parseStringArray(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        return buildList(array.length()) {
            for (i in 0 until array.length()) {
                if (!array.isNull(i)) {
                    val value = array.opt(i)?.toString()?.trim().orEmpty()
                    if (value.isNotEmpty()) add(value)
                }
            }
        }
    }

    private fun parseDevices(array: JSONArray?): List<Device> {
        if (array == null) return emptyList()
        return buildList(array.length()) {
            for (i in 0 until array.length()) {
                val obj = array.optJSONObject(i) ?: continue
                add(
                    Device(
                        mac = SglNormalizer.normalizeMac(obj.optSafeString("mac")),
                        anydeskId = obj.optSafeString("anydesk_id").trim(),
                        project = obj.optSafeString("project").trim().ifEmpty { DEFAULT_PROJECT },
                        software = obj.optSafeString("software").trim().ifEmpty { DEFAULT_SOFTWARE },
                        macIcs = obj.optSafeString("mac_ics").trim(),
                        iotId = obj.optSafeString("iot_id").trim(),
                        imeiSim = obj.optSafeString("imei_sim").trim(),
                        rawStatus = obj.optSafeString("status").trim(),
                        lastSeen = obj.optSafeString("last_seen").trim(),
                        appVersion = obj.optSafeString("app_version").trim(),
                        storageMb = obj.optSafeString("storage_mb").trim(),
                        taskId = obj.optSafeString("task_id").trim(),
                        notes = obj.optSafeString("notes").trim(),
                        qaDate = obj.optSafeString("qa_date").trim(),
                        updatedAt = obj.optSafeString("updated_at").trim()
                    )
                )
            }
        }
    }

    private fun JSONObject.optSafeString(key: String, default: String = ""): String {
        if (!has(key) || isNull(key)) return default
        val value = opt(key)
        if (value == null || value == JSONObject.NULL) return default
        return value.toString()
    }

    private companion object {
        const val SUPABASE_TIMEOUT_SECONDS = 15L
        const val LOGOUT_CONNECT_TIMEOUT_SECONDS = 2L
        const val LOGOUT_TIMEOUT_SECONDS = 3L
        const val GAS_TIMEOUT_SECONDS = 25L
        const val USER_AGENT = "SGLMobile/1.0 (Android)"
        const val DEFAULT_PROJECT = "Kho thiết bị"
        const val DEFAULT_SOFTWARE = "Radio 3.6"
        const val MAX_NOTES_LENGTH = 500
        const val JSON_CONTENT_TYPE = "application/json; charset=utf-8"
        val JSON_MEDIA_TYPE = JSON_CONTENT_TYPE.toMediaType()
    }
}
