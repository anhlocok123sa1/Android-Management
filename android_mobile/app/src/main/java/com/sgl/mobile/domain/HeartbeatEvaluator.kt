package com.sgl.mobile.domain

import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException

object HeartbeatEvaluator {

    const val OFFLINE_THRESHOLD_MS: Long = 12 * 60 * 1000L

    private val SPACE_TIMESTAMP_REGEX = Regex("^\\d{4}-\\d{2}-\\d{2}\\s+\\d{2}:.*")
    private val WHITESPACE_RUN_REGEX = Regex("\\s+")
    private val COMPACT_OFFSET_REGEX = Regex("([+-]\\d{2})(\\d{2})$")
    private val SHORT_OFFSET_REGEX = Regex("([+-]\\d{2})$")

    /**
     * Parses an ISO-8601 timestamp (including UTC `Z` with microseconds or `+07:00` offsets) to epoch ms.
     */
    fun parseIsoEpochMs(iso: String?): Long? {
        if (!SglNormalizer.hasValidValue(iso)) return null
        var normalized = iso!!.trim()
        if (SPACE_TIMESTAMP_REGEX.matches(normalized)) {
            normalized = normalized.replaceFirst(WHITESPACE_RUN_REGEX, "T")
        }
        // OffsetDateTime requires colon in numeric offsets (+07:00); convert +0700 or +07 if present.
        if (COMPACT_OFFSET_REGEX.containsMatchIn(normalized)) {
            normalized = COMPACT_OFFSET_REGEX.replace(normalized, "$1:$2")
        } else if (SHORT_OFFSET_REGEX.containsMatchIn(normalized)) {
            normalized = SHORT_OFFSET_REGEX.replace(normalized, "$1:00")
        }
        return try {
            OffsetDateTime.parse(normalized, DateTimeFormatter.ISO_OFFSET_DATE_TIME)
                .toInstant()
                .toEpochMilli()
        } catch (_: DateTimeParseException) {
            try {
                Instant.parse(normalized).toEpochMilli()
            } catch (_: DateTimeParseException) {
                null
            }
        }
    }

    /**
     * Evaluates device status locally so devices exceeding 12 minutes without a delta update turn OFFLINE,
     * while preserving `BUSY` regardless of timestamp age or format.
     */
    fun evaluateStatus(device: Device, nowEpochMs: Long): DeviceStatus {
        if (device.rawStatus.trim().equals("busy", ignoreCase = true)) {
            return DeviceStatus.BUSY
        }
        val lastSeenMs = parseIsoEpochMs(device.lastSeen) ?: return DeviceStatus.OFFLINE
        val elapsedMs = nowEpochMs - lastSeenMs
        return if (elapsedMs <= OFFLINE_THRESHOLD_MS) {
            DeviceStatus.ONLINE
        } else {
            DeviceStatus.OFFLINE
        }
    }

    /**
     * Formats relative elapsed time from [lastSeenIso] to [nowEpochMs] in Vietnamese.
     */
    fun formatRelativeTime(lastSeenIso: String?, nowEpochMs: Long): String {
        val lastSeenMs = parseIsoEpochMs(lastSeenIso) ?: return "Chưa kết nối"
        val elapsedMs = (nowEpochMs - lastSeenMs).coerceAtLeast(0L)
        val mins = elapsedMs / 60_000L
        if (mins < 1L) return "Vừa xong"
        if (mins < 60L) return "$mins phút trước"
        val hours = mins / 60L
        if (hours < 24L) return "$hours giờ trước"
        val days = hours / 24L
        return "$days ngày trước"
    }
}
