package com.sgl.mobile.domain

object BarcodeMatcher {

    private val WHITESPACE_REGEX = Regex("\\s+")

    /**
     * Matches a scanned barcode/QR string against [devices] in priority order:
     * (1) AnyDesk digits, (2) IoT ID, (3) MAC / MAC_ICS, (4) IMEI SIM.
     * Rejects blank, sentinel placeholder values, and all-zero AnyDesk digit strings.
     */
    fun findMatch(rawScan: String?, devices: List<Device>): Device? {
        if (!SglNormalizer.hasValidValue(rawScan) || devices.isEmpty()) return null
        val scanTrimmed = rawScan!!.trim()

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
                device.imeiSim.trim().replace(WHITESPACE_REGEX, "").equals(scanImei, ignoreCase = true)
        }
    }

    private fun isValidAnydeskDigits(digits: String): Boolean =
        digits.isNotEmpty() && !digits.all { it == '0' }

    private fun matchesNormalizedMac(rawField: String, scanMac: String): Boolean {
        if (!SglNormalizer.hasValidValue(rawField)) return false
        val normalized = SglNormalizer.normalizeMac(rawField)
        return normalized.isNotEmpty() && normalized == scanMac
    }
}
