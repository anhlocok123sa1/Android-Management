package com.sgl.mobile.domain

import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets

object BarcodeMatcher {

    private val WHITESPACE_REGEX = Regex("\\s+")
    private val URL_SCAN_KEYS = listOf("q", "scan", "code")

    /**
     * Extracts a lookup code from a raw scan string. If [rawScan] is an HTTP(S) deep-link URL,
     * returns the first non-blank query parameter among `q`, `scan`, or `code`.
     */
    fun extractScannedCode(rawScan: String?): String {
        val trimmed = rawScan?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        if (!trimmed.startsWith("http://", ignoreCase = true) &&
            !trimmed.startsWith("https://", ignoreCase = true)
        ) {
            return trimmed
        }
        val query = runCatching { URI(trimmed).rawQuery }.getOrNull() ?: return trimmed
        if (query.isBlank()) return trimmed
        val params = LinkedHashMap<String, String>()
        for (pair in query.split('&')) {
            if (pair.isBlank()) continue
            val sepIdx = pair.indexOf('=')
            val rawKey = if (sepIdx >= 0) pair.substring(0, sepIdx) else pair
            val rawValue = if (sepIdx >= 0) pair.substring(sepIdx + 1) else ""
            val key = decodeQueryComponent(rawKey)
            val value = decodeQueryComponent(rawValue).trim()
            if (key.isNotEmpty() && value.isNotEmpty() && key !in params) {
                params[key] = value
            }
        }
        for (candidateKey in URL_SCAN_KEYS) {
            val found = params[candidateKey]
            if (!found.isNullOrBlank()) return found
        }
        return trimmed
    }

    /**
     * Matches a scanned barcode/QR string against [devices] in priority order:
     * (1) AnyDesk digits, (2) IoT ID, (3) MAC / MAC_ICS, (4) IMEI SIM.
     * Rejects blank, sentinel placeholder values, and all-zero AnyDesk digit strings.
     */
    fun findMatch(rawScan: String?, devices: List<Device>): Device? {
        val scanTrimmed = extractScannedCode(rawScan)
        if (!SglNormalizer.hasValidValue(scanTrimmed) || devices.isEmpty()) return null

        // Pass 1: AnyDesk ID (digits only, reject empty or all-zero strings)
        val scanDigits = SglNormalizer.normalizeAnydeskDigits(scanTrimmed)
        if (isValidAnydeskDigits(scanDigits)) {
            devices.firstOrNull { device ->
                SglNormalizer.hasValidValue(device.anydeskId) &&
                    SglNormalizer.normalizeAnydeskDigits(device.anydeskId).let {
                        isValidAnydeskDigits(it) && it == scanDigits
                    }
            }?.let { return it }
        }

        // Pass 2: IoT ID (trimmed, case-insensitive)
        devices.firstOrNull { device ->
            SglNormalizer.hasValidValue(device.iotId) &&
                device.iotId.trim().equals(scanTrimmed, ignoreCase = true)
        }?.let { return it }

        // Pass 3: MAC or MAC_ICS (normalized uppercase HEX without separators)
        val scanMac = SglNormalizer.normalizeMac(scanTrimmed)
        if (scanMac.isNotEmpty()) {
            devices.firstOrNull { device ->
                matchesNormalizedMac(device.mac, scanMac) ||
                    matchesNormalizedMac(device.macIcs, scanMac)
            }?.let { return it }
        }

        // Pass 4: IMEI SIM (whitespace-clean, case-insensitive)
        val scanImei = scanTrimmed.replace(WHITESPACE_REGEX, "")
        return devices.firstOrNull { device ->
            SglNormalizer.hasValidValue(device.imeiSim) &&
                device.imeiSim.replace(WHITESPACE_REGEX, "").equals(scanImei, ignoreCase = true)
        }
    }

    private fun isValidAnydeskDigits(digits: String): Boolean =
        digits.isNotEmpty() && !digits.all { it == '0' }

    private fun matchesNormalizedMac(rawField: String, scanMac: String): Boolean {
        if (!SglNormalizer.hasValidValue(rawField)) return false
        val normalized = SglNormalizer.normalizeMac(rawField)
        return normalized.isNotEmpty() && normalized == scanMac
    }

    private fun decodeQueryComponent(value: String): String =
        runCatching { URLDecoder.decode(value, StandardCharsets.UTF_8.name()) }.getOrDefault(value)
}
