package com.sgl.mobile.domain

object ProjectHealthAggregator {

    private const val ALL_PROJECTS_LABEL = "Tất cả"
    private const val DEFAULT_WAREHOUSE_PROJECT = "Kho thiết bị"

    /**
     * Computes overall device health counts across all [devices] at [nowEpochMs].
     */
    fun summarizeOverall(devices: List<Device>, nowEpochMs: Long): ProjectHealthSummary =
        summarizeGroup(ALL_PROJECTS_LABEL, devices, nowEpochMs)

    /**
     * Groups [devices] by project (blank projects map to `"Kho thiết bị"`), computes health
     * summaries, and sorts by `offline` desc, then `total` desc, then project name asc (case-insensitive).
     */
    fun summarizeByProject(devices: List<Device>, nowEpochMs: Long): List<ProjectHealthSummary> {
        if (devices.isEmpty()) return emptyList()
        return devices
            .groupBy { it.project.ifBlank { DEFAULT_WAREHOUSE_PROJECT } }
            .map { (project, groupDevices) -> summarizeGroup(project, groupDevices, nowEpochMs) }
            .sortedWith(
                compareByDescending<ProjectHealthSummary> { it.offline }
                    .thenByDescending { it.total }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it.project }
            )
    }

    private fun summarizeGroup(
        projectName: String,
        devices: List<Device>,
        nowEpochMs: Long
    ): ProjectHealthSummary {
        var online = 0
        var busy = 0
        var offline = 0
        for (device in devices) {
            when (HeartbeatEvaluator.evaluateStatus(device, nowEpochMs)) {
                DeviceStatus.ONLINE -> online++
                DeviceStatus.BUSY -> busy++
                DeviceStatus.OFFLINE -> offline++
            }
        }
        return ProjectHealthSummary(
            project = projectName,
            total = devices.size,
            online = online,
            busy = busy,
            offline = offline
        )
    }
}
