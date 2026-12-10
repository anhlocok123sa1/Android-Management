package com.sgl.mobile.ui.navigation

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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.DarkMode
import androidx.compose.material.icons.rounded.Dashboard
import androidx.compose.material.icons.rounded.LightMode
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Router
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.sgl.mobile.AppContainer
import com.sgl.mobile.R
import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.ui.theme.LocalSglPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Immutable
data class LookupNavPreset(
    val requestId: Long = 0L,
    val status: DeviceStatus? = null,
    val project: String? = null,
    val initialQuery: String = "",
    val focusSearch: Boolean = false
)

@Composable
fun SglMainShell(
    appContainer: AppContainer,
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit,
    onReturnToLogin: (notice: String?) -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val session by appContainer.repository.currentSession.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }
    val coroutineScope = rememberCoroutineScope()

    var presetCounter by remember { mutableLongStateOf(0L) }
    var lookupPreset by remember { mutableStateOf<LookupNavPreset?>(null) }
    var showLogoutDialog by remember { mutableStateOf(false) }

    LaunchedEffect(appContainer.repository) {
        withContext(Dispatchers.Main.immediate) {
            appContainer.repository.unauthorizedEvents.collect { message ->
                onReturnToLogin(message)
            }
        }
    }

    val dispatchNavEvent: (NavEvent) -> Unit = remember(navController, onReturnToLogin) {
        { event ->
            when (event) {
                NavEvent.OpenDashboard -> {
                    navController.navigate(SglNavDestinations.DASHBOARD) {
                        popUpTo(navController.graph.findStartDestination().id) {
                            saveState = true
                        }
                        launchSingleTop = true
                        restoreState = true
                    }
                }
                NavEvent.OpenScanner -> {
                    navController.navigate(SglNavDestinations.SCANNER) {
                        launchSingleTop = true
                    }
                }
                is NavEvent.OpenLookup -> {
                    presetCounter += 1L
                    lookupPreset = LookupNavPreset(
                        requestId = presetCounter,
                        status = event.status,
                        project = event.project,
                        initialQuery = event.initialQuery,
                        focusSearch = event.focusSearch
                    )
                    navController.navigate(SglNavDestinations.LOOKUP) {
                        popUpTo(navController.graph.findStartDestination().id) {
                            saveState = true
                        }
                        launchSingleTop = true
                        restoreState = true
                    }
                }
                is NavEvent.OpenBoxDetail -> {
                    navController.navigate(SglNavDestinations.boxDetail(event.mac)) {
                        launchSingleTop = true
                    }
                }
                NavEvent.NavigateBack -> {
                    navController.popBackStack()
                }
                NavEvent.ReturnToLogin -> {
                    onReturnToLogin(null)
                }
            }
        }
    }

    val showBottomBar = currentRoute == SglNavDestinations.DASHBOARD ||
        currentRoute == SglNavDestinations.LOOKUP

    Scaffold(
        modifier = modifier.fillMaxSize(),
        containerColor = palette.base,
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
        bottomBar = {
            if (showBottomBar) {
                LayoutABottomNavigationBar(
                    currentRoute = currentRoute,
                    onSelectDashboard = { dispatchNavEvent(NavEvent.OpenDashboard) },
                    onOpenScanner = { dispatchNavEvent(NavEvent.OpenScanner) },
                    onSelectLookup = { dispatchNavEvent(NavEvent.OpenLookup()) }
                )
            }
        }
    ) { innerPadding ->
        NavHost(
            navController = navController,
            startDestination = SglNavDestinations.DASHBOARD,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            composable(SglNavDestinations.DASHBOARD) {
                DashboardShellPlaceholder(
                    session = session,
                    isDarkTheme = isDarkTheme,
                    onToggleTheme = onToggleTheme,
                    onRequestLogout = { showLogoutDialog = true },
                    onOpenLookup = { status ->
                        dispatchNavEvent(NavEvent.OpenLookup(status = status))
                    },
                    onOpenScanner = { dispatchNavEvent(NavEvent.OpenScanner) }
                )
            }
            composable(SglNavDestinations.LOOKUP) {
                LookupShellPlaceholder(
                    preset = lookupPreset,
                    onOpenBoxDetail = { mac ->
                        dispatchNavEvent(NavEvent.OpenBoxDetail(mac))
                    }
                )
            }
            composable(SglNavDestinations.SCANNER) {
                ScannerShellPlaceholder(
                    onClose = { dispatchNavEvent(NavEvent.NavigateBack) },
                    onManualSearch = {
                        navController.popBackStack()
                        dispatchNavEvent(NavEvent.OpenLookup(focusSearch = true))
                    }
                )
            }
            composable(
                route = SglNavDestinations.BOX_DETAIL_PATTERN,
                arguments = listOf(
                    navArgument(SglNavDestinations.ARG_MAC) { type = NavType.StringType }
                )
            ) { entry ->
                val mac = entry.arguments?.getString(SglNavDestinations.ARG_MAC).orEmpty()
                BoxDetailShellPlaceholder(
                    mac = mac,
                    onNavigateBack = { dispatchNavEvent(NavEvent.NavigateBack) }
                )
            }
        }
    }

    if (showLogoutDialog) {
        AlertDialog(
            onDismissRequest = { showLogoutDialog = false },
            containerColor = palette.surface,
            titleContentColor = palette.textPrimary,
            textContentColor = palette.textSecondary,
            title = {
                Text(
                    text = "Đăng xuất SGL Mobile?",
                    style = MaterialTheme.typography.titleMedium
                )
            },
            text = {
                Text(
                    text = "Phiên đăng nhập và dữ liệu cache thiết bị trên máy sẽ được xóa sạch.",
                    style = MaterialTheme.typography.bodyMedium
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showLogoutDialog = false
                        coroutineScope.launch {
                            appContainer.repository.logout()
                            dispatchNavEvent(NavEvent.ReturnToLogin)
                        }
                    },
                    modifier = Modifier.heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.red,
                        contentColor = palette.ctaText
                    )
                ) {
                    Text("Đăng xuất")
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { showLogoutDialog = false },
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    Text("Hủy", color = palette.textPrimary)
                }
            }
        )
    }
}

