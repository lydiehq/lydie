package co.lydie.ui.screens.page

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.unit.dp
import co.lydie.design.CoverFill
import co.lydie.design.CoverGradient
import co.lydie.design.Ink
import co.lydie.design.coverColors
import co.lydie.design.coverGradients
import co.lydie.screens.PageHeadCover
import co.lydie.ui.parts.now
import co.lydie.ui.shell.LocalShell
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

val coverHeight = 160.dp

// A fill as State says it: a colour by name, `gradient:name`, or `#rgb` or `#rrggbb`. Null: this version has none of that name.
fun coverFill(fill: String): CoverFill? {
    if (fill.startsWith("gradient:")) return coverGradients[fill.removePrefix("gradient:")]
    val color = coverColors[fill] ?: hexColor(fill) ?: return null
    return CoverFill(color, emptyList())
}

private fun hexColor(text: String): Color? {
    if (!text.startsWith("#")) return null
    val digits = text.drop(1).let { if (it.length == 3) it.map { digit -> "$digit$digit" }.joinToString("") else it }
    return if (digits.length == 6) digits.toLongOrNull(16)?.let { Color(0xFF000000 or it) } else null
}

// As tall while an image loads, or cannot be found, as with it: what is below does not move.
@Composable
fun PageCover(page: String, cover: PageHeadCover) {
    val shell = LocalShell.current
    val empty = Ink.pressed.now
    val said = when (cover) {
        is PageHeadCover.Fill -> cover.fill
        is PageHeadCover.Image -> cover.image
        PageHeadCover.Unknown -> ""
    }
    val fill = if (cover is PageHeadCover.Fill) coverFill(cover.fill) else null
    BoxWithConstraints(
        Modifier.fillMaxWidth().height(coverHeight).background(fill?.color ?: empty).drawBehind { fill?.layers?.asReversed()?.forEach { drawLayer(it) } }
            .clearAndSetSemantics {
                testTag = "cover"
                contentDescription = "Cover"
                stateDescription = said
            },
    ) {
        if (cover is PageHeadCover.Image) {
            val width = constraints.maxWidth
            val picture by produceState<Bitmap?>(null, page, cover.image) {
                val address = shell.source.image(page, cover.image) ?: return@produceState
                value = withContext(Dispatchers.IO) { runCatching { picture(address, width) }.getOrNull() }
            }
            picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), BiasAlignment(0f, (cover.position / 50 - 1).toFloat()), ContentScale.Crop) }
        }
    }
}

// CSS's gradients.
private fun DrawScope.drawLayer(layer: CoverGradient) = when (layer) {
    is CoverGradient.Linear -> {
        val angle = layer.degrees * PI.toFloat() / 180
        val (x, y) = sin(angle) to -cos(angle)
        val half = (abs(size.width * x) + abs(size.height * y)) / 2
        drawRect(Brush.linearGradient(*layer.stops.toTypedArray(), start = Offset(center.x - x * half, center.y - y * half), end = Offset(center.x + x * half, center.y + y * half)))
    }
    is CoverGradient.Radial -> {
        val (across, down) = size.width * layer.width to size.height * layer.height
        val middle = Offset(size.width * layer.x, size.height * layer.y)
        withTransform({
            translate(middle.x, middle.y)
            scale(1f, down / across, Offset.Zero)
        }) {
            drawRect(
                Brush.radialGradient(*layer.stops.toTypedArray(), center = Offset.Zero, radius = across),
                Offset(-middle.x, -middle.y * across / down), Size(size.width, size.height * across / down),
            )
        }
    }
}

// More than any cover needs, so that an address cannot fill the memory.
private const val MOST_BYTES = 30 shl 20

// Read no larger than twice what it is drawn at.
private fun picture(address: String, width: Int): Bitmap? {
    val uri = Uri.parse(address)
    val bytes = if (uri.scheme == "file") File(uri.path!!).inputStream().use { it.most() } else {
        val connection = URL(address).openConnection().apply {
            connectTimeout = 15_000
            readTimeout = 15_000
        }
        connection.getInputStream().use { it.most() }
    }
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    options.inSampleSize = Integer.highestOneBit((options.outWidth / width).coerceAtLeast(1))
    options.inJustDecodeBounds = false
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

private fun InputStream.most(): ByteArray {
    val all = ByteArrayOutputStream()
    val buffer = ByteArray(64 shl 10)
    while (true) {
        val count = read(buffer)
        if (count < 0) return all.toByteArray()
        all.write(buffer, 0, count)
        check(all.size() <= MOST_BYTES) { "The picture is too large" }
    }
}
