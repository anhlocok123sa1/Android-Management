package com.sgl.mobile.data

import com.sgl.mobile.domain.Device
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

data class CachedDeviceSnapshot(
    val devices: List<Device>,
    val serverTime: String,
    val deltaCursor: String,
    val syncedAtLocalMs: Long
)

/**
 * Persists [CachedDeviceSnapshot] to JSON using atomic write-and-replace so abrupt app termination
 * cannot corrupt offline device inventory.
 */
class DeviceCacheStore(private val cacheFile: File) {

    private val lock = Any()

    fun load(): CachedDeviceSnapshot? = synchronized(lock) {
        if (!cacheFile.exists() || !cacheFile.isFile) return null
        return try {
            val content = cacheFile.readText(Charsets.UTF_8)
            if (content.isBlank()) return null
            val root = JSONObject(content)
            val devicesArray = root.optJSONArray(KEY_DEVICES) ?: return null
            if (!root.has(KEY_SYNCED_AT_LOCAL_MS) || root.isNull(KEY_SYNCED_AT_LOCAL_MS)) {
                return null
            }
            val devices = buildList(devicesArray.length()) {
                for (i in 0 until devicesArray.length()) {
                    val obj = devicesArray.optJSONObject(i) ?: return null
                    add(obj.toDevice())
                }
            }
            CachedDeviceSnapshot(
                devices = devices,
                serverTime = root.optCleanString(KEY_SERVER_TIME),
                deltaCursor = root.optCleanString(KEY_DELTA_CURSOR),
                syncedAtLocalMs = root.getLong(KEY_SYNCED_AT_LOCAL_MS)
            )
        } catch (_: Exception) {
            null
        }
    }

    fun save(snapshot: CachedDeviceSnapshot) = synchronized(lock) {
        val devicesArray = JSONArray()
        for (device in snapshot.devices) {
            devicesArray.put(device.toJson())
        }
        val root = JSONObject()
            .put(KEY_SERVER_TIME, snapshot.serverTime)
            .put(KEY_DELTA_CURSOR, snapshot.deltaCursor)
            .put(KEY_SYNCED_AT_LOCAL_MS, snapshot.syncedAtLocalMs)
            .put(KEY_DEVICES, devicesArray)
        writeUtf8Atomically(cacheFile, root.toString())
    }

    fun clear() = synchronized(lock) {
        deleteFileAndTemp(cacheFile)
    }

    private fun Device.toJson(): JSONObject = JSONObject()
        .put("mac", mac)
        .put("anydesk_id", anydeskId)
        .put("project", project)
        .put("software", software)
        .put("mac_ics", macIcs)
        .put("iot_id", iotId)
        .put("imei_sim", imeiSim)
        .put("status", rawStatus)
        .put("last_seen", lastSeen)
        .put("app_version", appVersion)
        .put("storage_mb", storageMb)
        .put("task_id", taskId)
        .put("notes", notes)
        .put("qa_date", qaDate)
        .put("updated_at", updatedAt)

    private fun JSONObject.toDevice(): Device = Device(
        mac = optCleanString("mac"),
        anydeskId = optCleanString("anydesk_id"),
        project = optCleanString("project"),
        software = optCleanString("software"),
        macIcs = optCleanString("mac_ics"),
        iotId = optCleanString("iot_id"),
        imeiSim = optCleanString("imei_sim"),
        rawStatus = optCleanString("status"),
        lastSeen = optCleanString("last_seen"),
        appVersion = optCleanString("app_version"),
        storageMb = optCleanString("storage_mb"),
        taskId = optCleanString("task_id"),
        notes = optCleanString("notes"),
        qaDate = optCleanString("qa_date"),
        updatedAt = optCleanString("updated_at")
    )

    private companion object {
        const val KEY_SERVER_TIME = "server_time"
        const val KEY_DELTA_CURSOR = "delta_cursor"
        const val KEY_SYNCED_AT_LOCAL_MS = "synced_at_local_ms"
        const val KEY_DEVICES = "devices"
    }
}

internal fun writeUtf8Atomically(target: File, content: String) {
    target.parentFile?.mkdirs()
    val tempFile = tempFileFor(target)
    tempFile.writeText(content, Charsets.UTF_8)
    try {
        Files.move(
            tempFile.toPath(),
            target.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE
        )
    } catch (_: AtomicMoveNotSupportedException) {
        Files.move(
            tempFile.toPath(),
            target.toPath(),
            StandardCopyOption.REPLACE_EXISTING
        )
    }
}

internal fun deleteFileAndTemp(target: File) {
    if (target.exists()) {
        target.delete()
    }
    val tempFile = tempFileFor(target)
    if (tempFile.exists()) {
        tempFile.delete()
    }
}

private fun tempFileFor(target: File): File =
    File(target.parentFile, "${target.name}.tmp")

internal fun JSONObject.optCleanString(key: String): String {
    if (!has(key) || isNull(key)) return ""
    val value = opt(key)
    if (value == null || value == JSONObject.NULL) return ""
    return value.toString()
}

internal fun JSONArray?.toCleanStringList(): List<String> {
    if (this == null) return emptyList()
    return buildList(length()) {
        for (i in 0 until length()) {
            if (!isNull(i)) {
                val value = opt(i)?.toString()?.trim().orEmpty()
                if (value.isNotEmpty()) add(value)
            }
        }
    }
}
