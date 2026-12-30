package co.lydie.plume

import co.lydie.core.Hermes
import java.io.File
import java.lang.management.ManagementFactory
import java.util.Locale
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

// ./gradlew :plume:keystroke: what one letter costs, typed here or elsewhere, by the page's length and the engine. The
// thread's processor time, since other work on the machine makes the clock's longer; the text both ways is in it, reading
// the answer into Kotlin's types is told apart.
fun main(arguments: Array<String>) {
    val pages = PlumeJson.parseToJsonElement(File(arguments[0]).readText()).jsonArray.map { it.jsonObject }
    val engines = buildMap<String, (Boolean) -> PlumeHost> {
        put("Hermes") { isShared -> if (isShared) ScriptHost(Hermes(), script("shared"), "PlumeHosted") else ScriptHost(Hermes(), script("lydie-grid")) }
        if (arguments.getOrNull(1) == "rust") put("Rust") { isShared -> RustHost(if (isShared) "hosted" else "lydie") }
    }
    arguments.getOrNull(2)?.let { return memory(engines.getValue(it), pages.last()) }
    println("%-9s %6s  %-34s %9s %9s %9s".format("engine", "blocks", "processor time, ms", "median", "p95", "worst"))
    repeat(ROUNDS) { for ((name, make) in engines) for (page in pages) Measured(name, page, make).run() }
}

// What a shared page of 5,000 blocks takes of the process, after another small one: the engine's own, and not a phone's.
private fun memory(make: (Boolean) -> PlumeHost, page: JsonObject) {
    fun resident(): Long {
        System.gc()
        val said = ProcessBuilder("ps", "-o", "rss=", "-p", ProcessHandle.current().pid().toString()).start().inputStream.bufferedReader().readText()
        return said.trim().toLong() / 1024
    }
    val before = resident()
    val host = make(true)
    host.call("openYjs", "{}")
    val loaded = resident()
    host.call("openYjs", """{"state":${page["state"]},"editable":true}""")
    println("memory, MB: the engine ${loaded - before}, a shared page of ${page["count"]} blocks ${resident() - loaded}")
}

private const val ROUNDS = 2
private const val WARMING = 60

private val threads = ManagementFactory.getThreadMXBean()
private inline fun <T> timed(into: MutableList<Double>, run: () -> T): T {
    val start = threads.currentThreadCpuTime
    return run().also { into += (threads.currentThreadCpuTime - start) / 1e6 }
}

private class Measured(private val engine: String, private val page: JsonObject, private val make: (Boolean) -> PlumeHost) {
    private val count = page["count"]!!.jsonPrimitive.int

    private fun say(what: String, all: List<Double>) {
        val sorted = all.sorted()
        println("%-9s %6d  %-34s %9.2f %9.2f %9.2f".format(Locale.ROOT, engine, count, what, sorted[sorted.size / 2], sorted[sorted.size * 95 / 100], sorted.last()))
    }

    fun run() {
        val loads = mutableListOf<Double>()
        val opens = mutableListOf<Double>()
        timed(loads) { make(false) }.use { host ->
            say("load the engine", loads)
            val answer = timed(opens) { host.call("open", """{"mac":false,"first":60,"doc":${page["doc"]}}""")!! }
            say("open, first 60 blocks", opens)
            type(host, answer, "a letter")
        }
        make(true).use { host ->
            opens.clear()
            val state = page["state"]!!.jsonPrimitive.content
            fun open(more: String) = timed(opens) { host.call("openYjs", """{"state":"$state","editable":true,"focused":true,"user":{"name":"Ann","color":"#000000"}$more}""")!! }
            host.call("close", idOf(open(""","first":60""")))
            say("open, shared, first 60 blocks", opens)
            opens.clear()
            val answer = open("")
            say("open, shared", opens)
            type(host, answer, "a letter, shared")
            val session = idOf(answer)
            val times = mutableListOf<Double>()
            for (update in page["letters"]!!.jsonArray) timed(times) { host.call("applyUpdates", session, "[$update]") }
            say("someone else's letter", times.drop(WARMING))
        }
    }

    private fun idOf(answer: String) = Regex("\"id\":(\\d+)").find(answer)!!.groupValues[1].toInt()

    private fun type(host: PlumeHost, opened: String, what: String) {
        val session = idOf(opened)
        val blocks = PlumeJson.decodeFromString(Snapshot.serializer(), host.call("snapshot", session)!!).blocks
        val block = blocks[blocks.size / 2].let { middle -> if (middle.type == "heading") blocks[blocks.size / 2 + 1] else middle }.key
        fun send(type: String, more: Map<String, Any>): String {
            val intent = buildJsonObject {
                put("type", type)
                for ((name, value) in more) when (value) {
                    is Int -> put(name, buildJsonObject { put("block", block); put("offset", value) })
                    is Boolean -> put(name, value)
                    else -> put(name, JsonPrimitive(value as String))
                }
            }.toString()
            return host.call("dispatch", session, intent)!!
        }
        send("select", mapOf("anchor" to 20, "head" to 20))
        val (engine, reading) = mutableListOf<Double>() to mutableListOf<Double>()
        repeat(220) { at ->
            val answer = timed(engine) { send("edit", mapOf("from" to 20 + at, "to" to 20 + at, "text" to "a", "applied" to true)) }
            val update = timed(reading) { PlumeJson.decodeFromString(Update.serializer(), answer) }
            check(update.handled && update.patches.isEmpty() && update.reset == null) { answer.take(300) }
        }
        say(what, engine.drop(WARMING))
        if (what == "a letter") say("  reading its answer", reading.drop(WARMING))
    }
}
