package com.sgl.mobile.ui.scanner

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.FlashOff
import androidx.compose.material.icons.rounded.FlashOn
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.PhotoCamera
import androidx.compose.material.icons.rounded.QrCodeScanner
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.SearchOff
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.sgl.mobile.domain.RecentScanEntry
import com.sgl.mobile.ui.theme.LocalSglPalette
import com.sgl.mobile.ui.theme.SglDarkPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

private const val RETICLE_ASPECT_RATIO = 2.5f

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScannerScreen(
    uiState: ScannerUiState,
    hapticEvents: Flow<Unit>,
    onBarcodeDetected: (String) -> Unit,
    onToggleFlash: () -> Unit,
    onDismissNotFound: () -> Unit,
    onRecentScanClick: (RecentScanEntry) -> Unit,
    onManualSearch: (String) -> Unit,
    onCloseClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val hapticFeedback = LocalHapticFeedback.current
    val palette = LocalSglPalette.current

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var hasRequestedPermission by rememberSaveable { mutableStateOf(false) }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasCameraPermission = granted
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission && !hasRequestedPermission) {
            hasRequestedPermission = true
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    DisposableEffect(lifecycleOwner, context) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                hasCameraPermission =
                    ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    LaunchedEffect(hapticEvents) {
        withContext(Dispatchers.Main.immediate) {
            hapticEvents.collect {
                hapticFeedback.performHapticFeedback(HapticFeedbackType.LongPress)
            }
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(SglDarkPalette.base)
    ) {
        if (hasCameraPermission) {
            ScannerCameraContent(
                uiState = uiState,
                onBarcodeDetected = onBarcodeDetected,
                onToggleFlash = onToggleFlash,
                onRecentScanClick = onRecentScanClick,
                onManualSearch = { onManualSearch("") },
                onCloseClick = onCloseClick
            )
        } else {
            CameraPermissionGuideContent(
                onCloseClick = onCloseClick,
                onRequestPermission = { permissionLauncher.launch(Manifest.permission.CAMERA) },
                onOpenAppSettings = {
                    val settingsIntent = Intent(
                        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", context.packageName, null)
                    ).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    runCatching { context.startActivity(settingsIntent) }
                },
                onManualSearch = { onManualSearch("") }
            )
        }
    }

    val missingCode = uiState.notFoundCode
    if (missingCode != null) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = onDismissNotFound,
            sheetState = sheetState,
            containerColor = palette.surface,
            contentColor = palette.textPrimary
        ) {
            NotFoundBarcodeSheetContent(
                notFoundCode = missingCode,
                errorMessage = uiState.errorMessage,
                onSearchManuallyWithCode = { onManualSearch(missingCode) },
                onScanAgain = onDismissNotFound
            )
        }
    }
}

