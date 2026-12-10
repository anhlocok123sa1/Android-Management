package com.sgl.mobile.ui.detail

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sensors
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.CmsIotTone
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.ui.theme.LocalSglPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import com.sgl.mobile.ui.theme.toStyle
import kotlinx.coroutines.delay

@Composable
fun BoxDetailScreen(
    mac: String,
    uiState: BoxDetailUiState,
    onNavigateBack: () -> Unit,
    onRefreshDevice: () -> Unit,
    onCheckCmsIotForce: () -> Unit,
    onTickHeartbeatEvaluation: () -> Unit,
    onShowMessage: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current

    LaunchedEffect(lifecycleOwner) {
        lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            onTickHeartbeatEvaluation()
            while (true) {
                delay(DETAIL_HEARTBEAT_TICK_MS)
                onTickHeartbeatEvaluation()
            }
        }
    }

    fun copyIdentifier(label: String, copyValue: String) {
        if (copyValue.isBlank()) return
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        clipboard?.setPrimaryClip(ClipData.newPlainText(label, copyValue))
        onShowMessage("Đã sao chép $label")
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(palette.base)
            .windowInsetsPadding(WindowInsets.safeDrawing)
    ) {
        BoxDetailHeader(
            isRefreshing = uiState.isRefreshing,
            onNavigateBack = onNavigateBack,
            onRefreshDevice = onRefreshDevice
        )

        val device = uiState.device
        if (device == null) {
            BoxDetailMissingDeviceState(
                mac = mac,
                isRefreshing = uiState.isRefreshing,
                errorMessage = uiState.errorMessage,
                onRefreshDevice = onRefreshDevice
            )
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                val activeError = uiState.errorMessage?.takeIf { it.isNotBlank() }
                if (activeError != null || uiState.isOfflineStale) {
                    item(key = "offline_error_banner") {
                        OfflineErrorBannerCard(
                            isOfflineStale = uiState.isOfflineStale,
                            syncedAtLocalMs = uiState.syncedAtLocalMs,
                            errorMessage = activeError
                        )
                    }
                }

                item(key = "status_banner") {
                    StatusBannerCard(
                        device = device,
                        evaluatedStatus = uiState.evaluatedStatus,
                        relativeLastSeen = uiState.relativeLastSeen,
                        vnLastSeen = uiState.vnLastSeen,
                        cmsIotStatus = uiState.cmsIotStatus,
                        canCheckIot = uiState.canCheckIot,
                        onCheckCmsIotForce = onCheckCmsIotForce
                    )
                }

                item(key = "identifiers") {
                    IdentifiersSectionCard(
                        device = device,
                        anydeskDisplay = uiState.anydeskDisplay,
                        anydeskCopyValue = uiState.anydeskCopyValue,
                        onCopy = ::copyIdentifier
                    )
                }

                item(key = "operations_grid") {
                    OperationalMetricsCard(
                        device = device,
                        formattedStorage = uiState.formattedStorage
                    )
                }

                item(key = "notes") {
                    TechnicalNotesCard(notes = device.notes)
                }
            }
        }
    }
}

@Composable
private fun BoxDetailHeader(
    isRefreshing: Boolean,
    onNavigateBack: () -> Unit,
    onRefreshDevice: () -> Unit
) {
    val palette = LocalSglPalette.current
    Surface(
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onNavigateBack,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Quay lại",
                    tint = palette.textPrimary
                )
            }

            Text(
                text = "Hồ sơ thiết bị",
                style = MaterialTheme.typography.titleMedium,
                color = palette.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )

            Surface(
                shape = RoundedCornerShape(8.dp),
                color = palette.elevated,
                border = BorderStroke(1.dp, palette.controlBorder)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Visibility,
                        contentDescription = null,
                        tint = palette.emeraldText,
                        modifier = Modifier.size(14.dp)
                    )
                    Text(
                        text = "CHỈ XEM",
                        style = SglMonoTextStyle.copy(
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        ),
                        color = palette.emeraldText
                    )
                }
            }

            IconButton(
                onClick = onRefreshDevice,
                enabled = !isRefreshing,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                if (isRefreshing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = palette.emerald
                    )
                } else {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "Làm mới hồ sơ thiết bị",
                        tint = palette.textPrimary
                    )
                }
            }
        }
    }
}

