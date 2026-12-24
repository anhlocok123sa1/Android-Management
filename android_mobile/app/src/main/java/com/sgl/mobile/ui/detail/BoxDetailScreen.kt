package com.sgl.mobile.ui.detail

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.StickyNote2
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sensors
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BoxDetailScreen(
    mac: String,
    uiState: BoxDetailUiState,
    onNavigateBack: () -> Unit,
    onRefreshDevice: () -> Unit,
    onCheckCmsIotForce: () -> Unit,
    onTickHeartbeatEvaluation: () -> Unit,
    onShowMessage: (String) -> Unit,
    onSyncLatestOnOpen: () -> Unit = {},
    onSaveProjectAndNotes: (
        project: String,
        notes: String,
        clearNotes: Boolean,
        onSuccess: (String) -> Unit
    ) -> Unit = { _, _, _, _ -> },
    onClearSaveError: () -> Unit = {},
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    var showEditSheet by remember { mutableStateOf(false) }

    LaunchedEffect(mac) {
        onSyncLatestOnOpen()
    }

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
            canEditDevice = uiState.canEditDevice && uiState.device != null,
            isRefreshing = uiState.isRefreshing,
            onNavigateBack = onNavigateBack,
            onOpenEdit = {
                onClearSaveError()
                showEditSheet = true
            },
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

                item(key = "project_and_notes_highlight") {
                    ProjectAndNoteHighlightCard(
                        project = device.project.ifBlank { "Kho thiết bị" },
                        notes = device.notes,
                        isErrorProject = uiState.isErrorProject,
                        hasNotes = uiState.hasNotes,
                        canEditDevice = uiState.canEditDevice,
                        onEditClick = {
                            onClearSaveError()
                            showEditSheet = true
                        }
                    )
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
            }
        }
    }

    val editingDevice = uiState.device
    if (showEditSheet && uiState.canEditDevice && editingDevice != null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = {
                if (!uiState.isSavingProjectNote) {
                    onClearSaveError()
                    showEditSheet = false
                }
            },
            sheetState = sheetState,
            containerColor = palette.surface,
            contentColor = palette.textPrimary
        ) {
            AssignProjectNoteSheetContent(
                initialProject = editingDevice.project.ifBlank { "Kho thiết bị" },
                initialNotes = editingDevice.notes.trim(),
                availableProjects = uiState.availableProjects,
                isSaving = uiState.isSavingProjectNote,
                saveErrorMessage = uiState.saveErrorMessage,
                onDismiss = {
                    if (!uiState.isSavingProjectNote) {
                        onClearSaveError()
                        showEditSheet = false
                    }
                },
                onSave = { project, notes, clearNotes ->
                    onSaveProjectAndNotes(project, notes, clearNotes) { successMsg ->
                        showEditSheet = false
                        onShowMessage(successMsg)
                    }
                }
            )
        }
    }
}