@Composable
private fun ScannerCameraContent(
    uiState: ScannerUiState,
    onBarcodeDetected: (String) -> Unit,
    onToggleFlash: () -> Unit,
    onRecentScanClick: (RecentScanEntry) -> Unit,
    onManualSearch: () -> Unit,
    onCloseClick: () -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val latestOnBarcodeDetected by rememberUpdatedState(onBarcodeDetected)
    val previewView = remember(context) {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
    }
    var camera by remember { mutableStateOf<Camera?>(null) }
    var cameraError by remember { mutableStateOf<String?>(null) }

    DisposableEffect(lifecycleOwner, previewView) {
        val isDisposed = AtomicBoolean(false)
        var boundProvider: ProcessCameraProvider? = null
        val analysisExecutor = Executors.newSingleThreadExecutor()
        val frameAnalyzer = BarcodeFrameAnalyzer { rawCode ->
            if (!isDisposed.get()) {
                latestOnBarcodeDetected(rawCode)
            }
        }
        val providerFuture = ProcessCameraProvider.getInstance(context)

        providerFuture.addListener(
            {
                if (isDisposed.get()) return@addListener
                val provider = runCatching { providerFuture.get() }.getOrElse { error ->
                    cameraError = error.localizedMessage ?: "Không thể khởi động camera."
                    return@addListener
                }
                boundProvider = provider
                val selector = when {
                    runCatching {
                        provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)
                    }.getOrDefault(false) -> CameraSelector.DEFAULT_BACK_CAMERA

                    runCatching {
                        provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)
                    }.getOrDefault(false) -> CameraSelector.DEFAULT_FRONT_CAMERA

                    else -> null
                }
                if (selector == null) {
                    cameraError = "Thiết bị không có camera khả dụng."
                    return@addListener
                }

                val preview = Preview.Builder().build().apply {
                    surfaceProvider = previewView.surfaceProvider
                }
                val resolutionSelector = ResolutionSelector.Builder()
                    .setResolutionStrategy(
                        ResolutionStrategy(
                            android.util.Size(1280, 720),
                            ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
                        )
                    )
                    .build()
                val imageAnalysis = ImageAnalysis.Builder()
                    .setResolutionSelector(resolutionSelector)
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                    .apply {
                        setAnalyzer(analysisExecutor, frameAnalyzer)
                    }

                runCatching {
                    provider.unbindAll()
                    camera = provider.bindToLifecycle(
                        lifecycleOwner,
                        selector,
                        preview,
                        imageAnalysis
                    )
                    cameraError = null
                }.onFailure { error ->
                    cameraError = error.localizedMessage ?: "Không thể kết nối luồng camera."
                }
            },
            ContextCompat.getMainExecutor(context)
        )

        onDispose {
            isDisposed.set(true)
            runCatching { camera?.cameraControl?.enableTorch(false) }
            camera = null
            runCatching { boundProvider?.unbindAll() }
            frameAnalyzer.close()
            analysisExecutor.shutdown()
        }
    }

    LaunchedEffect(camera, uiState.isFlashEnabled) {
        val activeCamera = camera ?: return@LaunchedEffect
        if (activeCamera.cameraInfo.hasFlashUnit()) {
            runCatching {
                activeCamera.cameraControl.enableTorch(uiState.isFlashEnabled)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (cameraError == null) {
            AndroidView(
                factory = { previewView },
                modifier = Modifier.fillMaxSize()
            )
        }

        Column(modifier = Modifier.fillMaxSize()) {
            ScannerTopControlsBar(
                isFlashEnabled = uiState.isFlashEnabled,
                onCloseClick = onCloseClick,
                onToggleFlash = onToggleFlash
            )

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentAlignment = Alignment.Center
            ) {
                val activeError = cameraError
                if (activeError != null) {
                    CameraHardwareFallbackCard(
                        message = activeError,
                        onManualSearch = onManualSearch,
                        modifier = Modifier.padding(horizontal = 24.dp)
                    )
                } else {
                    ScannerReticleOverlay(isResolvingCode = uiState.isResolvingCode)
                }
            }

            ScannerBottomPanel(
                recentScans = uiState.recentScans,
                onRecentScanClick = onRecentScanClick,
                onManualSearch = onManualSearch
            )
        }
    }
}

@Composable
private fun ScannerTopControlsBar(
    isFlashEnabled: Boolean,
    onCloseClick: () -> Unit,
    onToggleFlash: () -> Unit
) {
    val flashIconTint = if (isFlashEnabled) SglDarkPalette.amberText else SglDarkPalette.textPrimary
    val flashBorderColor = if (isFlashEnabled) {
        SglDarkPalette.amberText.copy(alpha = 0.7f)
    } else {
        SglDarkPalette.controlBorder
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0x99090D12))
            .windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
            )
            .padding(horizontal = 16.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            shape = CircleShape,
            color = SglDarkPalette.surface.copy(alpha = 0.90f),
            border = BorderStroke(1.dp, SglDarkPalette.controlBorder)
        ) {
            IconButton(
                onClick = onCloseClick,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "Đóng",
                    tint = SglDarkPalette.textPrimary
                )
            }
        }

        Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.Center
        ) {
            Surface(
                shape = RoundedCornerShape(999.dp),
                color = SglDarkPalette.surface.copy(alpha = 0.90f),
                border = BorderStroke(1.dp, SglDarkPalette.controlBorder)
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Rounded.QrCodeScanner,
                        contentDescription = null,
                        tint = SglDarkPalette.emerald,
                        modifier = Modifier.size(16.dp)
                    )
                    Text(
                        text = "Quét mã vạch AnyDesk",
                        style = MaterialTheme.typography.labelLarge,
                        color = SglDarkPalette.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }

        Surface(
            shape = CircleShape,
            color = if (isFlashEnabled) {
                SglDarkPalette.amber.copy(alpha = 0.18f)
            } else {
                SglDarkPalette.surface.copy(alpha = 0.90f)
            },
            border = BorderStroke(1.dp, flashBorderColor)
        ) {
            IconButton(
                onClick = onToggleFlash,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = if (isFlashEnabled) Icons.Rounded.FlashOn else Icons.Rounded.FlashOff,
                    contentDescription = if (isFlashEnabled) "Tắt đèn Flash" else "Bật đèn Flash",
                    tint = flashIconTint
                )
            }
        }
    }
}