@Composable
private fun OfflineErrorBannerCard(
    isOfflineStale: Boolean,
    syncedAtLocalMs: Long?,
    errorMessage: String?
) {
    val palette = LocalSglPalette.current
    val bannerText = when {
        isOfflineStale && syncedAtLocalMs != null ->
            "Dữ liệu lưu lúc ${SglNormalizer.formatVnHourMinute(syncedAtLocalMs)} (Ngoại tuyến)"
        isOfflineStale && errorMessage != null -> "Ngoại tuyến · $errorMessage"
        isOfflineStale -> "Đang hiển thị dữ liệu ngoại tuyến"
        errorMessage != null -> errorMessage
        else -> return
    }

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.amber.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, palette.amber.copy(alpha = 0.40f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = Icons.Rounded.CloudOff,
                contentDescription = null,
                tint = palette.amberText,
                modifier = Modifier.size(16.dp)
            )
            Text(
                text = bannerText,
                style = SglMonoTextStyle.copy(fontSize = 11.sp),
                color = palette.amberText,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun StatusBannerCard(
    device: Device,
    evaluatedStatus: DeviceStatus,
    relativeLastSeen: String,
    vnLastSeen: String,
    cmsIotStatus: CmsIotStatus?,
    canCheckIot: Boolean,
    onCheckCmsIotForce: () -> Unit
) {
    val palette = LocalSglPalette.current
    val statusStyle = evaluatedStatus.toStyle(palette)

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, statusStyle.accentColor.copy(alpha = 0.45f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = statusStyle.accentColor.copy(alpha = 0.16f),
                    border = BorderStroke(1.dp, statusStyle.accentColor.copy(alpha = 0.40f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Box(
                            modifier = Modifier
                                .size(9.dp)
                                .clip(CircleShape)
                                .background(statusStyle.accentColor)
                        )
                        Text(
                            text = statusStyle.label,
                            style = SglMonoTextStyle.copy(
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Bold
                            ),
                            color = statusStyle.textColor
                        )
                    }
                }

                Text(
                    text = relativeLastSeen,
                    style = SglMonoTextStyle.copy(
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold
                    ),
                    color = palette.textPrimary
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Lần báo cuối (VN)",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary
                )
                Text(
                    text = vnLastSeen,
                    style = SglMonoTextStyle.copy(fontSize = 12.sp),
                    color = palette.textPrimary
                )
            }

            CmsIotStatusPill(
                hasValidIotId = SglNormalizer.hasValidValue(device.iotId),
                canCheckIot = canCheckIot,
                cmsIotStatus = cmsIotStatus,
                onClickForceRefresh = onCheckCmsIotForce
            )
        }
    }
}

@Composable
private fun CmsIotStatusPill(
    hasValidIotId: Boolean,
    canCheckIot: Boolean,
    cmsIotStatus: CmsIotStatus?,
    onClickForceRefresh: () -> Unit
) {
    val palette = LocalSglPalette.current
    val isInteractive = canCheckIot && hasValidIotId && cmsIotStatus?.isLoading != true

    val (bgColor, borderColor, textColor) = when {
        !hasValidIotId -> Triple(palette.elevated, palette.border, palette.textMuted)
        cmsIotStatus == null -> Triple(palette.elevated, palette.border, palette.textSecondary)
        cmsIotStatus.tone == CmsIotTone.ONLINE -> Triple(
            palette.emerald.copy(alpha = 0.14f),
            palette.emerald.copy(alpha = 0.40f),
            palette.emeraldText
        )
        cmsIotStatus.tone == CmsIotTone.WARNING -> Triple(
            palette.amber.copy(alpha = 0.14f),
            palette.amber.copy(alpha = 0.40f),
            palette.amberText
        )
        cmsIotStatus.tone == CmsIotTone.ERROR -> Triple(
            palette.red.copy(alpha = 0.14f),
            palette.red.copy(alpha = 0.40f),
            palette.redText
        )
        else -> Triple(palette.elevated, palette.controlBorder, palette.textSecondary)
    }

    val titleText = when {
        !canCheckIot -> cmsIotStatus?.shortLabel ?: "Không có quyền CMS IoT"
        !hasValidIotId -> "CMS IoT: Chưa gán Mã IoT"
        cmsIotStatus != null -> cmsIotStatus.shortLabel
        else -> "CMS IoT: Chạm để kiểm tra"
    }

    val detailText = when {
        !canCheckIot -> cmsIotStatus?.detail ?: "Tài khoản không có quyền devices.check_iot"
        !hasValidIotId -> "Thiết bị chưa có Mã IoT hợp lệ để truy vấn cmsiot.saigoniot.vn"
        cmsIotStatus != null -> cmsIotStatus.detail
        else -> "Nhấn để truy vấn trạng thái từ GAS Bridge"
    }

    Surface(
        shape = RoundedCornerShape(12.dp),
        color = bgColor,
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(12.dp))
            .then(
                if (isInteractive) {
                    Modifier.clickable(onClick = onClickForceRefresh)
                } else {
                    Modifier
                }
            )
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            if (cmsIotStatus?.isLoading == true) {
                CircularProgressIndicator(
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = palette.cyan
                )
            } else {
                Icon(
                    imageVector = Icons.Rounded.Sensors,
                    contentDescription = null,
                    tint = textColor,
                    modifier = Modifier.size(18.dp)
                )
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                Text(
                    text = titleText,
                    style = MaterialTheme.typography.labelLarge,
                    color = textColor,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (detailText.isNotBlank()) {
                    Text(
                        text = detailText,
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textSecondary
                    )
                }
            }

            if (canCheckIot && hasValidIotId && cmsIotStatus?.isLoading != true) {
                Icon(
                    imageVector = Icons.Rounded.Sync,
                    contentDescription = "Kiểm tra lại CMS IoT",
                    tint = textColor,
                    modifier = Modifier.size(18.dp)
                )
            }
        }
    }
}

