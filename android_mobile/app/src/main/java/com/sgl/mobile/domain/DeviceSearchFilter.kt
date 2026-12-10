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

    private fun matchesQuery(device: Device, normalizedQuery: String): Boolean =
        SglNormalizer.foldVietnameseAccents(device.anydeskId).contains(normalizedQuery) ||
            SglNormalizer.normalizeAnydeskDigits(device.anydeskId).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.iotId).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.mac).contains(normalizedQuery) ||
            SglNormalizer.normalizeMac(device.mac).lowercase(Locale.US).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.macIcs).contains(normalizedQuery) ||
            SglNormalizer.normalizeMac(device.macIcs).lowercase(Locale.US).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.imeiSim).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.project).contains(normalizedQuery) ||
            SglNormalizer.foldVietnameseAccents(device.notes).contains(normalizedQuery)
}
