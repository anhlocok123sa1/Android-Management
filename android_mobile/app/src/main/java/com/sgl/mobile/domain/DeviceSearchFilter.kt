package com.sgl.mobile.domain

import java.util.Locale

object DeviceSearchFilter {

    private const val DEFAULT_WAREHOUSE_PROJECT = "Kho thiết bị"

    /**
     * Filters [devices] by optional [statusFilter], optional [projectFilter], and
     * accent-insensitive substring [query] across identifier, project, and note fields.
     */
    fun filter(
        devices: List<Device>,
        query: String,
        statusFilter: DeviceStatus?,
        projectFilter: String?,
        nowEpochMs: Long
    ): List<Device> {
        val normalizedQuery = SglNormalizer.foldVietnameseAccents(query)
        val hasProjectFilter = !projectFilter.isNullOrBlank()

        return devices.filter { device ->
            if (statusFilter != null &&
                HeartbeatEvaluator.evaluateStatus(device, nowEpochMs) != statusFilter
            ) {
                return@filter false
            }

            if (hasProjectFilter &&
                device.project.ifBlank { DEFAULT_WAREHOUSE_PROJECT } != projectFilter
            ) {
                return@filter false
            }

            if (normalizedQuery.isNotEmpty() && !matchesQuery(device, normalizedQuery)) {
                return@filter false
            }

            true
        }
    }

    private fun matchesQuery(device: Device, normalizedQuery: String): Boolean {
        val candidates = listOf(
            SglNormalizer.foldVietnameseAccents(device.anydeskId),
            SglNormalizer.normalizeAnydeskDigits(device.anydeskId),
            SglNormalizer.foldVietnameseAccents(device.iotId),
            SglNormalizer.foldVietnameseAccents(device.mac),
            SglNormalizer.normalizeMac(device.mac).lowercase(Locale.US),
            SglNormalizer.foldVietnameseAccents(device.macIcs),
            SglNormalizer.normalizeMac(device.macIcs).lowercase(Locale.US),
            SglNormalizer.foldVietnameseAccents(device.imeiSim),
            SglNormalizer.foldVietnameseAccents(device.project),
            SglNormalizer.foldVietnameseAccents(device.notes)
        )
        return candidates.any { it.contains(normalizedQuery) }
    }
}