@Composable
private fun IdentifiersSectionCard(
    device: Device,
    anydeskDisplay: String,
    anydeskCopyValue: String,
    onCopy: (label: String, value: String) -> Unit
) {
    val palette = LocalSglPalette.current
    val hasIot = SglNormalizer.hasValidValue(device.iotId)
    val iotDisplay = if (hasIot) device.iotId.trim() else "—"
    val iotCopy = if (hasIot) device.iotId.trim() else ""
    val normalizedMac = SglNormalizer.normalizeMac(device.mac).ifEmpty { device.mac.trim() }
    val hasMacIcs = SglNormalizer.hasValidValue(device.macIcs)
    val normalizedMacIcs = if (hasMacIcs) {
        SglNormalizer.normalizeMac(device.macIcs).ifEmpty { device.macIcs.trim() }
    } else {
        ""
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Text(
                text = "Định danh thiết bị",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textPrimary,
                modifier = Modifier.padding(bottom = 4.dp)
            )

            IdentifierCopyRow(
                label = "AnyDesk ID",
                displayValue = anydeskDisplay,
                copyValue = anydeskCopyValue,
                highlightValue = anydeskCopyValue.isNotEmpty(),
                onCopy = onCopy
            )
            HorizontalDivider(color = palette.border)

            IdentifierCopyRow(
                label = "Mã IoT ID",
                displayValue = iotDisplay,
                copyValue = iotCopy,
                highlightValue = false,
                onCopy = onCopy
            )
            HorizontalDivider(color = palette.border)

            IdentifierCopyRow(
                label = "MAC Box",
                displayValue = normalizedMac.ifBlank { "—" },
                copyValue = normalizedMac,
                highlightValue = false,
                onCopy = onCopy
            )

            if (hasMacIcs) {
                HorizontalDivider(color = palette.border)
                IdentifierCopyRow(
                    label = "MAC ICS",
                    displayValue = normalizedMacIcs,
                    copyValue = normalizedMacIcs,
                    highlightValue = false,
                    onCopy = onCopy
                )
            }
        }
    }
}

@Composable
private fun IdentifierCopyRow(
    label: String,
    displayValue: String,
    copyValue: String,
    highlightValue: Boolean,
    onCopy: (label: String, value: String) -> Unit
) {
    val palette = LocalSglPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .padding(vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = palette.textSecondary
            )
            Text(
                text = displayValue,
                style = SglMonoTextStyle.copy(
                    fontSize = 15.sp,
                    fontWeight = FontWeight.SemiBold
                ),
                color = if (highlightValue) palette.cyanText else palette.textPrimary
            )
        }

        if (copyValue.isNotBlank()) {
            IconButton(
                onClick = { onCopy(label, copyValue) },
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.ContentCopy,
                    contentDescription = "Sao chép $label",
                    tint = palette.textSecondary,
                    modifier = Modifier.size(19.dp)
                )
            }
        }
    }
}

