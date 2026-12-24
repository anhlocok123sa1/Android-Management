package com.sgl.mobile.ui.dashboard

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
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.CloudOff
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.LightMode
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.sgl.mobile.R
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.ProjectHealthSummary
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.ui.theme.LocalSglPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DashboardScreen(
    uiState: DashboardUiState,
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit,
    onRefresh: () -> Unit,
    onRequestLogout: () -> Unit,
    onStatusFilterClick: (DeviceStatus) -> Unit,
    onProjectClick: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(palette.base)
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
            )
    ) {
        DashboardTopBar(
            username = uiState.username,
            canEditDevices = uiState.canEditDevices,
            syncedAtLocalMs = uiState.syncedAtLocalMs,
            isOfflineStale = uiState.isOfflineStale,
            lastError = uiState.lastError,
            isRefreshing = uiState.isRefreshing,
            isDarkTheme = isDarkTheme,
            onToggleTheme = onToggleTheme,
            onRefresh = onRefresh,
            onRequestLogout = onRequestLogout
        )

        PullToRefreshBox(
            isRefreshing = uiState.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                if (uiState.isInitialLoading && uiState.overall.total == 0) {
                    item(key = "initial_loading") {
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = palette.surface,
                            border = BorderStroke(1.dp, palette.border),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(20.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(22.dp),
                                    strokeWidth = 2.5.dp,
                                    color = palette.emerald
                                )
                                Text(
                                    text = "Đang tải sức khỏe hệ thống...",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = palette.textSecondary
                                )
                            }
                        }
                    }
                } else {
                    item(key = "hero_health") {
                        HeroHealthCard(overall = uiState.overall)
                    }

                    item(key = "status_filters") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            StatusFilterCard(
                                label = "Online",
                                count = uiState.overall.online,
                                dotColor = palette.emerald,
                                textColor = palette.emeraldText,
                                onClick = { onStatusFilterClick(DeviceStatus.ONLINE) },
                                modifier = Modifier.weight(1f)
                            )
                            StatusFilterCard(
                                label = "Busy",
                                count = uiState.overall.busy,
                                dotColor = palette.amber,
                                textColor = palette.amberText,
                                onClick = { onStatusFilterClick(DeviceStatus.BUSY) },
                                modifier = Modifier.weight(1f)
                            )
                            StatusFilterCard(
                                label = "Offline",
                                count = uiState.overall.offline,
                                dotColor = palette.red,
                                textColor = palette.redText,
                                onClick = { onStatusFilterClick(DeviceStatus.OFFLINE) },
                                modifier = Modifier.weight(1f)
                            )
                        }
                    }

                    item(key = "projects_header") {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 4.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "Tình trạng theo dự án",
                                style = MaterialTheme.typography.titleMedium,
                                color = palette.textPrimary
                            )
                            Text(
                                text = "${uiState.projects.size} dự án",
                                style = SglMonoTextStyle.copy(fontSize = 12.sp),
                                color = palette.textSecondary
                            )
                        }
                    }

                    if (uiState.projects.isEmpty()) {
                        item(key = "projects_empty") {
                            Surface(
                                shape = RoundedCornerShape(16.dp),
                                color = palette.surface,
                                border = BorderStroke(1.dp, palette.border),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Column(
                                    modifier = Modifier.padding(18.dp),
                                    verticalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Text(
                                        text = if (!uiState.lastError.isNullOrBlank()) {
                                            "Không tải được dữ liệu thiết bị: ${uiState.lastError}"
                                        } else {
                                            "Chưa có thiết bị nào trong phạm vi hiển thị."
                                        },
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = palette.textSecondary
                                    )
                                    Button(
                                        onClick = onRefresh,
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
                                        Text("Thử tải lại", maxLines = 1)
                                    }
                                }
                            }
                        }
                    } else {
                        items(
                            items = uiState.projects,
                            key = { it.project }
                        ) { summary ->
                            ProjectHealthCard(
                                summary = summary,
                                onClick = { onProjectClick(summary.project) }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DashboardTopBar(
    username: String,
    canEditDevices: Boolean,
    syncedAtLocalMs: Long?,
    isOfflineStale: Boolean,
    lastError: String?,
    isRefreshing: Boolean,
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit,
    onRefresh: () -> Unit,
    onRequestLogout: () -> Unit
) {
    val palette = LocalSglPalette.current

    Surface(
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(palette.elevated),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        painter = painterResource(id = R.drawable.ic_sgl_wave),
                        contentDescription = "Logo SGL",
                        tint = palette.emerald,
                        modifier = Modifier.size(22.dp)
                    )
                }

                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "SGL Cloud",
                        style = MaterialTheme.typography.titleMedium,
                        color = palette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = when {
                            username.isNotBlank() && canEditDevices -> "@$username"
                            username.isNotBlank() -> "@$username · Chỉ xem"
                            canEditDevices -> "Quản lý thiết bị"
                            else -> "Giám sát chỉ xem"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                IconButton(
                    onClick = onToggleTheme,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = if (isDarkTheme) Icons.Rounded.LightMode else Icons.Rounded.DarkMode,
                        contentDescription = if (isDarkTheme) {
                            "Chuyển giao diện Sáng"
                        } else {
                            "Chuyển giao diện Tối"
                        },
                        tint = palette.textPrimary
                    )
                }

                IconButton(
                    onClick = onRefresh,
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
                            contentDescription = "Làm mới dữ liệu",
                            tint = palette.textPrimary
                        )
                    }
                }

                IconButton(
                    onClick = onRequestLogout,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Logout,
                        contentDescription = "Tài khoản và đăng xuất",
                        tint = palette.redText
                    )
                }
            }

            SyncStatusPill(
                syncedAtLocalMs = syncedAtLocalMs,
                isOfflineStale = isOfflineStale,
                lastError = lastError
            )
        }
    }
}

