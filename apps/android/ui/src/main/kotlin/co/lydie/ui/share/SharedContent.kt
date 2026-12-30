package co.lydie.ui.share

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import java.io.IOException

// What another app handed over, its files already copied into the queue's folder.
data class SharedContent(val title: String = "", val url: String? = null, val text: String? = null, val files: List<CaptureFile> = emptyList(), val failure: String? = null) {
    val isEmpty get() = url == null && text == null && files.isEmpty()
}

private val ADDRESS = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)

// A browser says the address as the text and the page's title as the subject; other apps a text, which can have an address in it
// and stays as it is.
fun contentOf(text: String?, subject: String?): SharedContent {
    val said = text?.trim().orEmpty()
    val title = subject?.trim().orEmpty().lineSequence().first().take(255)
    if (ADDRESS.matches(said)) return SharedContent(title, url = said)
    val first = said.lineSequence().first().trim()
    return SharedContent(title.ifEmpty { if (first.length <= 80) first else first.take(80).trim() + "…" }, text = said.ifEmpty { null })
}

// Not on the main thread: files are copied, some from the network.
fun read(intent: Intent, resolver: ContentResolver, queue: CaptureQueue): SharedContent {
    val content = contentOf(intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString(), intent.getStringExtra(Intent.EXTRA_SUBJECT) ?: intent.getStringExtra(Intent.EXTRA_TITLE))
    val shared = if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    var failure: String? = null
    val files = shared.mapNotNull { uri ->
        try {
            copy(uri, intent.type, resolver, queue)
        } catch (error: Exception) {
            failure = failure ?: (error as? TooLarge)?.message ?: "A file could not be read."
            null
        }
    }
    val title = content.title.ifEmpty { if (content.url == null) files.firstOrNull()?.name?.substringBeforeLast('.').orEmpty() else "" }
    return content.copy(title = title, files = files, failure = failure).let { if (it.isEmpty && failure == null) it.copy(failure = "Lydie cannot take this.") else it }
}

private fun copy(uri: Uri, said: String?, resolver: ContentResolver, queue: CaptureQueue): CaptureFile {
    // An address of a file, or of a provider of this app, would have Lydie read its own files for another app.
    if (uri.scheme != ContentResolver.SCHEME_CONTENT || uri.authority.orEmpty().substringAfter('@').startsWith("co.lydie.")) throw IOException("Not something to share: $uri")
    val type = resolver.getType(uri) ?: said?.takeIf { '*' !in it } ?: "application/octet-stream"
    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    val ending = MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
    // Only a name: it becomes no path, but a page shows it.
    val whole = (name ?: uri.lastPathSegment ?: "File").substringAfterLast('/').ifEmpty { "File" }.let { if ('.' in it || ending == null) it else "$it.$ending" }
    return (resolver.openInputStream(uri) ?: throw IOException("Nothing at $uri")).use { queue.add(it, whole, type) }
}
