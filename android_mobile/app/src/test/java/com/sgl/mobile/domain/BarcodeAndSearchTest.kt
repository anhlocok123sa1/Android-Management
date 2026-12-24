package com.sgl.mobile.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class BarcodeAndSearchTest {

    private val nowMs: Long = Instant.parse("2026-12-10T10:00:00Z").toEpochMilli()
    private val onlineTs: String = "2026-12-10T09:58:00Z"
    private val offlineTs: String = "2026-12-10T09:00:00Z"

    private fun device(
        mac: String = "AABBCCDDEEFF",
        anydeskId: String = "",
        project: String = "Kho thiết bị",
        software: String = "Radio 3.6",
        macIcs: String = "",
        iotId: String = "",
        imeiSim: String = "",
        rawStatus: String = "online",
        lastSeen: String = onlineTs,
        notes: String = "",
        updatedAt: String = ""
    ) = Device(
        mac = mac,
        anydeskId = anydeskId,
        project = project,
        software = software,
        macIcs = macIcs,
        iotId = iotId,
        imeiSim = imeiSim,
        rawStatus = rawStatus,
        lastSeen = lastSeen,
        appVersion = "2.1.0",
        storageMb = "1024",
        taskId = "",
        notes = notes,
        qaDate = "2026-12-10",
        updatedAt = updatedAt
    )

    @Test
    fun findMatch_followsPriorityAnydeskThenIotThenMacThenImei() {
        val scanToken = "123456789"
        val imeiDevice = device(mac = "000000000004", imeiSim = scanToken)
        val macDevice = device(mac = "000000000003", macIcs = scanToken)
        val iotDevice = device(mac = "000000000002", iotId = scanToken)
        val anydeskDevice = device(mac = "000000000001", anydeskId = "123 456 789")

        // 1. AnyDesk wins over IoT, MAC/MAC_ICS, and IMEI
        assertEquals(
            anydeskDevice,
            BarcodeMatcher.findMatch(scanToken, listOf(imeiDevice, macDevice, iotDevice, anydeskDevice))
        )

        // 2. IoT ID wins over MAC/MAC_ICS and IMEI (case-insensitive + trimmed)
        val iotMixedCase = device(mac = "000000000012", iotId = "  iot-box-01 ")
        val macMatch = device(mac = "IOT-BOX-01")
        val imeiMatch = device(mac = "000000000014", imeiSim = "iot-box-01")
        assertEquals(
            iotMixedCase,
            BarcodeMatcher.findMatch("IOT-BOX-01", listOf(imeiMatch, macMatch, iotMixedCase))
        )

        // 3. MAC / MAC_ICS wins over IMEI (normalizes colons, hyphens, spaces, case)
        val macTarget = device(mac = "aa:bb:cc:11:22:33")
        val imeiConflict = device(mac = "000000000024", imeiSim = "AABBCC112233")
        assertEquals(
            macTarget,
            BarcodeMatcher.findMatch("aabb-cc11 2233", listOf(imeiConflict, macTarget))
        )

        val macIcsTarget = device(mac = "111111111111", macIcs = "DD:EE:FF:44:55:66")
        assertEquals(
            macIcsTarget,
            BarcodeMatcher.findMatch("dd:ee:ff:44:55:66", listOf(macIcsTarget))
        )

        // 4. IMEI falls back when AnyDesk, IoT, MAC do not match
        val imeiTarget = device(mac = "222222222222", imeiSim = " 8984 0100 00999 ")
        assertEquals(
            imeiTarget,
            BarcodeMatcher.findMatch("8984010000999", listOf(anydeskDevice, iotDevice, imeiTarget))
        )
    }

    @Test
    fun findMatch_neverMatchesBlankDashOrPlaceholderFields() {
        val incompleteDevices = listOf(
            device(
                mac = "",
                anydeskId = "",
                macIcs = "",
                iotId = "",
                imeiSim = ""
            ),
            device(
                mac = "-",
                anydeskId = "000 000 000",
                macIcs = "-",
                iotId = "-",
                imeiSim = "-"
            ),
            device(
                mac = "null",
                anydeskId = "000000000",
                macIcs = "undefined",
                iotId = "NULL",
                imeiSim = "Undefined"
            ),
            device(
                mac = "AABBCCDDEEFF",
                anydeskId = "—",
                macIcs = "—",
                iotId = "—",
                imeiSim = "—"
            )
        )

        val dangerousInputs = listOf(
            null,
            "",
            "   ",
            "-",
            "—",
            "null",
            "NULL",
            "undefined",
            "Undefined",
            "000000000",
            "000 000 000",
            ":--:",
            "UNKNOWN-BARCODE-XYZ"
        )

        for (scan in dangerousInputs) {
            assertNull(
                "Expected null for dangerous scan '$scan'",
                BarcodeMatcher.findMatch(scan, incompleteDevices)
            )
        }
    }

    @Test
    fun filter_matchesVietnameseWithoutAccentsStatusAndProject() {
        val d1 = device(
            mac = "AA:BB:CC:00:00:01",
            anydeskId = "111 222 333",
            project = "Dự án Đắk Lắk",
            iotId = "DL-01",
            imeiSim = "8984001",
            rawStatus = "online",
            lastSeen = onlineTs,
            notes = "Trạm truyền thanh xã Ea Kar"
        )
        val d2 = device(
            mac = "AABBCC000002",
            anydeskId = "444 555 666",
            project = "Hà Nội",
            macIcs = "77:88:99:00:11:22",
            iotId = "HN-02",
            rawStatus = "busy",
            lastSeen = offlineTs,
            notes = "Đang đồng bộ âm thanh"
        )
        val d3 = device(
            mac = "AABBCC000003",
            anydeskId = "777888999",
            project = "",
            rawStatus = "online",
            lastSeen = offlineTs,
            notes = "Box dự phòng"
        )
        val all = listOf(d1, d2, d3)

        // Accent-insensitive query on project & notes
        assertEquals(listOf(d1), DeviceSearchFilter.filter(all, "dak lak", null, null, nowMs))
        assertEquals(listOf(d1), DeviceSearchFilter.filter(all, "truyen thanh", null, null, nowMs))

        // Digit-stripped AnyDesk match & normalized MAC match
        assertEquals(listOf(d1), DeviceSearchFilter.filter(all, "111222", null, null, nowMs))
        assertEquals(listOf(d1), DeviceSearchFilter.filter(all, "aabbcc000001", null, null, nowMs))
        assertEquals(listOf(d2), DeviceSearchFilter.filter(all, "778899", null, null, nowMs))

        // Status filter (BUSY even with old lastSeen; online past 12m -> OFFLINE)
        assertEquals(listOf(d1), DeviceSearchFilter.filter(all, "", DeviceStatus.ONLINE, null, nowMs))
        assertEquals(listOf(d2), DeviceSearchFilter.filter(all, "", DeviceStatus.BUSY, null, nowMs))
        assertEquals(listOf(d3), DeviceSearchFilter.filter(all, "", DeviceStatus.OFFLINE, null, nowMs))

        // Blank project maps to "Kho thiết bị"
        assertEquals(listOf(d3), DeviceSearchFilter.filter(all, "", null, "Kho thiết bị", nowMs))

        // Combined filter
        assertEquals(
            listOf(d2),
            DeviceSearchFilter.filter(all, "am thanh", DeviceStatus.BUSY, "Hà Nội", nowMs)
        )
    }

    @Test
    fun summarizeByProject_sortsMostOfflineFirstAndComputesTotals() {
        val devices = listOf(
            // Project Alpha: 1 offline, 2 total
            device(mac = "000000000001", project = "Alpha", rawStatus = "online", lastSeen = offlineTs),
            device(mac = "000000000002", project = "Alpha", rawStatus = "online", lastSeen = onlineTs),
            // Project Beta: 1 offline, 3 total (ties offline=1 with Alpha, higher total=3 -> before Alpha)
            device(mac = "000000000003", project = "Beta", rawStatus = "online", lastSeen = offlineTs),
            device(mac = "000000000004", project = "Beta", rawStatus = "busy", lastSeen = offlineTs),
            device(mac = "000000000005", project = "Beta", rawStatus = "online", lastSeen = onlineTs),
            // Project Gamma: 2 offline, 2 total (highest offline -> first)
            device(mac = "000000000006", project = "Gamma", rawStatus = "online", lastSeen = offlineTs),
            device(mac = "000000000007", project = "Gamma", rawStatus = "online", lastSeen = offlineTs),
            // Blank project -> "Kho thiết bị": 0 offline, 1 total (ties offline=0; test name tiebreak with "aardvark")
            device(mac = "000000000008", project = "", rawStatus = "online", lastSeen = onlineTs),
            device(mac = "000000000009", project = "aardvark", rawStatus = "busy", lastSeen = onlineTs)
        )

        val overall = ProjectHealthAggregator.summarizeOverall(devices, nowMs)
        assertEquals(
            ProjectHealthSummary(
                project = "Tất cả",
                total = 9,
                online = 3,
                busy = 2,
                offline = 4
            ),
            overall
        )

        val byProject = ProjectHealthAggregator.summarizeByProject(devices, nowMs)
        assertEquals(
            listOf(
                ProjectHealthSummary(project = "Gamma", total = 2, online = 0, busy = 0, offline = 2),
                ProjectHealthSummary(project = "Beta", total = 3, online = 1, busy = 1, offline = 1),
                ProjectHealthSummary(project = "Alpha", total = 2, online = 1, busy = 0, offline = 1),
                ProjectHealthSummary(project = "aardvark", total = 1, online = 0, busy = 1, offline = 0),
                ProjectHealthSummary(project = "Kho thiết bị", total = 1, online = 1, busy = 0, offline = 0)
            ),
            byProject
        )
    }

    @Test
    fun merge_upsertsByNormalizedMacWithoutDuplicates() {
        val d1 = device(mac = "AABBCCDDEEFF", project = "Cũ", notes = "v1")
        val d2 = device(mac = "112233445566", project = "Giữ nguyên", notes = "v1")

        val u1 = device(mac = "aa:bb:cc:dd:ee:ff", project = "Mới", notes = "v2")
        val u3 = device(mac = "77:88:99:AA:BB:CC", project = "Thêm mới", notes = "v1")

        val merged = DeviceDeltaMerger.merge(listOf(d1, d2), listOf(u1, u3))

        assertEquals(3, merged.size)
        assertEquals(u1, merged[0])
        assertEquals(d2, merged[1])
        assertEquals(u3, merged[2])
    }

    @Test
    fun isErrorProject_andUrlBarcodeExtractionWork() {
        assertEquals(true, SglNormalizer.isErrorProject("Box lỗi"))
        assertEquals(true, SglNormalizer.isErrorProject("TRẢ SỬA"))
        assertEquals(true, SglNormalizer.isErrorProject("Hardware Error"))
        assertEquals(false, SglNormalizer.isErrorProject("Kho thiết bị"))
        assertEquals(false, SglNormalizer.isErrorProject(""))

        val target = device(mac = "AABBCC112233", anydeskId = "1482930412", iotId = "IOT-URL-1")
        assertEquals(
            "1482930412",
            BarcodeMatcher.extractScannedCode("https://anhlocok123sa1.github.io/sgl/?scan=1482930412")
        )
        assertEquals(
            target,
            BarcodeMatcher.findMatch(
                "https://anhlocok123sa1.github.io/sgl/?q=1482930412",
                listOf(target)
            )
        )
        assertEquals(
            target,
            BarcodeMatcher.findMatch(
                "https://example.com/box?code=IOT-URL-1",
                listOf(target)
            )
        )
    }
}
