package com.sgl.mobile.ui.scanner

import android.graphics.Rect
import android.util.Log
import androidx.annotation.OptIn
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import kotlin.math.roundToInt

internal data class RoiRect(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int
) {
    fun intersects(other: RoiRect): Boolean =
        left < other.right && other.left < right && top < other.bottom && other.top < bottom

    fun centerX(): Float = (left + right) / 2f

    fun centerY(): Float = (top + bottom) / 2f
}

internal data class BarcodeCandidate(
    val rawValue: String,
    val bounds: RoiRect?
)

internal fun computeCenterReticleRoi(
    uprightWidth: Int,
    uprightHeight: Int,
    widthFraction: Float = 0.82f,
    aspectRatio: Float = 2.5f
): RoiRect {
    val roiWidth = minOf(
        uprightWidth * widthFraction,
        uprightHeight * 0.70f * aspectRatio
    ).coerceAtLeast(1f)
    val roiHeight = (roiWidth / aspectRatio).coerceAtLeast(1f)
    val centerX = uprightWidth / 2f
    val centerY = uprightHeight / 2f
    return RoiRect(
        left = (centerX - roiWidth / 2f).roundToInt().coerceIn(0, uprightWidth),
        top = (centerY - roiHeight / 2f).roundToInt().coerceIn(0, uprightHeight),
        right = (centerX + roiWidth / 2f).roundToInt().coerceIn(0, uprightWidth),
        bottom = (centerY + roiHeight / 2f).roundToInt().coerceIn(0, uprightHeight)
    )
}

internal fun selectBestBarcodeFromCandidates(
    candidates: List<BarcodeCandidate>,
    uprightWidth: Int,
    uprightHeight: Int
): String? {
    if (uprightWidth <= 0 || uprightHeight <= 0) return null
    val validCandidates = candidates.filter { it.rawValue.isNotBlank() }
    if (validCandidates.isEmpty()) return null

    val primaryRoi = computeCenterReticleRoi(uprightWidth, uprightHeight)
    val centerX = uprightWidth / 2f
    val centerY = uprightHeight / 2f

    val primaryMatches = validCandidates.filter { candidate ->
        candidate.bounds != null && primaryRoi.intersects(candidate.bounds)
    }
    if (primaryMatches.isNotEmpty()) {
        return primaryMatches.minByOrNull { candidate ->
            distanceSquared(candidate.bounds!!, centerX, centerY)
        }?.rawValue
    }

    val expandedRoi = expandRoi(
        roi = primaryRoi,
        maxWidth = uprightWidth,
        maxHeight = uprightHeight,
        horizontalScale = 1.15f,
        verticalScale = 1.40f
    )
    val expandedMatches = validCandidates.filter { candidate ->
        candidate.bounds != null && expandedRoi.intersects(candidate.bounds)
    }
    if (expandedMatches.isNotEmpty()) {
        return expandedMatches.minByOrNull { candidate ->
            distanceSquared(candidate.bounds!!, centerX, centerY)
        }?.rawValue
    }

    return null
}

private fun expandRoi(
    roi: RoiRect,
    maxWidth: Int,
    maxHeight: Int,
    horizontalScale: Float,
    verticalScale: Float
): RoiRect {
    val halfW = ((roi.right - roi.left) * horizontalScale) / 2f
    val halfH = ((roi.bottom - roi.top) * verticalScale) / 2f
    val cx = roi.centerX()
    val cy = roi.centerY()
    return RoiRect(
        left = (cx - halfW).roundToInt().coerceIn(0, maxWidth),
        top = (cy - halfH).roundToInt().coerceIn(0, maxHeight),
        right = (cx + halfW).roundToInt().coerceIn(0, maxWidth),
        bottom = (cy + halfH).roundToInt().coerceIn(0, maxHeight)
    )
}

private fun distanceSquared(bounds: RoiRect, targetX: Float, targetY: Float): Float {
    val dx = bounds.centerX() - targetX
    val dy = bounds.centerY() - targetY
    return dx * dx + dy * dy
}

private fun Rect.toRoiRect(): RoiRect = RoiRect(
    left = left,
    top = top,
    right = right,
    bottom = bottom
)

/**
 * Analyzes CameraX frames with ML Kit Barcode Scanning (Code 128, QR, Code 39, EAN-13),
 * prioritizing codes intersecting the central 2.5:1 reticle for 15x40mm SGL labels.
 */
class BarcodeFrameAnalyzer(
    private val onBarcodeDetected: (String) -> Unit
) : ImageAnalysis.Analyzer {

    @Volatile
    private var isClosed = false

    private val scannerOptions: BarcodeScannerOptions = BarcodeScannerOptions.Builder()
        .setBarcodeFormats(
            Barcode.FORMAT_CODE_128,
            Barcode.FORMAT_QR_CODE,
            Barcode.FORMAT_CODE_39,
            Barcode.FORMAT_EAN_13
        )
        .build()

    private val scannerDelegate = lazy { BarcodeScanning.getClient(scannerOptions) }
    private val scanner: BarcodeScanner by scannerDelegate

    @OptIn(ExperimentalGetImage::class)
    override fun analyze(imageProxy: ImageProxy) {
        if (isClosed) {
            imageProxy.close()
            return
        }
        val mediaImage = imageProxy.image
        if (mediaImage == null) {
            imageProxy.close()
            return
        }

        val rotationDegrees = imageProxy.imageInfo.rotationDegrees
        val isQuarterTurn = rotationDegrees == 90 || rotationDegrees == 270
        val uprightWidth = if (isQuarterTurn) imageProxy.height else imageProxy.width
        val uprightHeight = if (isQuarterTurn) imageProxy.width else imageProxy.height

        try {
            val inputImage = InputImage.fromMediaImage(mediaImage, rotationDegrees)
            scanner.process(inputImage)
                .addOnSuccessListener { barcodes ->
                    if (isClosed) return@addOnSuccessListener
                    val candidates = barcodes.mapNotNull { barcode ->
                        val raw = barcode.rawValue?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                        BarcodeCandidate(
                            rawValue = raw,
                            bounds = barcode.boundingBox?.toRoiRect()
                        )
                    }
                    dispatchDetectedBarcode(
                        candidates = candidates,
                        uprightWidth = uprightWidth,
                        uprightHeight = uprightHeight
                    )
                }
                .addOnFailureListener { e ->
                    runCatching { Log.e(TAG, "ML Kit barcode scan failed", e) }
                }
                .addOnCompleteListener {
                    imageProxy.close()
                }
        } catch (e: Exception) {
            runCatching { Log.e(TAG, "BarcodeFrameAnalyzer analyze failed", e) }
            imageProxy.close()
        }
    }

    internal fun dispatchDetectedBarcode(
        candidates: List<BarcodeCandidate>,
        uprightWidth: Int,
        uprightHeight: Int
    ) {
        if (isClosed) return
        val matchedCode = selectBestBarcodeFromCandidates(
            candidates = candidates,
            uprightWidth = uprightWidth,
            uprightHeight = uprightHeight
        )
        if (matchedCode != null && !isClosed) {
            onBarcodeDetected(matchedCode)
        }
    }

    fun close() {
        isClosed = true
        if (scannerDelegate.isInitialized()) {
            runCatching { scanner.close() }
        }
    }

    private companion object {
        const val TAG = "SglBarcodeScanner"
    }
}