@Composable
private fun BoxDetailHeader(
    canEditDevice: Boolean,
    isRefreshing: Boolean,
    onNavigateBack: () -> Unit,
    onOpenEdit: () -> Unit,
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

            if (canEditDevice) {
                Surface(
                    onClick = onOpenEdit,
                    shape = RoundedCornerShape(10.dp),
                    color = palette.amber.copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, palette.amber.copy(alpha = 0.45f)),
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Edit,
                            contentDescription = "Chuyển dự án / Ghi chú",
                            tint = palette.amberText,
                            modifier = Modifier.size(15.dp)
                        )
                        Text(
                            text = "SỬA",
                            style = SglMonoTextStyle.copy(
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold
                            ),
                            color = palette.amberText
                        )
                    }
                }
            } else {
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
private fun ProjectAndNoteHighlightCard(
    project: String,
    notes: String,
    isErrorProject: Boolean,
    hasNotes: Boolean,
    canEditDevice: Boolean,
    onEditClick: () -> Unit
) {
    val palette = LocalSglPalette.current
    val bgColor = when {
        isErrorProject -> palette.red.copy(alpha = 0.14f)
        hasNotes -> palette.amber.copy(alpha = 0.12f)
        else -> palette.surface
    }
    val borderColor = when {
        isErrorProject -> palette.red.copy(alpha = 0.55f)
        hasNotes -> palette.amber.copy(alpha = 0.45f)
        else -> palette.border
    }
    val accentColor = when {
        isErrorProject -> palette.redText
        hasNotes -> palette.amberText
        else -> palette.textSecondary
    }
    val headerIcon = when {
        isErrorProject -> Icons.Rounded.WarningAmber
        hasNotes -> Icons.AutoMirrored.Rounded.StickyNote2
        else -> Icons.Rounded.Folder
    }
    val badgeText = if (isErrorProject) "DỰ ÁN LỖI · $project" else project
    val noteHeading = when {
        isErrorProject -> "GHI CHÚ LỖI"
        hasNotes -> "Ghi chú thiết bị"
        else -> "Ghi chú kỹ thuật"
    }
    val noteBody = when {
        hasNotes -> notes.trim()
        isErrorProject -> "Box đang ở dự án lỗi (chưa có ghi chú chi tiết)."
        else -> "Chưa có ghi chú"
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = bgColor,
        border = BorderStroke(if (isErrorProject) 1.5.dp else 1.dp, borderColor),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = when {
                        isErrorProject -> palette.red.copy(alpha = 0.18f)
                        hasNotes -> palette.amber.copy(alpha = 0.18f)
                        else -> palette.elevated
                    },
                    border = BorderStroke(1.dp, borderColor),
                    modifier = Modifier.weight(1f, fill = false)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = headerIcon,
                            contentDescription = null,
                            tint = accentColor,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = badgeText,
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
                            color = accentColor,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = noteHeading,
                    style = MaterialTheme.typography.labelSmall.copy(
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.5.sp
                    ),
                    color = accentColor
                )
                Text(
                    text = noteBody,
                    style = if (isErrorProject && hasNotes) {
                        MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                    } else {
                        MaterialTheme.typography.bodyMedium
                    },
                    color = if (hasNotes || isErrorProject) palette.textPrimary else palette.textMuted
                )
            }

            if (canEditDevice) {
                Button(
                    onClick = onEditClick,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(12.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (isErrorProject) palette.red else palette.amber,
                        contentColor = if (isErrorProject) MaterialTheme.colorScheme.onError else palette.ctaText
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Edit,
                        contentDescription = null,
                        modifier = Modifier.size(17.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = if (isErrorProject) {
                            "Cập nhật lỗi / Chuyển dự án"
                        } else {
                            "Chuyển dự án / Ghi chú"
                        },
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AssignProjectNoteSheetContent(
    initialProject: String,
    initialNotes: String,
    availableProjects: List<String>,
    isSaving: Boolean,
    saveErrorMessage: String?,
    onDismiss: () -> Unit,
    onSave: (project: String, notes: String, clearNotes: Boolean) -> Unit
) {
    val palette = LocalSglPalette.current
    var projectText by remember(initialProject) { mutableStateOf(initialProject) }
    var notesText by remember(initialNotes) { mutableStateOf(initialNotes) }
    val targetIsErrorProject = SglNormalizer.isErrorProject(projectText)
    val textFieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = palette.textPrimary,
        unfocusedTextColor = palette.textPrimary,
        focusedContainerColor = palette.input,
        unfocusedContainerColor = palette.input,
        focusedBorderColor = if (targetIsErrorProject) palette.red else palette.emerald,
        unfocusedBorderColor = palette.controlBorder,
        cursorColor = palette.emerald
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(
            text = "Chuyển dự án & Ghi chú Box",
            style = MaterialTheme.typography.titleMedium,
            color = palette.textPrimary
        )

        OutlinedTextField(
            value = projectText,
            onValueChange = { projectText = it },
            label = { Text("Dự án") },
            placeholder = { Text("VD: Box lỗi, Kho thiết bị, Xã Xuyên Mộc...") },
            singleLine = true,
            enabled = !isSaving,
            shape = RoundedCornerShape(12.dp),
            colors = textFieldColors,
            modifier = Modifier.fillMaxWidth()
        )

        if (availableProjects.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                availableProjects.forEach { proj ->
                    val selected = projectText.trim().equals(proj, ignoreCase = true)
                    val isErr = SglNormalizer.isErrorProject(proj)
                    FilterChip(
                        selected = selected,
                        onClick = { projectText = proj },
                        enabled = !isSaving,
                        modifier = Modifier.heightIn(min = 40.dp),
                        label = {
                            Text(
                                text = proj,
                                maxLines = 1,
                                softWrap = false
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            containerColor = palette.elevated,
                            labelColor = if (isErr) palette.redText else palette.textPrimary,
                            selectedContainerColor = if (isErr) {
                                palette.red.copy(alpha = 0.20f)
                            } else {
                                palette.emerald.copy(alpha = 0.18f)
                            },
                            selectedLabelColor = if (isErr) palette.redText else palette.emeraldText
                        ),
                        border = FilterChipDefaults.filterChipBorder(
                            enabled = !isSaving,
                            selected = selected,
                            borderColor = if (isErr) palette.red.copy(alpha = 0.40f) else palette.controlBorder,
                            selectedBorderColor = if (isErr) palette.red else palette.emerald
                        )
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = "Chọn nhanh lỗi thường gặp",
                style = MaterialTheme.typography.labelMedium,
                color = palette.textSecondary
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                QUICK_ERROR_TAGS.forEach { tag ->
                    Surface(
                        onClick = {
                            if (!isSaving) {
                                notesText = appendQuickNoteTag(notesText, tag)
                            }
                        },
                        shape = RoundedCornerShape(999.dp),
                        color = palette.red.copy(alpha = 0.12f),
                        border = BorderStroke(1.dp, palette.red.copy(alpha = 0.35f)),
                        modifier = Modifier.heightIn(min = 36.dp)
                    ) {
                        Text(
                            text = "+ $tag",
                            style = MaterialTheme.typography.labelMedium,
                            color = palette.redText,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)
                        )
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = "Trạng thái / lỗi IoT",
                style = MaterialTheme.typography.labelMedium,
                color = palette.textSecondary
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                QUICK_IOT_TAGS.forEach { tag ->
                    Surface(
                        onClick = {
                            if (!isSaving) {
                                notesText = appendQuickNoteTag(notesText, tag)
                            }
                        },
                        shape = RoundedCornerShape(999.dp),
                        color = palette.cyan.copy(alpha = 0.12f),
                        border = BorderStroke(1.dp, palette.cyan.copy(alpha = 0.38f)),
                        modifier = Modifier.heightIn(min = 36.dp)
                    ) {
                        Text(
                            text = "+ $tag",
                            style = MaterialTheme.typography.labelMedium,
                            color = palette.cyanText,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)
                        )
                    }
                }
            }
        }

        OutlinedTextField(
            value = notesText,
            onValueChange = { if (it.length <= MAX_NOTES_LENGTH) notesText = it },
            label = { Text("Ghi chú tình trạng / lỗi Box") },
            placeholder = { Text("VD: IoT Unactive, IoT Error, hỏng cổng LAN, mất nguồn...") },
            minLines = 3,
            maxLines = 5,
            enabled = !isSaving,
            shape = RoundedCornerShape(12.dp),
            colors = textFieldColors,
            supportingText = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = if (targetIsErrorProject) {
                            "Nên ghi rõ lỗi để khi quét tem sẽ thấy ngay."
                        } else {
                            "Để trống nếu muốn xóa ghi chú cũ."
                        },
                        color = if (targetIsErrorProject) palette.amberText else palette.textMuted,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "${notesText.length}/$MAX_NOTES_LENGTH",
                        style = SglMonoTextStyle.copy(fontSize = 11.sp),
                        color = palette.textMuted
                    )
                }
            },
            modifier = Modifier.fillMaxWidth()
        )

        if (!saveErrorMessage.isNullOrBlank()) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                color = palette.red.copy(alpha = 0.14f),
                border = BorderStroke(1.dp, palette.red.copy(alpha = 0.40f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = saveErrorMessage,
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.redText,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            OutlinedButton(
                onClick = onDismiss,
                enabled = !isSaving,
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp),
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(1.dp, palette.controlBorder)
            ) {
                Text("Hủy", color = palette.textPrimary)
            }

            Button(
                onClick = {
                    val trimmedNotes = notesText.trim().take(MAX_NOTES_LENGTH)
                    val shouldClear = initialNotes.isNotEmpty() && trimmedNotes.isEmpty()
                    onSave(projectText.trim(), trimmedNotes, shouldClear)
                },
                enabled = !isSaving && projectText.trim().isNotEmpty(),
                modifier = Modifier
                    .weight(1.4f)
                    .heightIn(min = 48.dp),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (targetIsErrorProject) palette.red else palette.emerald,
                    contentColor = if (targetIsErrorProject) MaterialTheme.colorScheme.onError else palette.ctaText
                )
            ) {
                if (isSaving) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        strokeWidth = 2.dp,
                        color = if (targetIsErrorProject) MaterialTheme.colorScheme.onError else palette.ctaText
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Đang lưu...")
                } else {
                    Text("Lưu thay đổi")
                }
            }
        }
    }
}

private fun appendQuickNoteTag(existing: String, tag: String): String {
    val cleanTag = tag.trim()
    if (cleanTag.isEmpty()) return existing
    val parts = existing.split(",").map { it.trim() }.filter { it.isNotEmpty() }
    if (parts.any { it.equals(cleanTag, ignoreCase = true) }) {
        return existing
    }
    val next = if (parts.isEmpty()) cleanTag else "${parts.joinToString(", ")}, $cleanTag"
    return next.take(MAX_NOTES_LENGTH)
}

private val QUICK_ERROR_TAGS = listOf(
    "Mất nguồn",
    "Hỏng LAN",
    "Lỗi âm thanh",
    "Không lên hình",
    "Lỗi 4G/SIM",
    "Treo logo"
)

private val QUICK_IOT_TAGS = listOf(
    "IoT Unactive",
    "IoT Error",
    "IoT Alarm",
    "IoT Warning",
    "IoT Offline",
    "Lỗi mạch IoT"
)

private const val MAX_NOTES_LENGTH = 500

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
