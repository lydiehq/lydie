package co.lydie.core

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// What the core assumes of its host, asked of this one (packages/runtime/AGENTS.md, "A new host").
class HostSuiteTest {
    // Hermes for Linux writes numbers without their format (lib/Platform/Intl/PlatformIntlICU.cpp, `NumberFormatDummy`).
    // Android's and macOS's do it.
    private val known = if (System.getProperty("os.name") == "Linux") setOf("Intl: writes numbers and days as English does") else emptySet()

    @Test
    fun `the globals behave as the core relies on`() = suite("bytecode") { withCore("host-suite", run = it) }

    @Test
    fun `and so they do for the source the bytecode is made of`() = suite("source") { withCore("host-suite", source, it) }

    private fun suite(of: String, inCore: (suspend (Core, File) -> String) -> String) {
        val answers = withSuiteServer { server -> inCore { core, _ -> core.call("hostSuite", """{"server":"$server"}""") } }
            .let { Json.parseToJsonElement(it).jsonArray.map { each -> each.jsonObject } }
        assertTrue(answers.isNotEmpty())
        fun words(answer: JsonObject, key: String) = answer[key]!!.jsonPrimitive.content
        val failed = answers.filter { it["detail"] != JsonNull }.associate { "${words(it, "global")}: ${words(it, "name")}" to words(it, "detail") }
        println("host suite, $of: ${answers.size - failed.size} of ${answers.size}")
        assertEquals("", failed.filterKeys { it !in known }.entries.joinToString("\n"))
        assertEquals(known, failed.keys)
    }
}
