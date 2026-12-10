package com.sgl.mobile.domain

enum class DeviceStatus {
    ONLINE,
    BUSY,
    OFFLINE
}

data class Device(
    val mac: String,
    val anydeskId: String,
    val project: String,
    val software: String,
    val macIcs: String,
    val iotId: String,
    val imeiSim: String,
    val rawStatus: String,
    val lastSeen: String,
    val appVersion: String,
    val storageMb: String,
    val taskId: String,
    val notes: String,
    val qaDate: String,
    val updatedAt: String = ""
)

data class SglUser(
    val id: Long,
    val username: String,
    val fullName: String,
    val role: String,
    val permissions: Set<String>,
    val allowedProjects: List<String>
)

data class AuthSession(
    val token: String,
    val expiresAt: String,
    val user: SglUser
)

data class ProjectHealthSummary(
    val project: String,
    val total: Int,
    val online: Int,
    val busy: Int,
    val offline: Int
)

enum class CmsIotTone {
    ONLINE,
    WARNING,
    ERROR,
    NEUTRAL
}

data class CmsIotStatus(
    val tone: CmsIotTone,
    val shortLabel: String,
    val detail: String,
    val isLoading: Boolean = false
)

data class RecentScanEntry(
    val mac: String,
    val displayLabel: String,
    val anydeskDigits: String
)