@Composable
private fun LayoutABottomNavigationBar(
    currentRoute: String?,
    onSelectDashboard: () -> Unit,
    onOpenScanner: () -> Unit,
    onSelectLookup: () -> Unit
) {
    val palette = LocalSglPalette.current

    Surface(
        color = palette.surface,
        border = BorderStroke(1.dp, palette.border),
        tonalElevation = 0.dp
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            BottomTabItem(
                label = "Tổng quan",
                icon = Icons.Rounded.Dashboard,
                selected = currentRoute == SglNavDestinations.DASHBOARD,
                onClick = onSelectDashboard,
                modifier = Modifier.weight(1f)
            )

            Surface(
                onClick = onOpenScanner,
                shape = RoundedCornerShape(16.dp),
                color = palette.emerald,
                contentColor = palette.ctaText,
                shadowElevation = 4.dp,
                modifier = Modifier
                    .defaultMinSize(minWidth = 96.dp, minHeight = 48.dp)
                    .heightIn(min = 48.dp)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.QrCodeScanner,
                        contentDescription = "Quét tem thiết bị",
                        modifier = Modifier.size(20.dp)
                    )
                    Text(
                        text = "Quét tem",
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        softWrap = false
                    )
                }
            }

            BottomTabItem(
                label = "Tra cứu",
                icon = Icons.Rounded.Search,
                selected = currentRoute == SglNavDestinations.LOOKUP,
                onClick = onSelectLookup,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun BottomTabItem(
    label: String,
    icon: ImageVector,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalSglPalette.current
    val contentColor = if (selected) palette.emeraldText else palette.textSecondary
    val containerColor = if (selected) palette.emerald.copy(alpha = 0.14f) else palette.surface

    Row(
        modifier = modifier
            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(containerColor)
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = contentColor,
            modifier = Modifier.size(20.dp)
        )
        Spacer(modifier = Modifier.width(6.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
            ),
            color = contentColor,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun DashboardShellPlaceholder(
    session: AuthSession?,
    isDarkTheme: Boolean,
    onToggleTheme: () -> Unit,
    onRequestLogout: () -> Unit,
    onOpenLookup: (DeviceStatus?) -> Unit,
    onOpenScanner: () -> Unit
) {
    val palette = LocalSglPalette.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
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
                    color = palette.textPrimary
                )
                Text(
                    text = session?.user?.let { "${it.fullName.ifBlank { it.username }} · ${it.role}" }
                        ?: "Phiên SGL",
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
                    contentDescription = if (isDarkTheme) "Chuyển giao diện Sáng" else "Chuyển giao diện Tối",
                    tint = palette.textPrimary
                )
            }
            IconButton(
                onClick = onRequestLogout,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Logout,
                    contentDescription = "Đăng xuất",
                    tint = palette.redText
                )
            }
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
                Text(
                    text = "Tổng quan sức khỏe (Task 6)",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.textPrimary
                )
                Text(
                    text = "Khung điều hướng Bố cục A đã sẵn sàng. Màn hình Dashboard KPI và biểu đồ dự án sẽ được lắp vào đây ở Task 6.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Button(
                        onClick = onOpenScanner,
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.emerald,
                            contentColor = palette.ctaText
                        ),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.QrCodeScanner,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text("Quét tem", maxLines = 1)
                    }
                    OutlinedButton(
                        onClick = { onOpenLookup(DeviceStatus.OFFLINE) },
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = 48.dp),
                        border = BorderStroke(1.dp, palette.controlBorder),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Text(
                            text = "Lọc Offline",
                            color = palette.redText,
                            maxLines = 1
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun LookupShellPlaceholder(
    preset: LookupNavPreset?,
    onOpenBoxDetail: (String) -> Unit
) {
    val palette = LocalSglPalette.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        Text(
            text = "Tra cứu thiết bị (Task 6)",
            style = MaterialTheme.typography.titleLarge,
            color = palette.textPrimary
        )
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surface,
            border = BorderStroke(1.dp, palette.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = "Preset điều hướng nhận được: status=${preset?.status ?: "Tất cả"}, focusSearch=${preset?.focusSearch ?: false}",
                    style = SglMonoTextStyle.copy(fontSize = 12.sp),
                    color = palette.cyanText
                )
                Text(
                    text = "Danh sách thiết bị và bộ lọc tìm kiếm không dấu sẽ được lắp vào đây ở Task 6.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary
                )
                Button(
                    onClick = { onOpenBoxDetail("AABBCC112233") },
                    modifier = Modifier.heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.elevated,
                        contentColor = palette.textPrimary
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Router,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Mở thử Hồ sơ Box")
                }
            }
        }
    }
}