@Composable
private fun ScannerReticleOverlay(isResolvingCode: Boolean) {
    val infiniteTransition = rememberInfiniteTransition(label = "scannerLaser")
    val laserProgress by infiniteTransition.animateFloat(
        initialValue = 0.15f,
        targetValue = 0.85f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "laserSweep"
    )

    Box(modifier = Modifier.fillMaxSize()) {
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    compositingStrategy = CompositingStrategy.Offscreen
                }
        ) {
            val reticleWidth = minOf(
                size.width * 0.84f,
                size.height * 0.72f * RETICLE_ASPECT_RATIO
            ).coerceAtLeast(120f)
            val reticleHeight = reticleWidth / RETICLE_ASPECT_RATIO
            val left = (size.width - reticleWidth) / 2f
            val top = (size.height - reticleHeight) / 2f
            val right = left + reticleWidth
            val bottom = top + reticleHeight
            val cornerRadiusPx = 14.dp.toPx()

            drawRect(color = Color(0x99090D12))

            drawRoundRect(
                color = Color.Transparent,
                topLeft = Offset(left, top),
                size = Size(reticleWidth, reticleHeight),
                cornerRadius = CornerRadius(cornerRadiusPx, cornerRadiusPx),
                blendMode = BlendMode.Clear
            )

            drawRoundRect(
                color = Color.White.copy(alpha = 0.24f),
                topLeft = Offset(left, top),
                size = Size(reticleWidth, reticleHeight),
                cornerRadius = CornerRadius(cornerRadiusPx, cornerRadiusPx),
                style = Stroke(width = 1.dp.toPx())
            )

            val bracketLength = minOf(22.dp.toPx(), reticleHeight * 0.34f)
            val bracketStroke = 3.5.dp.toPx()
            val emeraldColor = SglDarkPalette.emerald

            // Top-left bracket
            drawLine(emeraldColor, Offset(left, top + bracketLength), Offset(left, top), bracketStroke, StrokeCap.Round)
            drawLine(emeraldColor, Offset(left, top), Offset(left + bracketLength, top), bracketStroke, StrokeCap.Round)

            // Top-right bracket
            drawLine(emeraldColor, Offset(right - bracketLength, top), Offset(right, top), bracketStroke, StrokeCap.Round)
            drawLine(emeraldColor, Offset(right, top), Offset(right, top + bracketLength), bracketStroke, StrokeCap.Round)

            // Bottom-left bracket
            drawLine(emeraldColor, Offset(left, bottom - bracketLength), Offset(left, bottom), bracketStroke, StrokeCap.Round)
            drawLine(emeraldColor, Offset(left, bottom), Offset(left + bracketLength, bottom), bracketStroke, StrokeCap.Round)

            // Bottom-right bracket
            drawLine(emeraldColor, Offset(right - bracketLength, bottom), Offset(right, bottom), bracketStroke, StrokeCap.Round)
            drawLine(emeraldColor, Offset(right, bottom - bracketLength), Offset(right, bottom), bracketStroke, StrokeCap.Round)

            val laserInset = 12.dp.toPx()
            val laserY = top + (reticleHeight * laserProgress)
            drawLine(
                color = emeraldColor.copy(alpha = 0.85f),
                start = Offset(left + laserInset, laserY),
                end = Offset(right - laserInset, laserY),
                strokeWidth = 2.dp.toPx(),
                cap = StrokeCap.Round
            )
        }

        Column(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(horizontal = 24.dp, vertical = 14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            if (isResolvingCode) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = SglDarkPalette.surface.copy(alpha = 0.94f),
                    border = BorderStroke(1.dp, SglDarkPalette.emerald.copy(alpha = 0.6f))
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(16.dp),
                            strokeWidth = 2.dp,
                            color = SglDarkPalette.emerald
                        )
                        Text(
                            text = "Đang đồng bộ danh sách thiết bị...",
                            style = MaterialTheme.typography.labelMedium,
                            color = SglDarkPalette.textPrimary
                        )
                    }
                }
            } else {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = Color(0xAA090D12),
                    border = BorderStroke(1.dp, SglDarkPalette.border)
                ) {
                    Text(
                        text = "Canh mã vạch tem 15×40mm vào giữa khung Emerald",
                        style = MaterialTheme.typography.bodySmall,
                        color = SglDarkPalette.textSecondary,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        textAlign = TextAlign.Center
                    )
                }
            }
        }
    }
}

