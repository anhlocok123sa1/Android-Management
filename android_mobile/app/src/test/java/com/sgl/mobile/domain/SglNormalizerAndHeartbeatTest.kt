package com.sgl.mobile.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class SglNormalizerAndHeartbeatTest {

    private fun sampleDevice(
        rawStatus: String = "online",
        lastSeen: String = "2026-12-10T02:00:00Z"
    ) = Device(
        mac = "AABBCCDDEEFF",
        anydeskId = "123456789",
        project = "Kho thiết bị",
        software = "Radio 3.6",
        macIcs = "112233445566",
        iotId = "IOT-01",
        imeiSim = "8984010000001",
        rawStatus = rawStatus,
        lastSeen = lastSeen,
        appVersion = "2.1.0",
        storageMb = "1536",
        taskId = "",
        notes = "",
        qaDate = "2026-12-10"
    )

    @Test
    fun normalizeMac_stripsColonsSpacesAndUppercases() {
        assertEquals("AABBCC112233", SglNormalizer.normalizeMac("aa:bb:cc:11:22:33"))
        assertEquals("AABBCCDDEE01", SglNormalizer.normalizeMac(" aa-bb cc:dd-ee 01 "))
        assertEquals("", SglNormalizer.normalizeMac("   "))
        assertEquals("", SglNormalizer.normalizeMac(null))
    }

    @Test
    fun normalizeAnydesk_keepsDigitsAndFormatsGroupsOfThree() {
        assertEquals("123456789", SglNormalizer.normalizeAnydeskDigits(" 123 456-789 "))
        assertEquals("987654321", SglNormalizer.normalizeAnydeskDigits("ID: 98 765 4321"))
        assertEquals("", SglNormalizer.normalizeAnydeskDigits(null))

        assertEquals("123 456 789", SglNormalizer.formatAnydeskGrouped("123456789"))
        assertEquals("1 482 930 412", SglNormalizer.formatAnydeskGrouped("1482930412"))
        assertEquals("1 234 567 890", SglNormalizer.formatAnydeskGrouped("123-456 7890"))
        assertEquals("", SglNormalizer.formatAnydeskGrouped("  --  "))
    }

    @Test
    fun hasValidValue_rejectsBlankDashNullUndefined() {
        assertFalse(SglNormalizer.hasValidValue(null))
        assertFalse(SglNormalizer.hasValidValue(""))
        assertFalse(SglNormalizer.hasValidValue("   "))
        assertFalse(SglNormalizer.hasValidValue("-"))
        assertFalse(SglNormalizer.hasValidValue("—"))
        assertFalse(SglNormalizer.hasValidValue("null"))
        assertFalse(SglNormalizer.hasValidValue("NULL"))
        assertFalse(SglNormalizer.hasValidValue("undefined"))
        assertFalse(SglNormalizer.hasValidValue("Undefined"))

        assertTrue(SglNormalizer.hasValidValue("IOT-001"))
        assertTrue(SglNormalizer.hasValidValue("0"))
    }

    @Test
    fun foldVietnameseAccents_normalizesDiacriticsAndDStroke() {
        assertEquals(
            "kho thiet bi ha noi - dak lak",
            SglNormalizer.foldVietnameseAccents("Kho Thiết Bị Hà Nội - Đắk Lắk")
        )
        assertEquals(
            "truyen thanh thong minh",
            SglNormalizer.foldVietnameseAccents("  Truyền Thanh Thông Minh ")
        )
        assertEquals("", SglNormalizer.foldVietnameseAccents(null))
    }

    @Test
    fun formatStorage_formatsMbAndGbAndRejectsInvalid() {
        assertEquals("512 MB", SglNormalizer.formatStorage("512"))
        assertEquals("1.5 GB", SglNormalizer.formatStorage("1536"))
        assertEquals("2.0 GB", SglNormalizer.formatStorage("2048"))
        assertEquals("—", SglNormalizer.formatStorage(null))
        assertEquals("—", SglNormalizer.formatStorage(""))
        assertEquals("—", SglNormalizer.formatStorage("-"))
        assertEquals("—", SglNormalizer.formatStorage("null"))
        assertEquals("—", SglNormalizer.formatStorage("NaN"))
        assertEquals("—", SglNormalizer.formatStorage("Infinity"))
        assertEquals("—", SglNormalizer.formatStorage("-Infinity"))
        assertEquals("—", SglNormalizer.formatStorage("-5"))
    }

    @Test
    fun formatVnTimestamp_formatsUtcAndOffsetIsoToVietnamTime() {
        assertEquals(
            "10/12/2026 09:30:45",
            SglNormalizer.formatVnTimestamp("2026-12-10T02:30:45.123456Z")
        )
        assertEquals(
            "10/12/2026 09:30:45",
            SglNormalizer.formatVnTimestamp("2026-12-10T09:30:45+07:00")
        )
        assertEquals(
            "10/12/2026 09:30:45",
            SglNormalizer.formatVnTimestamp("2026-12-10T09:30:45+07")
        )
        assertEquals(
            "10/12/2026 09:30:45",
            SglNormalizer.formatVnTimestamp("2026-12-10 02:30:45+00")
        )
        assertEquals("—", SglNormalizer.formatVnTimestamp(""))
        assertEquals("—", SglNormalizer.formatVnTimestamp("invalid-ts"))
        assertEquals("—", SglNormalizer.formatVnTimestamp(null))
    }

    @Test
    fun formatVnHourMinute_formatsEpochInVietnamTimezone() {
        val epochMs = Instant.parse("2026-12-10T02:45:00Z").toEpochMilli()
        assertEquals("09:45", SglNormalizer.formatVnHourMinute(epochMs))
    }

    @Test
    fun evaluateStatus_turnsOfflineAfter12MinutesWithoutDeltaEvenIfRawStatusWasOnline() {
        val utcMicros = "2026-12-10T02:00:00.123456Z"
        val offsetVn = "2026-12-10T09:00:00+07:00"
        val baseUtcMs = Instant.parse("2026-12-10T02:00:00.123456Z").toEpochMilli()
        val baseVnMs = Instant.parse("2026-12-10T02:00:00Z").toEpochMilli()

        val devUtc = sampleDevice(rawStatus = "online", lastSeen = utcMicros)
        val devVn = sampleDevice(rawStatus = "online", lastSeen = offsetVn)

        assertEquals(
            DeviceStatus.ONLINE,
            HeartbeatEvaluator.evaluateStatus(devUtc, baseUtcMs + HeartbeatEvaluator.OFFLINE_THRESHOLD_MS)
        )
        assertEquals(
            DeviceStatus.OFFLINE,
            HeartbeatEvaluator.evaluateStatus(devUtc, baseUtcMs + HeartbeatEvaluator.OFFLINE_THRESHOLD_MS + 1L)
        )

        assertEquals(
            DeviceStatus.ONLINE,
            HeartbeatEvaluator.evaluateStatus(devVn, baseVnMs + HeartbeatEvaluator.OFFLINE_THRESHOLD_MS)
        )
        assertEquals(
            DeviceStatus.OFFLINE,
            HeartbeatEvaluator.evaluateStatus(devVn, baseVnMs + HeartbeatEvaluator.OFFLINE_THRESHOLD_MS + 1L)
        )
    }

    @Test
    fun evaluateStatus_preservesBusyAndHandlesMalformedOrBlankLastSeen() {
        val nowMs = Instant.parse("2026-12-10T05:00:00Z").toEpochMilli()

        assertEquals(
            DeviceStatus.BUSY,
            HeartbeatEvaluator.evaluateStatus(
                sampleDevice(rawStatus = "busy", lastSeen = "2026-12-10T01:00:00Z"),
                nowMs
            )
        )
        assertEquals(
            DeviceStatus.BUSY,
            HeartbeatEvaluator.evaluateStatus(
                sampleDevice(rawStatus = " BUSY ", lastSeen = ""),
                nowMs
            )
        )
        assertEquals(
            DeviceStatus.BUSY,
            HeartbeatEvaluator.evaluateStatus(
                sampleDevice(rawStatus = "Busy", lastSeen = "not-a-timestamp"),
                nowMs
            )
        )

        assertEquals(
            DeviceStatus.OFFLINE,
            HeartbeatEvaluator.evaluateStatus(sampleDevice(rawStatus = "online", lastSeen = ""), nowMs)
        )
        assertEquals(
            DeviceStatus.OFFLINE,
            HeartbeatEvaluator.evaluateStatus(sampleDevice(rawStatus = "online", lastSeen = "Chưa có"), nowMs)
        )
        assertEquals(
            DeviceStatus.OFFLINE,
            HeartbeatEvaluator.evaluateStatus(sampleDevice(rawStatus = "online", lastSeen = "not-a-timestamp"), nowMs)
        )
        assertNull(HeartbeatEvaluator.parseIsoEpochMs("bad-date"))
    }

    @Test
    fun formatRelativeTime_formatsVietnameseIntervalsAndFallback() {
        val nowMs = Instant.parse("2026-12-10T10:00:00Z").toEpochMilli()

        assertEquals(
            "Vừa xong",
            HeartbeatEvaluator.formatRelativeTime("2026-12-10T09:59:30Z", nowMs)
        )
        assertEquals(
            "5 phút trước",
            HeartbeatEvaluator.formatRelativeTime("2026-12-10T09:55:00Z", nowMs)
        )
        assertEquals(
            "2 giờ trước",
            HeartbeatEvaluator.formatRelativeTime("2026-12-10T08:00:00Z", nowMs)
        )
        assertEquals(
            "3 ngày trước",
            HeartbeatEvaluator.formatRelativeTime("2026-12-07T10:00:00Z", nowMs)
        )
        assertEquals("Chưa kết nối", HeartbeatEvaluator.formatRelativeTime("", nowMs))
        assertEquals("Chưa kết nối", HeartbeatEvaluator.formatRelativeTime("malformed", nowMs))
    }
}
