package com.sgl.mobile.data

import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.RecentScanEntry
import com.sgl.mobile.domain.SglNormalizer
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Maintains up to [maxEntries] recently viewed/scanned devices, deduplicated by normalized MAC
 * with the most recently inspected device at index 0.
 */
class RecentScanStore(
    private val file: File,
    private val maxEntries: Int = 8
) {

    private val lock = Any()

    fun load(): List<RecentScanEntry> = synchronized(lock) {
        loadInternal()
    }

    fun record(device: Device): List<RecentScanEntry> = synchronized(lock) {
        val normalizedMac = normalizeEntryMac(device.mac)
        if (normalizedMac.isEmpty()) return loadInternal()
        val anydeskDigits = SglNormalizer.normalizeAnydeskDigits(device.anydeskId)
        val displayLabel = when {
            SglNormalizer.hasValidValue(device.iotId) -> device.iotId.trim()
            anydeskDigits.isNotEmpty() -> SglNormalizer.formatAnydeskGrouped(anydeskDigits)
            else -> normalizedMac
        }
        val newEntry = RecentScanEntry(
            mac = normalizedMac,
            displayLabel = displayLabel,
            anydeskDigits = anydeskDigits
        )
        val limit = maxEntries.coerceAtLeast(0)
        if (limit == 0) {
            saveInternal(emptyList())
            return emptyList()
        }
        val updated = buildList(limit) {
            add(newEntry)
            for (existing in loadInternal()) {
                if (size >= limit) break
                if (normalizeEntryMac(existing.mac) != normalizedMac) {
                    add(existing)
                }
            }
        }
        saveInternal(updated)
        return updated
    }

    fun clear() = synchronized(lock) {
        deleteFileAndTemp(file)
    }

    private fun loadInternal(): List<RecentScanEntry> {
        if (!file.exists() || !file.isFile) return emptyList()
        return try {
            val raw = file.readText(Charsets.UTF_8)
            if (raw.isBlank()) return emptyList()
            val array = JSONArray(raw)
            val limit = maxEntries.coerceAtLeast(0)
            buildList(minOf(array.length(), limit)) {
                for (i in 0 until array.length()) {
                    if (size >= limit) break
                    val obj = array.optJSONObject(i) ?: continue
                    val mac = normalizeEntryMac(obj.optCleanString("mac"))
                    if (mac.isEmpty()) continue
                    val label = obj.optCleanString("display_label").ifBlank { mac }
                    val digits = obj.optCleanString("anydesk_digits")
                    add(RecentScanEntry(mac = mac, displayLabel = label, anydeskDigits = digits))
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun saveInternal(entries: List<RecentScanEntry>) {
        val array = JSONArray()
        for (entry in entries) {
            array.put(
                JSONObject()
                    .put("mac", entry.mac)
                    .put("display_label", entry.displayLabel)
                    .put("anydesk_digits", entry.anydeskDigits)
            )
        }
        writeUtf8Atomically(file, array.toString())
    }

    private fun normalizeEntryMac(rawMac: String): String =
        SglNormalizer.normalizeMac(rawMac).ifBlank { rawMac.trim() }
}
