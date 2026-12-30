package co.lydie.core

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// What every operation does, over this host's SQLite (packages/runtime/conformance/README.md).
class ConformanceTest {
    @Test
    fun `the core's recordings replay`() {
        val folder = File(System.getProperty("lydie.repository"), "packages/runtime/conformance")
        val recordings = File(folder, "recordings").walk().filter { it.extension == "json" }.sorted().toList()
        assertTrue("No recordings in $folder", recordings.isNotEmpty())
        val failed = withCore("conformance") { core, _ ->
            recordings.mapNotNull { file ->
                val recording = file.readText()
                val seed = Json.parseToJsonElement(recording).jsonObject["seed"]?.jsonPrimitive?.contentOrNull
                val start = seed?.let { File(folder, "seeds/$it.json").readText() } ?: "null"
                val answer = runCatching { core.call("conform", """{"recording":$recording,"seed":$start}""") }.getOrElse { "$it" }
                if (answer == "null") null else "${file.name}: ${answer.take(400)}"
            }
        }
        println("core: ${recordings.size - failed.size} of ${recordings.size} recordings")
        assertEquals("", failed.joinToString("\n"))
    }
}
