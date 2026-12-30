package co.lydie.ui.share

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.WebTheme
import co.lydie.ui.R
import co.lydie.ui.parts.PickRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.now
import co.lydie.ui.screens.move.SheetTitle
import java.io.File
import java.net.URI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// What another app shares, to be a page: it goes into the queue that the core empties as Lydie comes to the front, without a core
// here. `read`: its content, copied into the queue.
class Sharing(shared: File, private val read: (CaptureQueue) -> SharedContent) {
    private val queue = CaptureQueue(shared)
    val destinations = queue.destinations()
    var destination by mutableStateOf(destinations[0])
    var title by mutableStateOf("")
    var note by mutableStateOf("")
    var content by mutableStateOf<SharedContent?>(null)
        private set
    var thumbnail by mutableStateOf<Bitmap?>(null)
        private set
    var failure by mutableStateOf<String?>(null)
        private set
    private var hasLoaded = false

    // Once: the activity can be made again with what was typed.
    suspend fun load() {
        if (hasLoaded) return
        hasLoaded = true
        val (found, small) = withContext(Dispatchers.IO) { read(queue).let { content -> content to content.files.firstOrNull { it.type.startsWith("image/") }?.let { small(queue.fileOf(it)) } } }
        if (title.isEmpty()) title = found.title
        failure = found.failure
        thumbnail = small
        content = found
    }
    val canSave get() = content?.isEmpty == false
    fun save(): Boolean = try {
        queue.commit(title, note, content!!, destination)
        true
    } catch (_: Exception) {
        failure = "This could not be kept. There may be no room left on this phone."
        false
    }
    fun cancel() = queue.discard()

    private fun small(file: File): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, options)
        if (options.outWidth <= 0) return null
        options.inSampleSize = Integer.highestOneBit((minOf(options.outWidth, options.outHeight) / 180).coerceAtLeast(1))
        options.inJustDecodeBounds = false
        return BitmapFactory.decodeFile(file.path, options)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareSheet(sharing: Sharing, onDone: (isSaved: Boolean) -> Unit) {
    fun cancel() {
        sharing.cancel()
        onDone(false)
    }
    LaunchedEffect(sharing) { sharing.load() }
    ModalBottomSheet(::cancel, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) { ShareForm(sharing, ::cancel) { if (sharing.save()) onDone(true) } }
}

@Composable
fun ShareForm(sharing: Sharing, onCancel: () -> Unit, onSave: () -> Unit) = Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), Arrangement.spacedBy(12.dp)) {
    val content = sharing.content
    SheetTitle("Save to Lydie")
    Row(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        val thumbnail = sharing.thumbnail
        if (thumbnail != null) Image(thumbnail.asImageBitmap(), null, Modifier.size(52.dp).clip(RoundedCornerShape(WebTheme.Radius.lg)), contentScale = ContentScale.Crop)
        else Icon(painterResource(if (content?.url != null) R.drawable.link else if (content?.files?.isNotEmpty() == true) R.drawable.description else R.drawable.notes), null, tint = Ink.secondary.now)
        content?.detail?.let { Text(it, Modifier.weight(1f).testTag("shared"), Ink.secondary.now, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium) }
    }
    val keyboard = KeyboardOptions(KeyboardCapitalization.Sentences)
    val field = Modifier.fillMaxWidth().padding(horizontal = 20.dp)
    OutlinedTextField(sharing.title, { sharing.title = it.take(255) }, field.testTag("title"), label = { Text("Title") }, maxLines = 3, keyboardOptions = keyboard)
    OutlinedTextField(sharing.note, { sharing.note = it }, field.testTag("note"), label = { Text("Note") }, maxLines = 8, keyboardOptions = keyboard)
    if (sharing.destinations.size > 1) Column {
        for ((at, place) in sharing.destinations.withIndex()) PickRow("place:$at", place.label, isSelected = place == sharing.destination) { sharing.destination = place }
    }
    Quiet(if (sharing.destination.isPhone) "Becomes a page the next time you open Lydie." else "Becomes a private page the next time you open Lydie.", Modifier.padding(horizontal = 20.dp))
    sharing.failure?.let { Text(it, Modifier.padding(horizontal = 20.dp).testTag("failure"), MaterialTheme.colorScheme.error) }
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), Arrangement.spacedBy(8.dp, Alignment.End), Alignment.CenterVertically) {
        TextButton(onCancel) { Text("Cancel") }
        if (content == null) Box(Modifier.padding(horizontal = 24.dp)) { CircularProgressIndicator(Modifier.size(24.dp).semantics { contentDescription = "Loading" }, strokeWidth = 2.dp) }
        else Button(onSave, Modifier.testTag("save"), enabled = sharing.canSave) { Text("Save") }
    }
}

private val SharedContent.detail
    get() = when {
        url != null -> runCatching { URI(url).host }.getOrNull() ?: url
        files.size > 1 -> "${files.size} files"
        else -> files.firstOrNull()?.name ?: text
    }