@Composable
private fun SyncStatusPill(
    syncedAtLocalMs: Long?,
    isOfflineStale: Boolean,
    lastError: String?
) {
    val palette = LocalSglPalette.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val nowMs by produceState(
        initialValue = System.currentTimeMillis(),
        key1 = syncedAtLocalMs,
        key2 = isOfflineStale,
        key3 = lifecycleOwner
    ) {
        value = System.currentTimeMillis()
        if (!isOfflineStale && syncedAtLocalMs != null) {
            lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                value = System.currentTimeMillis()
                while (true) {
                    delay(1_000L)
                    value = System.currentTimeMillis()
                }
            }
        }
    }

    val statusText = when {
        isOfflineStale && syncedAtLocalMs != null ->
            "Dữ liệu lưu lúc ${SglNormalizer.formatVnHourMinute(syncedAtLocalMs)} (Ngoại tuyến)"
        syncedAtLocalMs != null -> {
            val elapsedSeconds = ((nowMs - syncedAtLocalMs).coerceAtLeast(0L)) / 1_000L
            when {
                elapsedSeconds < 60L -> "Đồng bộ ${elapsedSeconds}s trước"
                elapsedSeconds < 3600L -> "Đồng bộ ${elapsedSeconds / 60L}p trước"
                else -> "Đồng bộ lúc ${SglNormalizer.formatVnHourMinute(syncedAtLocalMs)}"
            }
        }
        !lastError.isNullOrBlank() -> "Ngoại tuyến · $lastError"
        else -> "Đang đồng bộ..."
    }

    val isErrorState = isOfflineStale || !lastError.isNullOrBlank()
    val containerColor = if (isErrorState) {
        palette.amber.copy(alpha = 0.14f)
    } else {
        palette.elevated
    }
    val borderColor = if (isErrorState) {
        palette.amber.copy(alpha = 0.40f)
    } else {
        palette.border
    }
    val textColor = if (isErrorState) palette.amberText else palette.textSecondary
    val icon = when {
        isErrorState -> Icons.Rounded.CloudOff
        syncedAtLocalMs != null -> Icons.Rounded.CloudDone
        else -> Icons.Rounded.Sync
    }

    Surface(
        shape = RoundedCornerShape(10.dp),
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (isErrorState) palette.amberText else palette.emeraldText,
                modifier = Modifier.size(15.dp)
            )
            Text(
                text = statusText,
                style = SglMonoTextStyle.copy(fontSize = 12.sp),
                color = textColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun HeroHealthCard(overall: ProjectHealthSummary) {
    val palette = LocalSglPalette.current
    val onlinePercent = if (overall.total > 0) {
        ((overall.online * 100.0) / overall.total).toInt()
    } else {
        0
    }
    val percentColor = when {
        overall.total == 0 -> palette.textMuted
        onlinePercent >= 90 -> palette.emeraldText
        onlinePercent >= 70 -> palette.amberText
        else -> palette.redText
    }
    val percentContainer = when {
        overall.total == 0 -> palette.elevated
        onlinePercent >= 90 -> palette.emerald.copy(alpha = 0.15f)
        onlinePercent >= 70 -> palette.amber.copy(alpha = 0.15f)
        else -> palette.red.copy(alpha = 0.15f)
    }

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(18.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Sức khỏe hệ thống",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.textPrimary
                )
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = percentContainer
                ) {
                    Text(
                        text = "$onlinePercent%",
                        style = SglMonoTextStyle.copy(
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold
                        ),
                        color = percentColor,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                    )
                }
            }

            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = "${overall.online} / ${overall.total}",
                    style = SglMonoTextStyle.copy(
                        fontSize = 28.sp,
                        lineHeight = 32.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    color = palette.textPrimary
                )
                Text(
                    text = "Box Online",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary,
                    modifier = Modifier.padding(bottom = 3.dp)
                )
            }

            SegmentedHealthBar(
                online = overall.online,
                busy = overall.busy,
                offline = overall.offline,
                total = overall.total,
                height = 10.dp
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                LegendItem(
                    label = "Online",
                    value = overall.online,
                    total = overall.total,
                    dotColor = palette.emerald
                )
                LegendItem(
                    label = "Busy",
                    value = overall.busy,
                    total = overall.total,
                    dotColor = palette.amber
                )
                LegendItem(
                    label = "Offline",
                    value = overall.offline,
                    total = overall.total,
                    dotColor = palette.red
                )
            }
        }
    }
}

