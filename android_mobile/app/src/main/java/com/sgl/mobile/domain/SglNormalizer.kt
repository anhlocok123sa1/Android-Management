package com.sgl.mobile.domain

import java.text.Normalizer
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

object SglNormalizer {

    private val COMBINING_MARKS_REGEX = Regex("\\p{InCombiningDiacriticalMarks}+")
    private val VN_ZONE: ZoneId = ZoneId.of("Asia/Ho_Chi_Minh")
    private val VN_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss", Locale.US)
    private val VN_HOUR_MINUTE_FORMATTER: DateTimeFormatter =
        DateTimeFormatter.ofPattern("HH:mm", Locale.US)

    /**
     * Normalizes a MAC address to uppercase HEX with `:`, `-`, and whitespace removed.
     */
    fun normalizeMac(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        val len = raw.length
        var sb: StringBuilder? = null
        var start = 0
        var end = len
        while (start < end && raw[start].isWhitespace()) start++
        while (end > start && raw[end - 1].isWhitespace()) end--
        if (start >= end) return ""

        for (i in start until end) {
            val ch = raw[i]
            val skip = ch == ':' || ch == '-' || ch.isWhitespace()
            val mapped = if (ch in 'a'..'f' || ch in 'g'..'z') (ch - 32) else ch
            if (skip) {
                if (sb == null) {
                    sb = StringBuilder(end - start).append(raw, start, i)
                }
            } else if (mapped != ch) {
                if (sb == null) {
                    sb = StringBuilder(end - start).append(raw, start, i)
                }
                sb.append(mapped)
            } else {
                sb?.append(ch)
            }
        }
        return sb?.toString() ?: raw.substring(start, end)
    }

    /**
     * Strips all non-digit characters from an AnyDesk ID for matching and clipboard copy.
     */
    fun normalizeAnydeskDigits(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        var sb: StringBuilder? = null
        for (i in 0 until raw.length) {
            val ch = raw[i]
            if (ch in '0'..'9') {
                sb?.append(ch)
            } else if (sb == null) {
                sb = StringBuilder(raw.length).append(raw, 0, i)
            }
        }
        return sb?.toString() ?: raw
    }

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
     * Uses an ASCII fast-path to bypass Unicode NFD decomposition and regex work.
     */
    fun foldVietnameseAccents(raw: String?): String {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        var allAscii = true
        for (i in 0 until trimmed.length) {
            if (trimmed[i].code >= 128) {
                allAscii = false
                break
            }
        }
        if (allAscii) {
            return trimmed.lowercase(Locale.US)
        }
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