private data class MetricCell(
    val label: String,
    val value: String,
    val mono: Boolean
)

@Composable
private fun OperationalMetricsCard(
    device: Device,
    formattedStorage: String
) {
    val palette = LocalSglPalette.current
    val cells = buildList {
        add(MetricCell("Dự án", device.project.ifBlank { "Kho thiết bị" }, mono = false))
        add(MetricCell("Phần mềm", device.software.ifBlank { "—" }, mono = false))
        add(
            MetricCell(
                "Agent Version",
                device.appVersion.takeIf { SglNormalizer.hasValidValue(it) }?.trim() ?: "—",
                mono = true
            )
        )
        add(MetricCell("Bộ nhớ trống", formattedStorage, mono = true))
        add(
            MetricCell(
                "Ngày QA",
                device.qaDate.takeIf { SglNormalizer.hasValidValue(it) }?.trim() ?: "—",
                mono = true
            )
        )
        add(
            MetricCell(
                "IMEI SIM 4G",
                device.imeiSim.takeIf { SglNormalizer.hasValidValue(it) }?.trim() ?: "—",
                mono = true
            )
        )
        if (SglNormalizer.hasValidValue(device.taskId)) {
            add(MetricCell("Task ID", device.taskId.trim(), mono = true))
        }
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Text(
                text = "Thông số vận hành",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textPrimary
            )

            cells.chunked(2).forEach { pair ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    pair.forEach { cell ->
                        MetricGridTile(
                            cell = cell,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    if (pair.size == 1) {
                        Spacer(modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun MetricGridTile(
    cell: MetricCell,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    Surface(
        shape = RoundedCornerShape(12.dp),
        color = palette.elevated,
        border = BorderStroke(1.dp, palette.border),
        modifier = modifier
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            Text(
                text = cell.label,
                style = MaterialTheme.typography.labelSmall,
                color = palette.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = cell.value,
                style = if (cell.mono) {
                    SglMonoTextStyle.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                } else {
                    MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium)
                },
                color = palette.textPrimary
            )
        }
    }
}

@Composable
private fun TechnicalNotesCard(notes: String) {
    val palette = LocalSglPalette.current
    val hasNotes = SglNormalizer.hasValidValue(notes)

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Text(
                text = "Ghi chú kỹ thuật",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textPrimary
            )
            Text(
                text = if (hasNotes) notes.trim() else "Chưa có ghi chú",
                style = MaterialTheme.typography.bodyMedium,
                color = if (hasNotes) palette.textPrimary else palette.textMuted
            )
        }
    }
}

@Composable
private fun BoxDetailMissingDeviceState(
    mac: String,
    isRefreshing: Boolean,
    errorMessage: String?,
    onRefreshDevice: () -> Unit
) {
    val palette = LocalSglPalette.current
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(16.dp),
        contentAlignment = Alignment.Center
    ) {
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surface,
            border = BorderStroke(1.dp, palette.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (isRefreshing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(28.dp),
                        color = palette.emerald
                    )
                    Text(
                        text = "Đang tải thông tin thiết bị...",
                        style = MaterialTheme.typography.bodyMedium,
                        color = palette.textSecondary
                    )
                } else {
                    Icon(
                        imageVector = Icons.Rounded.ErrorOutline,
                        contentDescription = null,
                        tint = palette.amberText,
                        modifier = Modifier.size(32.dp)
                    )
                    Text(
                        text = "Không tìm thấy thiết bị",
                        style = MaterialTheme.typography.titleSmall,
                        color = palette.textPrimary
                    )
                    Text(
                        text = errorMessage ?: "MAC: ${SglNormalizer.normalizeMac(mac).ifEmpty { mac }}",
                        style = SglMonoTextStyle.copy(fontSize = 12.sp),
                        color = palette.textSecondary
                    )
                    Button(
                        onClick = onRefreshDevice,
                        modifier = Modifier.heightIn(min = 48.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.emerald,
                            contentColor = palette.ctaText
                        )
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        Text("Tải lại")
                    }
                }
            }
        }
    }
}

private const val DETAIL_HEARTBEAT_TICK_MS = 10_000L
