package com.sgl.mobile.domain

import org.json.JSONException
import org.json.JSONObject
import java.util.Locale

object CmsIotInterpreter {

    /**
     * Maps raw GAS `get_iot_statuses` JSON text for [iotId] to a [CmsIotStatus].
     * Never throws [JSONException] on malformed or non-JSON input.
     */
    fun interpret(iotId: String, jsonText: String): CmsIotStatus {
        val json = try {
            if (jsonText.isBlank()) return invalidPayloadStatus()
            JSONObject(jsonText)
        } catch (_: JSONException) {
            return invalidPayloadStatus()
        }
        return interpret(iotId, json)
    }

    internal fun interpret(iotId: String, json: JSONObject): CmsIotStatus {
        val code = json.optPresentValue("code")?.uppercase(Locale.US).orEmpty()
        if (json.optBoolean("disabled", false) || code == "CMS_IOT_DISABLED") {
            val disabledMsg = json.optPresentValue("message")
                ?: "Tính năng Check IoT (SaigonIoT CMS) đang tạm tắt."
            return CmsIotStatus(
                tone = CmsIotTone.NEUTRAL,
                shortLabel = "CMS IoT đang tạm tắt",
                detail = disabledMsg
            )
        }

        val status = if (json.isNull("status")) "" else json.optString("status", "")
        if (status.equals("error", ignoreCase = true)) {
            val errMsg = json.optPresentValue("message") ?: "Không thể kiểm tra SaigonIoT CMS."
            return CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "Lỗi kiểm tra CMS",
                detail = errMsg
            )
        }

        if (json.has("configured") && !json.optBoolean("configured", true)) {
            return CmsIotStatus(
                tone = CmsIotTone.NEUTRAL,
                shortLabel = "CMS chưa cấu hình",
                detail = "Chưa cấu hình tài khoản SaigonIoT CMS."
            )
        }

        val cleanId = iotId.trim()
        val items = json.optJSONObject("items")
        val item = items?.optJSONObject(cleanId) ?: items?.optJSONObject(iotId)
        if (item == null || item.optBoolean("_notFound", false)) {
            val displayId = cleanId.ifEmpty { iotId }
            return CmsIotStatus(
                tone = CmsIotTone.NEUTRAL,
                shortLabel = "Không thấy trên CMS",
                detail = "Không tìm thấy Mã IoT $displayId trên cmsiot.saigoniot.vn"
            )
        }

        val detail = buildDetail(item)
        val rawTab = item.optPresentValue("cms_tab")?.lowercase(Locale.US).orEmpty()
        when (rawTab) {
            "online" -> return CmsIotStatus(
                tone = CmsIotTone.ONLINE,
                shortLabel = "CMS IoT: Online",
                detail = detail
            )
            "warning" -> return CmsIotStatus(
                tone = CmsIotTone.WARNING,
                shortLabel = "CMS IoT: Cảnh báo",
                detail = detail
            )
            "error" -> return CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "CMS IoT: Lỗi / Alarm",
                detail = detail
            )
            "alarm" -> return CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "CMS IoT: Alarm",
                detail = detail
            )
            "offline" -> return CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "CMS IoT: Offline",
                detail = detail
            )
            "unactive" -> return CmsIotStatus(
                tone = CmsIotTone.WARNING,
                shortLabel = "CMS IoT: Unactive",
                detail = detail
            )
        }

        if (item.isExplicitlyInactive()) {
            return CmsIotStatus(
                tone = CmsIotTone.WARNING,
                shortLabel = "CMS IoT: Unactive",
                detail = detail
            )
        }

        val st = if (item.isNull("status")) -1 else item.optInt("status", -1)
        val androidSt = if (item.isNull("android_status")) -1 else item.optInt("android_status", -1)

        return when {
            st == 1 || (st == 0 && androidSt == 1) -> CmsIotStatus(
                tone = CmsIotTone.ONLINE,
                shortLabel = "CMS IoT: Online",
                detail = detail
            )
            st == 2 -> CmsIotStatus(
                tone = CmsIotTone.WARNING,
                shortLabel = "CMS IoT: Cảnh báo",
                detail = detail
            )
            st == 3 || st == 4 -> CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "CMS IoT: Lỗi / Alarm",
                detail = detail
            )
            else -> CmsIotStatus(
                tone = CmsIotTone.ERROR,
                shortLabel = "CMS IoT: Offline",
                detail = detail
            )
        }
    }

    private fun JSONObject.isExplicitlyInactive(): Boolean {
        if (!has("is_active") || isNull("is_active")) return false
        val raw = opt("is_active") ?: return false
        return when (raw) {
            is Boolean -> !raw
            is Number -> raw.toInt() == 0
            else -> raw.toString().trim().let {
                it.equals("false", ignoreCase = true) || it == "0"
            }
        }
    }

    private fun buildDetail(item: JSONObject): String {
        val parts = ArrayList<String>(6)
        item.optPresentValue("name")?.let { parts.add("Trạm: $it") }
        item.optPresentValue("signal")?.let { parts.add("Sóng 4G: $it") }
        item.optPresentValue("temp")?.let { parts.add("Nhiệt độ: $it°C") }
        item.optPresentValue("humidity")?.let { parts.add("Độ ẩm: $it%") }
        item.optPresentValue("firmware")?.let { parts.add("FW: $it") }
        item.optPresentValue("last_ping")?.let { parts.add("Ping: $it") }
        return if (parts.isEmpty()) "Nguồn: cmsiot.saigoniot.vn" else parts.joinToString(" | ")
    }

    private fun invalidPayloadStatus() = CmsIotStatus(
        tone = CmsIotTone.ERROR,
        shortLabel = "Lỗi dữ liệu CMS",
        detail = "Phản hồi CMS IoT không phải JSON hợp lệ."
    )

    private fun JSONObject.optPresentValue(key: String): String? {
        if (!has(key) || isNull(key)) return null
        val value = opt(key) ?: return null
        if (value == JSONObject.NULL) return null
        val trimmed = value.toString().trim()
        return trimmed.ifEmpty { null }
    }
}
