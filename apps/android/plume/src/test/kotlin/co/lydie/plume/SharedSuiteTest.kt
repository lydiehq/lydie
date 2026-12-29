package co.lydie.plume

import java.io.File
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test

// plume-yjs's own suite for shared pages, held to the engine as Kotlin calls it: js/shared-suite.ts runs it in Bun, with this
// file's `main` answering for the host.
class SharedSuiteTest {
    @Test
    fun `plume-yjs's suite passes on this host`() {
        val java = File(System.getProperty("java.home"), "bin/java").path
        val properties = listOf("java.library.path", "plume.engines", "plume.packages").map { "-D$it=${System.getProperty(it)}" }
        val command = listOf(java) + properties + listOf("-cp", System.getProperty("plume.classpath"), "co.lydie.plume.SharedSuiteTestKt")
        val run = ProcessBuilder("bun", "test", "--timeout", "120000", "-t", "^(?!.*$WITHOUT).*$", "./shared-suite.ts")
            .directory(File(packages, "../apps/android/plume/js"))
            .redirectErrorStream(true)
        run.environment()["PLUME_HOST"] = JsonArray(command.map(::JsonPrimitive)).toString()
        val process = run.start()
        val said = process.inputStream.bufferedReader().readText()
        val status = process.waitFor()
        fun count(of: String) = Regex("(?m)^ *(\\d+) $of").find(said)?.groupValues?.get(1)?.toInt() ?: 0
        println("shared pages: ${count("pass")} passed, ${count("fail")} failed")
        assertEquals(said.takeLast(6_000), 0, status)
        assertEquals("tests left out", 1, count("filtered out") + count("skip"))
        assert(count("pass") >= LEAST)
    }

    private companion object {
        const val LEAST = 97
        // It changes the JavaScript binding's own method under the host, which is in another process here.
        const val WITHOUT = "a page that reading it changes opens read-only, as the check says"
    }
}

// One call a line: { method, arguments, now }, answered by { answer } or { error }.
fun main() {
    val host = TimedHost("shared-standard", "PlumeHosted")
    val out = System.out.buffered()
    for (line in System.`in`.bufferedReader().lineSequence()) {
        val asked = PlumeJson.parseToJsonElement(line).jsonObject
        host.now = asked["now"]!!.jsonPrimitive.long
        val arguments = asked["arguments"]!!.jsonArray.map { valueOf(it.jsonPrimitive) }
        val answer = try {
            JsonObject(mapOf("answer" to JsonPrimitive(host.call(asked["method"]!!.jsonPrimitive.content, *arguments.toTypedArray()))))
        } catch (error: PlumeError) {
            JsonObject(mapOf("error" to JsonPrimitive(error.message)))
        }
        out.write("$answer\n".toByteArray())
        out.flush()
    }
}

private fun valueOf(json: JsonPrimitive): Any? =
    if (json == JsonNull) null else if (json.isString) json.content else json.content.toDoubleOrNull() ?: json.content.toBoolean()
