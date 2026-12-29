package co.lydie.core

import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// The core as the app calls it. The same questions as the iPhone's Harness/SelfTest.swift.
class CoreTest {
    private suspend fun Core.open(file: File) = Json.parseToJsonElement(call("openLocal", """{"path":${JsonPrimitive(file.path)}}""")).jsonObject["workspaceId"]!!.jsonPrimitive.content
    private suspend fun refusal(run: suspend () -> Unit) = try {
        run()
        null
    } catch (error: CoreError) {
        error.message
    }

    @Test
    fun `text crosses both ways as it was, and a new page comes by itself`() = withCore("bench") { core, root ->
        val heard = CopyOnWriteArrayList<String>()
        core.listen("home", heard::add)
        val workspace = core.open(File(root, "Library/a.sqlite"))
        core.call("watchHome")
        val title = "Zürich \"東京\" 🦓 \\ \n\u2028 end"
        val asked = """{"operation":"doc.create","input":{"workspaceId":"$workspace","title":${JsonPrimitive(title)},"markdown":"# Héllo\n\nto [[Zürich]]"}}"""
        val page = Json.parseToJsonElement(core.call("execute", asked)).jsonObject
        assertEquals(title, page["title"]!!.jsonPrimitive.content)
        withTimeout(10_000) {
            while (heard.lastOrNull()?.let { Json.parseToJsonElement(it).jsonArray.singleOrNull()?.jsonObject?.get("title")?.jsonPrimitive?.content } != title) delay(5)
        }
    }

    @Test
    fun `half an emoji becomes a mark, and the letter after it stays`() = withCore("bench") { core, root ->
        val workspace = core.open(File(root, "Library/a.sqlite"))
        suspend fun execute(operation: String, input: String) = Json.parseToJsonElement(core.call("execute", """{"operation":"$operation","input":$input}""")).jsonObject
        val page = execute("doc.create", """{"workspaceId":"$workspace","title":"a\ud83db"}""")
        val kept = execute("doc.get", """{"id":${page["id"]}}""")["document"]!!.jsonObject
        assertEquals("a\uFFFDb", kept["title"]!!.jsonPrimitive.content)
    }

    @Test
    fun `a refused operation is an error and leaves nothing behind`() = withCore("bench") { core, root ->
        core.open(File(root, "Library/a.sqlite"))
        assertTrue(refusal { core.call("execute", """{"operation":"doc.delete","input":{"id":"nope"}}""") }!!.contains("UUID"))
        assertEquals("0", core.call("count"))
    }

    @Test
    fun `a database of a newer version is refused`() = withCore("bench") { core, root ->
        val file = File(root, "Library/later.sqlite")
        core.open(file)
        core.call("setSchemaVersion", """{"version":99}""")
        core.call("close")
        assertTrue(refusal { core.open(file) }!!.contains("99"))
    }

    @Test
    fun `an export is written through a stream, and bytes are decoded as the web does`() = withCore("bench") { core, root ->
        core.open(File(root, "Library/a.sqlite"))
        core.call("createPages", """{"count":200,"together":true}""")
        val exported = Json.parseToJsonElement(core.call("exportAll")).jsonObject
        assertEquals("[80,75,3,4]", exported["head"].toString())
        assertTrue(exported["bytes"]!!.jsonPrimitive.content.toInt() > 200 * 100)
        val decoding = Json.parseToJsonElement(core.call("decoding")).jsonObject
        assertEquals(emptySet<String>(), decoding.filterValues { !it.jsonPrimitive.boolean }.keys)
    }

    @Test
    fun `files are written, listed, moved and removed, and none outside the app's folders`() = withCore("bench") { core, root ->
        assertEquals("true", core.call("touch", """{"root":${JsonPrimitive(File(root, "Shared").path)}}"""))
        assertEquals(emptyList<String>(), File(root, "Shared/capture/queue").list()!!.toList())
        val outside = refusal { core.call("touch", """{"root":${JsonPrimitive(File(root, "Shared/../../elsewhere").path)}}""") }
        assertTrue(outside!!.startsWith("Lydie could not use its storage"))
    }

    @Test
    fun `a core that is stopped with work under way refuses what waits and what comes`() = runBlocking {
        val root = newFolder()
        repeat(20) { round ->
            val core = core("bench", root)
            core.open(File(root, "Library/$round.sqlite"))
            coroutineScope {
                val waits = async { refusal { core.call("slowQuery", """{"steps":300000}""") } }
                core.call("ping", "1")
                core.stop()
                assertEquals("The core has stopped", waits.await())
            }
            assertEquals("The core has stopped", refusal { core.call("ping") })
        }
        root.deleteRecursively()
        withTimeout(10_000) { while (Thread.getAllStackTraces().keys.any { it.name.startsWith("Lydie") }) delay(5) }
    }
}