@Composable
private fun ScannerBottomPanel(
    recentScans: List<RecentScanEntry>,
    onRecentScanClick: (RecentScanEntry) -> Unit,
    onManualSearch: () -> Unit
) {
    val visibleRecent = remember(recentScans) { recentScans.take(8) }

    Surface(
        color = SglDarkPalette.base.copy(alpha = 0.95f),
        border = BorderStroke(1.dp, SglDarkPalette.border),
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsPadding(
                    WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal)
                )
                .padding(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Button(
                onClick = onManualSearch,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp),
                shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = SglDarkPalette.emerald,
                    contentColor = SglDarkPalette.ctaText
                )
            ) {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = "Nhập tay AnyDesk / IoT / MAC / SIM",
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Vừa tra cứu gần đây",
                    style = MaterialTheme.typography.labelMedium,
                    color = SglDarkPalette.textSecondary
                )

                if (visibleRecent.isEmpty()) {
                    Text(
                        text = "Chưa có thiết bị được tra cứu trong phiên này.",
                        style = MaterialTheme.typography.bodySmall,
                        color = SglDarkPalette.textMuted
                    )
                } else {
                    LazyRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        contentPadding = PaddingValues(end = 4.dp)
                    ) {
                        items(
                            items = visibleRecent,
                            key = { it.mac }
                        ) { entry ->
                            Surface(
                                onClick = { onRecentScanClick(entry) },
                                shape = RoundedCornerShape(12.dp),
                                color = SglDarkPalette.elevated,
                                border = BorderStroke(1.dp, SglDarkPalette.controlBorder),
                                modifier = Modifier
                                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .heightIn(min = 48.dp)
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.History,
                                        contentDescription = null,
                                        tint = SglDarkPalette.emeraldText,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Text(
                                        text = entry.displayLabel,
                                        style = SglMonoTextStyle.copy(fontSize = 13.sp),
                                        color = SglDarkPalette.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CameraPermissionGuideContent(
    onCloseClick: () -> Unit,
    onRequestPermission: () -> Unit,
    onOpenAppSettings: () -> Unit,
    onManualSearch: () -> Unit
) {
    val palette = LocalSglPalette.current
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.base)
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
                onClick = onCloseClick,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            ) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "Đóng",
                    tint = palette.textPrimary
                )
            }
            Text(
                text = "Quét mã vạch AnyDesk",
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
                modifier = Modifier.padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Surface(
                    shape = CircleShape,
                    color = palette.emerald.copy(alpha = 0.14f),
                    modifier = Modifier.size(64.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Rounded.PhotoCamera,
                            contentDescription = null,
                            tint = palette.emeraldText,
                            modifier = Modifier.size(30.dp)
                        )
                    }
                }

                Text(
                    text = "Cần quyền Camera để quét tem 15×40mm",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.textPrimary,
                    textAlign = TextAlign.Center
                )

                Text(
                    text = "Ứng dụng cần quyền Camera để đọc mã vạch Code 128 và QR trên tem thiết bị. Bạn có thể mở Cài đặt ứng dụng để bật quyền hoặc chuyển sang tìm kiếm thủ công.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.textSecondary,
                    textAlign = TextAlign.Center
                )

                Button(
                    onClick = onOpenAppSettings,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.emerald,
                        contentColor = palette.ctaText
                    )
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Settings,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text("Mở Cài đặt ứng dụng", maxLines = 1)
                }

                OutlinedButton(
                    onClick = onManualSearch,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, palette.controlBorder)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = null,
                        tint = palette.textPrimary,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "Tìm kiếm thủ công",
                        color = palette.textPrimary,
                        maxLines = 1
                    )
                }

                OutlinedButton(
                    onClick = onRequestPermission,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, palette.controlBorder)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PhotoCamera,
                        contentDescription = null,
                        tint = palette.emeraldText,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "Cấp quyền Camera",
                        color = palette.emeraldText,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

