package com.sgl.mobile.domain

import java.text.Normalizer
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

object SglNormalizer {

    private val MAC_STRIP_REGEX = Regex("[:\\-\\s]")
    private val NON_DIGIT_REGEX = Regex("[^0-9]")
    private val COMBINING_MARKS_REGEX = Regex("\\p{InCombiningDiacriticalMarks}+")
    private val VN_ZONE: ZoneId = ZoneId.of("Asia/Ho_Chi_Minh")
    private val VN_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss", Locale.US)
    private val VN_HOUR_MINUTE_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("HH:mm", Locale.US)

    /**
     * Normalizes a MAC address to uppercase HEX with `:`, `-`, and whitespace removed.
     */
    fun normalizeMac(raw: String?): String =
        raw.orEmpty()
            .trim()
            .replace(MAC_STRIP_REGEX, "")
            .uppercase(Locale.US)

    /**
     * Strips all non-digit characters from an AnyDesk ID for matching and clipboard copy.
     */
    fun normalizeAnydeskDigits(raw: String?): String =
        raw.orEmpty().replace(NON_DIGIT_REGEX, "")

    /**
     * Formats an AnyDesk ID into space-separated groups of 3 digits from right to left.
     */
    fun formatAnydeskGrouped(raw: String?): String {
        val digits = normalizeAnydeskDigits(raw)
        if (digits.isEmpty()) return ""
        return digits.reversed().chunked(3).joinToString(" ").reversed()
    }

    /**
     * Returns true when [raw] is non-blank and not a sentinel placeholder (`-`, `—`, `null`, `undefined`).
     */
    fun hasValidValue(raw: String?): Boolean {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        return trimmed != "-" &&
            trimmed != "—" &&
            !trimmed.equals("null", ignoreCase = true) &&
            !trimmed.equals("undefined", ignoreCase = true)
    }

    /**
     * Folds Vietnamese diacritics and `đ`/`Đ` to ASCII lowercase for accent-insensitive search.
     */
    fun foldVietnameseAccents(raw: String?): String {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        return Normalizer.normalize(trimmed, Normalizer.Form.NFD)
            .replace(COMBINING_MARKS_REGEX, "")
            .replace('đ', 'd')
            .replace('Đ', 'd')
            .lowercase(Locale.US)
            .trim()
    }

    /**
     * Returns true when [project] represents a fault/repair project (e.g. "Box lỗi", "Trả sửa", "Error").
     */
    fun isErrorProject(project: String?): Boolean {
        val normalized = foldVietnameseAccents(project)
        if (normalized.isEmpty()) return false
        return normalized.contains("loi") ||
            normalized.contains("tra sua") ||
            normalized.contains("error")
    }

    /**
     * Formats storage capacity (provided in MB) as MB or GB, returning `—` for missing/invalid values.
     */
    fun formatStorage(storageMb: String?): String {
        if (!hasValidValue(storageMb)) return "—"
        val trimmed = storageMb!!.trim()
        val numericMb = trimmed.toDoubleOrNull()
        if (numericMb == null) {
            return if (trimmed.endsWith("MB", ignoreCase = true) || trimmed.endsWith("GB", ignoreCase = true)) {
                trimmed
            } else {
                "$trimmed MB"
            }
        }
        if (!numericMb.isFinite() || numericMb < 0.0) return "—"
        return if (numericMb >= 1024.0) {
            String.format(Locale.US, "%.1f GB", numericMb / 1024.0)
        } else if (numericMb % 1.0 == 0.0) {
            "${numericMb.toLong()} MB"
        } else {
            String.format(Locale.US, "%.1f MB", numericMb)
        }
    }

    /**
     * Formats an ISO-8601 timestamp in `Asia/Ho_Chi_Minh` (`dd/MM/yyyy HH:mm:ss`), or `—` if invalid.
     */
    fun formatVnTimestamp(iso: String?): String {
        val epochMs = HeartbeatEvaluator.parseIsoEpochMs(iso) ?: return "—"
        return Instant.ofEpochMilli(epochMs)
            .atZone(VN_ZONE)
            .format(VN_FORMATTER)
    }

    /**
     * Formats an epoch timestamp in milliseconds as `HH:mm` in `Asia/Ho_Chi_Minh`.
     */
    fun formatVnHourMinute(epochMs: Long): String =
        Instant.ofEpochMilli(epochMs)
            .atZone(VN_ZONE)
            .format(VN_HOUR_MINUTE_FORMATTER)
}
