package co.lydie.ui.parts

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.util.LruCache
import androidx.compose.ui.unit.IntSize
import co.lydie.ui.shell.ScreenSource
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

// The images of pages, in memory only: what is an account's leaves nothing on the disk to clear when it does. The document
// does not say how large an image is, so what was read ahead, or once before, is what a page can keep the right room for.
class Pictures(private val source: ScreenSource) {
    private val sizes = ConcurrentHashMap<String, IntSize>()
    private val kept = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 6).coerceAtMost(96L shl 20).toInt()) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    private val loading = ConcurrentHashMap<String, Mutex>()
    private val atOnce = Semaphore(3)

    private fun key(page: String, src: String) = "$page $src"
    fun size(page: String, src: String): IntSize? = sizes[key(page, src)]
    fun kept(page: String, src: String): Bitmap? = kept.get(key(page, src))

    // Null: not now, or there is none.
    suspend fun load(page: String, src: String, width: Int): Bitmap? {
        val key = key(page, src)
        return loading.getOrPut(key) { Mutex() }.withLock {
            kept.get(key) ?: atOnce.withPermit { read(page, src, width, fresh = false) ?: read(page, src, width, fresh = true) }?.also { kept.put(key, it) }
        }
    }

    private suspend fun read(page: String, src: String, width: Int, fresh: Boolean): Bitmap? {
        val address = source.image(page, src, fresh) ?: return null
        return withContext(Dispatchers.IO) { runCatching { picture(address, width) { sizes[key(page, src)] = it } }.getOrNull() }
    }

    fun clear() {
        kept.evictAll()
        sizes.clear()
        loading.clear()
    }
}

// More than any image needs, so that an address cannot fill the memory.
private const val MOST_BYTES = 30 shl 20

// Read no larger than twice what it is drawn at.
fun picture(address: String, width: Int, measured: (IntSize) -> Unit = {}): Bitmap? {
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
    if (options.outWidth <= 0 || options.outHeight <= 0) return null
    measured(IntSize(options.outWidth, options.outHeight))
    options.inSampleSize = Integer.highestOneBit((options.outWidth / width).coerceAtLeast(1))
    options.inJustDecodeBounds = false
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

// A photo as every app of Lydie can show it: HEIC and the like are not. Upright, and without where and when it was taken.
fun asJpeg(from: File, to: File) {
    val image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(from)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val most = maxOf(info.size.width, info.size.height)
        if (most > MOST_SIDE) decoder.setTargetSize((info.size.width * MOST_SIDE / most).coerceAtLeast(1), (info.size.height * MOST_SIDE / most).coerceAtLeast(1))
    }
    to.outputStream().use { check(image.compress(Bitmap.CompressFormat.JPEG, 88, it)) { "The image could not be read." } }
}
private const val MOST_SIDE = 4096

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
