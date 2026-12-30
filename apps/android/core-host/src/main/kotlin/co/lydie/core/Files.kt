package co.lydie.core

import java.io.File
import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.concurrent.Executors
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

// Where the app keeps things. The names are the core's (apps/ios/js/phone/native.ts).
class Folders(val documents: File, val library: File, val caches: File, val temporary: File, val shared: File?) {
    internal val paths = buildMap {
        put("documents", documents.path)
        put("library", library.path)
        put("caches", caches.path)
        put("temporary", temporary.path)
        shared?.let { put("shared", it.path) }
    }

    companion object {
        fun inside(root: File): Folders {
            val (documents, library, caches, temporary, shared) =
                listOf("Documents", "Library", "Caches", "tmp", "Shared").map { File(root, it).apply { mkdirs() } }
            return Folders(documents, library, caches, temporary, shared)
        }
    }
}

// The core's files, on a thread of their own. Paths are whole, and only inside the app's folders: a name from a server
// must not lead out of them.
internal class CoreFiles(folders: Folders, private val log: Log) {
    val queue = Executors.newSingleThreadExecutor { Thread(it, "Lydie files").apply { isDaemon = true } }
    private val roots = folders.paths.values.map { real(it) }

    // Without links, and the same whether the file is there yet or not.
    private fun real(path: String): Path {
        val whole = Path.of(path).toAbsolutePath().normalize()
        val there = generateSequence(whole) { it.parent }.first { Files.exists(it) }
        return there.toRealPath().resolve(there.relativize(whole)).normalize()
    }

    private fun inside(path: String): Path {
        val whole = real(path)
        if (roots.none { whole.startsWith(it) }) throw IOException("Not one of the app's files: $path")
        return whole
    }

    // What a person reads has no path in it: that is in the log.
    private fun <T> plainly(what: String, path: String, run: () -> T): T = try {
        run()
    } catch (error: Exception) {
        log("error", "$what $path: $error")
        val isFull = error is IOException && Regex("ENOSPC|No space left").containsMatchIn(error.message.orEmpty())
        throw CoreError(
            if (isFull) "This phone is out of space. Free some, and try again."
            else "Lydie could not use its storage on this phone. Close Lydie and open it again."
        )
    }

    fun read(path: String): ByteArray? = plainly("read", path) { inside(path).takeIf { Files.exists(it) }?.let { Files.readAllBytes(it) } }

    // Moved into place whole, and on the disk before that: a rename can outlive what it renames.
    fun write(path: String, data: ByteArray) = plainly("write", path) {
        val file = inside(path)
        Files.createDirectories(file.parent)
        val made = Files.createTempFile(file.parent, ".lydie", null)
        try {
            FileChannel.open(made, StandardOpenOption.WRITE).use { channel ->
                val bytes = java.nio.ByteBuffer.wrap(data)
                while (bytes.hasRemaining()) channel.write(bytes)
                channel.force(true)
            }
            Files.move(made, file, StandardCopyOption.ATOMIC_MOVE)
        } finally {
            Files.deleteIfExists(made)
        }
        Unit
    }

    // By name, with JSON both ways. Null: not one of these.
    fun answer(name: String, json: String): String? = if (name.startsWith("file.")) plainly(name, json) { answering(name, json) } else null

    private fun answering(name: String, json: String): String? {
        val asked = Json.parseToJsonElement(json).jsonObject
        fun file(key: String) = inside(asked[key]?.jsonPrimitive?.content ?: throw IOException("no $key"))
        return when (name) {
            "file.exists" -> Files.exists(file("path")).toString()
            "file.remove" -> {
                val target = file("path")
                if (Files.exists(target, LinkOption.NOFOLLOW_LINKS))
                    Files.walk(target).use { all -> all.sorted(Comparator.reverseOrder()).forEach { Files.delete(it) } }
                "null"
            }
            "file.move" -> {
                Files.move(file("path"), file("to"))
                "null"
            }
            "file.list" -> {
                val folder = file("path")
                if (!Files.exists(folder)) return "[]"
                buildJsonArray {
                    Files.newDirectoryStream(folder).use { all ->
                        for (each in all) addJsonObject {
                            put("name", each.fileName.toString())
                            put("isFolder", Files.isDirectory(each))
                            put("modifiedAt", Files.getLastModifiedTime(each).toMillis())
                        }
                    }
                }.toString()
            }
            // Android asks per app and not per file: the manifest keeps all of it out of backups.
            "file.excludeFromBackup" -> "null"
            else -> null
        }
    }
}
