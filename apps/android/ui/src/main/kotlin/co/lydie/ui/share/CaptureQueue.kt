package co.lydie.ui.share

import co.lydie.screens.ScreenJson
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// The files the core reads: capture-item.ts and capture-files.ts in packages/host/src have the other side, and the iPhone's share
// extension writes the same (Extensions/Share/CaptureQueue.swift).

@Serializable
data class Destination(val kind: String, val workspaceId: String? = null, val userId: String? = null, val name: String? = null) {
    val isPhone get() = kind == "local"
    val label get() = if (isPhone) "Notes on this phone" else name ?: "Lydie Cloud"

    // A renamed workspace is the same place.
    fun isSamePlace(other: Destination) = copy(name = null) == other.copy(name = null)
}

val PHONE = Destination("local")

@Serializable
data class CaptureFile(val id: String, val name: String, val type: String)

@Serializable
data class CaptureItem(
    val version: Int, val id: String, val createdAt: String, val title: String, val note: String, val url: String?, val text: String?, val files: List<CaptureFile>, val destination: Destination,
)

@Serializable
private data class Destinations(val current: Destination? = null, val destinations: List<Destination> = emptyList())

class TooLarge(name: String) : IOException("“$name” is over ${CaptureQueue.MOST_BYTES / 1_000_000} MB.")

// One item on its way into the queue: a folder the core does not look at until `commit` renames it. `shared`: `Folders.shared`.
class CaptureQueue(shared: File) {
    val id = UUID.randomUUID().toString()
    private val root = File(shared, "capture")
    private val staging = File(root, "queue/.new-${System.currentTimeMillis() / 1000}-$id")

    fun add(from: InputStream, name: String, type: String): CaptureFile {
        val file = CaptureFile(UUID.randomUUID().toString(), name, type)
        val to = fileOf(file).also { it.parentFile!!.mkdirs() }
        try {
            to.outputStream().use { out ->
                val buffer = ByteArray(64 shl 10)
                var all = 0L
                while (true) {
                    val count = from.read(buffer)
                    if (count < 0) break
                    all += count
                    if (all > MOST_BYTES) throw TooLarge(name)
                    out.write(buffer, 0, count)
                }
                out.fd.sync()
            }
        } catch (error: Exception) {
            to.delete()
            throw error
        }
        return file
    }
    fun fileOf(file: CaptureFile) = File(staging, file.id)

    fun commit(title: String, note: String, content: SharedContent, destination: Destination) {
        staging.mkdirs()
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS).toString()
        val item = CaptureItem(1, id, now, title.trim(), note.trim(), content.url, content.text, content.files, destination)
        File(staging, "item.json").outputStream().use {
            it.write(ScreenJson.encodeToString(item).toByteArray())
            it.fd.sync()
        }
        Files.move(staging.toPath(), File(root, "queue/$id").toPath(), StandardCopyOption.ATOMIC_MOVE)
        // Only which place is offered first next time.
        runCatching { lastUsed.writeText(ScreenJson.encodeToString(destination)) }
    }
    fun discard() {
        staging.deleteRecursively()
    }

    // The places the core wrote down, the one to offer first in front. Before its first start, this phone.
    fun destinations(): List<Destination> {
        val known = read<Destinations>(File(root, "destinations.json"))
        val all = known?.destinations.orEmpty().ifEmpty { return listOf(PHONE) }
        val first = listOfNotNull(read<Destination>(lastUsed), known?.current).firstNotNullOfOrNull { place -> all.firstOrNull(place::isSamePlace) } ?: all[0]
        return listOf(first) + (all - first)
    }

    private val lastUsed = File(root, "last-used.json")
    private inline fun <reified T> read(file: File): T? = runCatching { ScreenJson.decodeFromString<T>(file.readText()) }.getOrNull()

    companion object {
        // The core reads a file into memory to store it.
        const val MOST_BYTES = 50_000_000
    }
}
