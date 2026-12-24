package com.sgl.mobile.ui.lookup

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Router
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material.icons.rounded.StickyNote2
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.HeartbeatEvaluator
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.ui.navigation.LookupNavPreset
import com.sgl.mobile.ui.theme.LocalSglPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import com.sgl.mobile.ui.theme.toStyle
import kotlinx.coroutines.yield

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LookupScreen(
    uiState: LookupUiState,
    preset: LookupNavPreset?,
    onApplyPreset: (LookupNavPreset) -> Unit,
    onQueryChange: (String) -> Unit,
    onStatusSelect: (DeviceStatus?) -> Unit,
    onProjectSelect: (String?) -> Unit,
    onClearAllFilters: () -> Unit,
    onDeviceClick: (Device) -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    val focusRequester = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current

    var savedQuery by rememberSaveable { mutableStateOf(uiState.query) }
    var savedStatusName by rememberSaveable { mutableStateOf(uiState.statusFilter?.name) }
    var savedProject by rememberSaveable { mutableStateOf(uiState.projectFilter) }
    var lastConsumedRequestId by rememberSaveable { mutableLongStateOf(0L) }
    var projectMenuExpanded by remember { mutableStateOf(false) }

    LaunchedEffect(preset?.requestId) {
        val incoming = preset
        if (incoming != null && incoming.requestId != lastConsumedRequestId) {
            lastConsumedRequestId = incoming.requestId
            savedQuery = incoming.initialQuery
            savedStatusName = incoming.status?.name
            savedProject = incoming.project?.takeIf { it.isNotBlank() }
            onApplyPreset(incoming)
            if (incoming.focusSearch) {
                yield()
                runCatching { focusRequester.requestFocus() }
            }
        } else {
            val savedStatus = savedStatusName?.let { name ->
                DeviceStatus.entries.firstOrNull { it.name == name }
            }
            if (savedQuery != uiState.query) {
                onQueryChange(savedQuery)
            }
            if (savedStatus != uiState.statusFilter) {
                onStatusSelect(savedStatus)
            }
            if (savedProject != uiState.projectFilter) {
                onProjectSelect(savedProject)
            }
        }
    }

    val searchFieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = palette.textPrimary,
        unfocusedTextColor = palette.textPrimary,
        focusedContainerColor = palette.input,
        unfocusedContainerColor = palette.input,
        focusedBorderColor = palette.emerald,
        unfocusedBorderColor = palette.controlBorder,
        cursorColor = palette.emerald,
        focusedLeadingIconColor = palette.emeraldText,
        unfocusedLeadingIconColor = palette.textSecondary,
        focusedTrailingIconColor = palette.textPrimary,
        unfocusedTrailingIconColor = palette.textSecondary
    )

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(palette.base)
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
            )
    ) {
        Surface(
            color = palette.surface,
            border = BorderStroke(1.dp, palette.border)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                OutlinedTextField(
                    value = savedQuery,
                    onValueChange = { next ->
                        savedQuery = next
                        onQueryChange(next)
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(focusRequester),
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    colors = searchFieldColors,
                    placeholder = {
                        Text(
                            text = "Tìm IoT ID, AnyDesk, MAC, dự án, ghi chú...",
                            color = palette.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Search,
                            contentDescription = null
                        )
                    },
                    trailingIcon = {
                        if (savedQuery.isNotEmpty()) {
                            IconButton(
                                onClick = {
                                    savedQuery = ""
                                    onQueryChange("")
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = "Xóa từ khóa tìm kiếm"
                                )
                            }
                        }
                    },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(
                        onSearch = { focusManager.clearFocus() }
                    )
                )

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    StatusFilterChip(
                        label = "Tất cả",
                        selected = uiState.statusFilter == null,
                        onClick = {
                            savedStatusName = null
                            onStatusSelect(null)
                        }
                    )
                    StatusFilterChip(
                        label = "Offline",
                        selected = uiState.statusFilter == DeviceStatus.OFFLINE,
                        onClick = {
                            savedStatusName = DeviceStatus.OFFLINE.name
                            onStatusSelect(DeviceStatus.OFFLINE)
                        }
                    )
                    StatusFilterChip(
                        label = "Online",
                        selected = uiState.statusFilter == DeviceStatus.ONLINE,
                        onClick = {
                            savedStatusName = DeviceStatus.ONLINE.name
                            onStatusSelect(DeviceStatus.ONLINE)
                        }
                    )
                    StatusFilterChip(
                        label = "Busy",
                        selected = uiState.statusFilter == DeviceStatus.BUSY,
                        onClick = {
                            savedStatusName = DeviceStatus.BUSY.name
                            onStatusSelect(DeviceStatus.BUSY)
                        }
                    )

                    Box {
                        FilterChip(
                            selected = uiState.projectFilter != null,
                            onClick = { projectMenuExpanded = true },
                            modifier = Modifier.heightIn(min = 48.dp),
                            label = {
                                Text(
                                    text = if (uiState.projectFilter != null) {
                                        "Dự án: ${uiState.projectFilter}"
                                    } else {
                                        "Dự án: Tất cả"
                                    },
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            },
                            leadingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.Folder,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp)
                                )
                            },
                            trailingIcon = {
                                Icon(
                                    imageVector = Icons.Rounded.ArrowDropDown,
                                    contentDescription = null,
                                    modifier = Modifier.size(18.dp)
                                )
                            },
                            colors = FilterChipDefaults.filterChipColors(
                                containerColor = palette.elevated,
                                labelColor = palette.textPrimary,
                                iconColor = palette.textSecondary,
                                selectedContainerColor = palette.cyan.copy(alpha = 0.16f),
                                selectedLabelColor = palette.cyanText,
                                selectedLeadingIconColor = palette.cyanText,
                                selectedTrailingIconColor = palette.cyanText
                            ),
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = uiState.projectFilter != null,
                                borderColor = palette.controlBorder,
                                selectedBorderColor = palette.cyan.copy(alpha = 0.55f)
                            )
                        )

                        DropdownMenu(
                            expanded = projectMenuExpanded,
                            onDismissRequest = { projectMenuExpanded = false },
                            containerColor = palette.surface
                        ) {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        text = "Tất cả dự án",
                                        color = if (uiState.projectFilter == null) {
                                            palette.emeraldText
                                        } else {
                                            palette.textPrimary
                                        }
                                    )
                                },
                                modifier = Modifier.heightIn(min = 48.dp),
                                onClick = {
                                    projectMenuExpanded = false
                                    savedProject = null
                                    onProjectSelect(null)
                                }
                            )
                            uiState.availableProjects.forEach { projectName ->
                                DropdownMenuItem(
                                    text = {
                                        Text(
                                            text = projectName,
                                            color = if (uiState.projectFilter == projectName) {
                                                palette.cyanText
                                            } else {
                                                palette.textPrimary
                                            },
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    },
                                    modifier = Modifier.heightIn(min = 48.dp),
                                    onClick = {
                                        projectMenuExpanded = false
                                        savedProject = projectName
                                        onProjectSelect(projectName)
                                    }
                                )
                            }
                        }
                    }
                }

                if (uiState.isOfflineStale && uiState.syncedAtLocalMs != null) {
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = palette.amber.copy(alpha = 0.12f),
                        border = BorderStroke(1.dp, palette.amber.copy(alpha = 0.35f)),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.CloudOff,
                                contentDescription = null,
                                tint = palette.amberText,
                                modifier = Modifier.size(15.dp)
                            )
                            Text(
                                text = "Dữ liệu lưu lúc ${SglNormalizer.formatVnHourMinute(uiState.syncedAtLocalMs)} (Ngoại tuyến)",
                                style = SglMonoTextStyle.copy(fontSize = 11.sp),
                                color = palette.amberText,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }

                val hasActiveFilters = savedQuery.isNotBlank() ||
                    uiState.statusFilter != null ||
                    uiState.projectFilter != null

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "${uiState.filteredDevices.size} / ${uiState.totalDevices} thiết bị",
                        style = SglMonoTextStyle.copy(fontSize = 12.sp),
                        color = palette.textSecondary
                    )
                    if (hasActiveFilters) {
                        TextButton(
                            onClick = {
                                savedQuery = ""
                                savedStatusName = null
                                savedProject = null
                                onClearAllFilters()
                            },
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) {
                            Text(
                                text = "Đặt lại bộ lọc",
                                color = palette.cyanText
                            )
                        }
                    }
                }
            }
        }

        PullToRefreshBox(
            isRefreshing = uiState.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            if (uiState.filteredDevices.isEmpty()) {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp)
                ) {
                    item(key = "lookup_empty") {
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = palette.surface,
                            border = BorderStroke(1.dp, palette.border),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(24.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.SearchOff,
                                    contentDescription = null,
                                    tint = palette.textMuted,
                                    modifier = Modifier.size(34.dp)
                                )
                                Text(
                                    text = "Không tìm thấy thiết bị phù hợp",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = palette.textPrimary
                                )
                                Text(
                                    text = "Thử đổi từ khóa không dấu, xóa bộ lọc hoặc kéo xuống để đồng bộ lại.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = palette.textSecondary
                                )
                                if (savedQuery.isNotBlank() || uiState.statusFilter != null || uiState.projectFilter != null) {
                                    OutlinedButton(
                                        onClick = {
                                            savedQuery = ""
                                            savedStatusName = null
                                            savedProject = null
                                            onClearAllFilters()
                                        },
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        border = BorderStroke(1.dp, palette.controlBorder)
                                    ) {
                                        Text(
                                            text = "Xóa bộ lọc",
                                            color = palette.textPrimary
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    itemsIndexed(
                        items = uiState.filteredDevices,
                        key = { index, device ->
                            val normalized = SglNormalizer.normalizeMac(device.mac)
                            if (normalized.isNotEmpty()) "${normalized}_$index" else "row_$index"
                        }
                    ) { _, device ->
                        DeviceLookupCard(
                            device = device,
                            nowEpochMs = uiState.nowEpochMs,
                            onClick = {
                                focusManager.clearFocus()
                                onDeviceClick(device)
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun StatusFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val palette = LocalSglPalette.current
    FilterChip(
        selected = selected,
        onClick = onClick,
        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
        label = {
            Text(
                text = label,
                maxLines = 1,
                softWrap = false
            )
        },
        colors = FilterChipDefaults.filterChipColors(
            containerColor = palette.elevated,
            labelColor = palette.textSecondary,
            selectedContainerColor = palette.emerald.copy(alpha = 0.16f),
            selectedLabelColor = palette.emeraldText
        ),
        border = FilterChipDefaults.filterChipBorder(
            enabled = true,
            selected = selected,
            borderColor = palette.controlBorder,
            selectedBorderColor = palette.emerald.copy(alpha = 0.55f)
        )
    )
}

@Composable
private fun DeviceLookupCard(
    device: Device,
    nowEpochMs: Long,
    onClick: () -> Unit
) {
    val palette = LocalSglPalette.current
    val status = HeartbeatEvaluator.evaluateStatus(device, nowEpochMs)
    val relativeLastSeen = HeartbeatEvaluator.formatRelativeTime(device.lastSeen, nowEpochMs)
    val hasValidIot = SglNormalizer.hasValidValue(device.iotId)
    val iotLabel = if (hasValidIot) device.iotId.trim() else "Chưa gán IoT"
    val anydeskFormatted = SglNormalizer.formatAnydeskGrouped(device.anydeskId)
    val hasAnydesk = SglNormalizer.hasValidValue(device.anydeskId) && anydeskFormatted.isNotEmpty()
    val normalizedMac = SglNormalizer.normalizeMac(device.mac).ifEmpty { device.mac }
    val projectName = device.project.ifBlank { "Kho thiết bị" }
    val isErrorProj = SglNormalizer.isErrorProject(projectName)
    val hasNotes = SglNormalizer.hasValidValue(device.notes)

    val statusStyle = status.toStyle(palette)

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface,
        border = BorderStroke(
            width = 1.dp,
            color = if (isErrorProj) palette.red.copy(alpha = 0.45f) else palette.border
        ),
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(10.dp)
                        .clip(CircleShape)
                        .background(statusStyle.accentColor)
                )
                Text(
                    text = iotLabel,
                    style = if (hasValidIot) {
                        SglMonoTextStyle.copy(fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    } else {
                        MaterialTheme.typography.titleSmall
                    },
                    color = if (hasValidIot) palette.textPrimary else palette.textMuted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = statusStyle.accentColor.copy(alpha = 0.14f)
                ) {
                    Text(
                        text = statusStyle.label,
                        style = SglMonoTextStyle.copy(
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold
                        ),
                        color = statusStyle.textColor,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Router,
                        contentDescription = null,
                        tint = palette.textMuted,
                        modifier = Modifier.size(15.dp)
                    )
                    Text(
                        text = if (hasAnydesk) anydeskFormatted else "Chưa có AnyDesk",
                        style = SglMonoTextStyle.copy(fontSize = 13.sp),
                        color = if (hasAnydesk) palette.cyanText else palette.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = normalizedMac,
                    style = SglMonoTextStyle.copy(fontSize = 11.sp),
                    color = palette.textMuted,
                    maxLines = 1
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (isErrorProj) {
                    Surface(
                        shape = RoundedCornerShape(8.dp),
                        color = palette.red.copy(alpha = 0.14f),
                        border = BorderStroke(1.dp, palette.red.copy(alpha = 0.40f)),
                        modifier = Modifier.weight(1f, fill = false)
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = palette.redText,
                                modifier = Modifier.size(13.dp)
                            )
                            Text(
                                text = projectName,
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                                color = palette.redText,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                } else {
                    Text(
                        text = projectName,
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                }
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = relativeLastSeen,
                    style = SglMonoTextStyle.copy(fontSize = 11.sp),
                    color = palette.textSecondary,
                    maxLines = 1
                )
            }

            if (hasNotes) {
                val noteBg = if (isErrorProj) {
                    palette.red.copy(alpha = 0.12f)
                } else {
                    palette.amber.copy(alpha = 0.12f)
                }
                val noteBorder = if (isErrorProj) {
                    palette.red.copy(alpha = 0.35f)
                } else {
                    palette.amber.copy(alpha = 0.32f)
                }
                val noteColor = if (isErrorProj) palette.redText else palette.amberText
                val noteIcon = if (isErrorProj) Icons.Rounded.WarningAmber else Icons.Rounded.StickyNote2
                val noteDisplay = if (isErrorProj) "Lỗi: ${device.notes.trim()}" else device.notes.trim()

                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = noteBg,
                    border = BorderStroke(1.dp, noteBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.Top
                    ) {
                        Icon(
                            imageVector = noteIcon,
                            contentDescription = null,
                            tint = noteColor,
                            modifier = Modifier
                                .padding(top = 1.dp)
                                .size(14.dp)
                        )
                        Text(
                            text = noteDisplay,
                            style = MaterialTheme.typography.bodySmall.copy(
                                fontWeight = if (isErrorProj) FontWeight.SemiBold else FontWeight.Medium
                            ),
                            color = noteColor,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