@Composable
private fun LegendItem(
    label: String,
    value: Int,
    total: Int,
    dotColor: Color
) {
    val palette = LocalSglPalette.current
    val pct = if (total > 0) ((value * 100.0) / total).toInt() else 0
    Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(dotColor)
        )
        Text(
            text = "$label $pct%",
            style = SglMonoTextStyle.copy(fontSize = 11.sp),
            color = palette.textSecondary
        )
    }
}

@Composable
private fun StatusFilterCard(
    label: String,
    count: Int,
    dotColor: Color,
    textColor: Color,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        modifier = modifier
            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            .clip(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(dotColor)
                )
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium,
                    color = palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Text(
                text = count.toString(),
                style = SglMonoTextStyle.copy(
                    fontSize = 22.sp,
                    fontWeight = FontWeight.Bold
                ),
                color = textColor,
                maxLines = 1
            )
        }
    }
}

@Composable
private fun ProjectHealthCard(
    summary: ProjectHealthSummary,
    onClick: () -> Unit
) {
    val palette = LocalSglPalette.current
    val isErrorProj = SglNormalizer.isErrorProject(summary.project)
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
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = summary.project,
                    style = MaterialTheme.typography.titleSmall,
                    color = if (isErrorProj) palette.redText else palette.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                if (isErrorProj) {
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = palette.red.copy(alpha = 0.14f),
                        border = BorderStroke(1.dp, palette.red.copy(alpha = 0.40f))
                    ) {
                        Text(
                            text = "LỖI",
                            style = SglMonoTextStyle.copy(
                                fontSize = 10.sp,
                                fontWeight = FontWeight.Bold
                            ),
                            color = palette.redText,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                        )
                    }
                }
                Text(
                    text = "${summary.online}/${summary.total}",
                    style = SglMonoTextStyle.copy(
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold
                    ),
                    color = palette.textPrimary
                )
                Icon(
                    imageVector = Icons.Rounded.ChevronRight,
                    contentDescription = "Xem thiết bị thuộc ${summary.project}",
                    tint = palette.textMuted,
                    modifier = Modifier.size(18.dp)
                )
            }

            SegmentedHealthBar(
                online = summary.online,
                busy = summary.busy,
                offline = summary.offline,
                total = summary.total,
                height = 6.dp
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "Online: ${summary.online}",
                    style = SglMonoTextStyle.copy(fontSize = 11.sp),
                    color = palette.emeraldText
                )
                Text(
                    text = "Busy: ${summary.busy}",
                    style = SglMonoTextStyle.copy(fontSize = 11.sp),
                    color = if (summary.busy > 0) palette.amberText else palette.textMuted
                )
                Text(
                    text = "Offline: ${summary.offline}",
                    style = SglMonoTextStyle.copy(fontSize = 11.sp),
                    color = if (summary.offline > 0) palette.redText else palette.textMuted
                )
            }
        }
    }
}

@Composable
private fun SegmentedHealthBar(
    online: Int,
    busy: Int,
    offline: Int,
    total: Int,
    height: Dp
) {
    val palette = LocalSglPalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(height)
            .clip(RoundedCornerShape(999.dp))
            .background(palette.elevated)
    ) {
        if (total > 0) {
            if (online > 0) {
                Box(
                    modifier = Modifier
                        .weight(online.toFloat())
                        .fillMaxHeight()
                        .background(palette.emerald)
                )
            }
            if (busy > 0) {
                Box(
                    modifier = Modifier
                        .weight(busy.toFloat())
                        .fillMaxHeight()
                        .background(palette.amber)
                )
            }
            if (offline > 0) {
                Box(
                    modifier = Modifier
                        .weight(offline.toFloat())
                        .fillMaxHeight()
                        .background(palette.red)
                )
            }
        }
    }
}