@Composable
private fun ScannerShellPlaceholder(
    onClose: () -> Unit,
    onManualSearch: () -> Unit
) {
    val palette = LocalSglPalette.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            IconButton(
                onClick = onClose,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Đóng quét tem",
                    tint = palette.textPrimary
                )
            }
            Text(
                text = "Quét tem 15x40mm (Task 7)",
                style = MaterialTheme.typography.titleMedium,
                color = palette.textPrimary
            )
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
                Text(
                    text = "CameraX + ML Kit Code 128 sẽ được nối tại đây ở Task 7.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary
                )
                Button(
                    onClick = onManualSearch,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.emerald,
                        contentColor = palette.ctaText
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Nhập tay trong Tra cứu")
                }
            }
        }
    }
}

@Composable
private fun BoxDetailShellPlaceholder(
    mac: String,
    onNavigateBack: () -> Unit
) {
    val palette = LocalSglPalette.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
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
                modifier = Modifier.weight(1f)
            )
            Surface(
                shape = RoundedCornerShape(8.dp),
                color = palette.elevated,
                border = BorderStroke(1.dp, palette.controlBorder)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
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
                        style = SglMonoTextStyle.copy(fontSize = 11.sp),
                        color = palette.emeraldText
                    )
                }
            }
        }

        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surface,
            border = BorderStroke(1.dp, palette.border),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(
                modifier = Modifier.padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = "MAC Box",
                    style = MaterialTheme.typography.labelMedium,
                    color = palette.textSecondary
                )
                Text(
                    text = mac,
                    style = SglMonoTextStyle.copy(fontSize = 18.sp, fontWeight = FontWeight.Bold),
                    color = palette.textPrimary
                )
                Spacer(modifier = Modifier.height(4.dp))
                Text(
                    text = "Thông số chi tiết & CMS IoT sẽ được lắp vào đây ở Task 6.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary
                )
            }
        }
    }
}
