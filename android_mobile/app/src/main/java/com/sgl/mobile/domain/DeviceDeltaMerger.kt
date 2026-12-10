package com.sgl.mobile.domain

object DeviceDeltaMerger {

    /**
     * Upserts [updates] into [current] keyed by normalized MAC address while preserving
     * the original insertion order of existing devices and appending new ones.
     */
    fun merge(current: List<Device>, updates: List<Device>): List<Device> {
        val merged = LinkedHashMap<String, Device>(current.size + updates.size)
        for (device in current) {
            merged[mergeKey(device)] = device
        }
        for (device in updates) {
            merged[mergeKey(device)] = device
        }
        return merged.values.toList()
    }

    private fun mergeKey(device: Device): String =
        SglNormalizer.normalizeMac(device.mac).ifBlank { device.mac }
}