@Composable
private fun CameraHardwareFallbackCard(
    message: String,
    onManualSearch: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = SglDarkPalette.surface,
        border = BorderStroke(1.dp, SglDarkPalette.border),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.PhotoCamera,
                contentDescription = null,
                tint = SglDarkPalette.amberText,
                modifier = Modifier.size(32.dp)
            )
            Text(
                text = "Không thể khởi tạo Camera",
                style = MaterialTheme.typography.titleMedium,
                color = SglDarkPalette.textPrimary,
                textAlign = TextAlign.Center
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = SglDarkPalette.textSecondary,
                textAlign = TextAlign.Center
            )
            Button(
                onClick = onManualSearch,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = SglDarkPalette.emerald,
                    contentColor = SglDarkPalette.ctaText
                )
            ) {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(modifier = Modifier.width(8.dp))
                Text("Tìm kiếm thủ công")
            }
        }
    }
}

@Composable
private fun NotFoundBarcodeSheetContent(
    notFoundCode: String,
    errorMessage: String?,
    onSearchManuallyWithCode: () -> Unit,
    onScanAgain: () -> Unit
) {
    val palette = LocalSglPalette.current

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp)
            .padding(bottom = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Surface(
            shape = CircleShape,
            color = palette.amber.copy(alpha = 0.16f),
            modifier = Modifier.size(52.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Rounded.SearchOff,
                    contentDescription = null,
                    tint = palette.amberText,
                    modifier = Modifier.size(26.dp)
                )
            }
        }

        Text(
            text = "Không tìm thấy mã $notFoundCode trong hệ thống",
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            color = palette.textPrimary,
            textAlign = TextAlign.Center,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis
        )

        val detailText = if (!errorMessage.isNullOrBlank()) {
            "Không thể đồng bộ dữ liệu mới từ máy chủ: $errorMessage"
        } else {
            "Mã đã được đối chiếu lại với danh sách mới nhất trên Cloud nhưng chưa khớp AnyDesk, IoT ID, MAC hoặc IMEI SIM."
        }
        Text(
            text = detailText,
            style = MaterialTheme.typography.bodyMedium,
            color = if (!errorMessage.isNullOrBlank()) palette.amberText else palette.textSecondary,
            textAlign = TextAlign.Center
        )

        Spacer(modifier = Modifier.height(4.dp))

        Button(
            onClick = onSearchManuallyWithCode,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            shape = RoundedCornerShape(14.dp),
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
            Text("Tìm tay với mã này", maxLines = 1)
        }

        OutlinedButton(
            onClick = onScanAgain,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp),
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, palette.controlBorder)
        ) {
            Icon(
                imageVector = Icons.Rounded.QrCodeScanner,
                contentDescription = null,
                tint = palette.textPrimary,
                modifier = Modifier.size(18.dp)
            )
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                text = "Quét lại",
                color = palette.textPrimary,
                maxLines = 1
            )
        }
    }
}
