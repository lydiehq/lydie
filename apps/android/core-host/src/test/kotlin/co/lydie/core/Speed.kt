package co.lydie.core

import java.io.File
import kotlin.system.exitProcess
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// ./gradlew :core-host:speed: how long this host takes from nothing to a first answer, as the iPhone's
// Harness/SelfTest.swift measures it, and then the core's own measures (packages/host/AGENTS.md, "On a phone").
fun main(): Unit = runBlocking {
    val root = newFolder()
    val pages = Path(File(root, "Library/pages.sqlite"))
    say("new database to its first query", ms {
        val core = core("bench", root)
        core.call("openLocal", pages.json)
        core.call("listHome", "{}")
        core.stop()
    })

    val seeding = core("bench", root)
    seeding.call("openLocal", pages.json)
    say("import of 7,000 pages", ms { seeding.call("seed", """{"notes":5000,"dbRows":2000}""") })
    say("a call and its answer", median(2_000) { seeding.call("ping", "1") })
    say("one level of Home", median(50) { seeding.call("listHome", "{}") })
    say("1,000 pages, each its own transaction", ms { seeding.call("createPages", """{"count":1000,"together":false}""") })
    seeding.call("close")
    seeding.stop()

    val starts = List(12) {
        lateinit var core: Core
        var opened = 0.0
        var loaded = 0.0
        val whole = ms {
            loaded = ms { core = core("bench", root); core.call("ping") }
            opened = ms { core.call("openLocal", pages.json) }
            core.call("listHome", "{}")
        }
        core.call("close")
        core.stop()
        Triple(whole, loaded, opened)
    }
    say("start, 7,000 pages: first in the process", starts.first().first)
    say("start, 7,000 pages: median", starts.drop(4).map { it.first }.sorted()[4])
    say("  of which the scripts", starts.drop(4).map { it.second }.sorted()[4])
    say("  of which the database", starts.drop(4).map { it.third }.sorted()[4])
    val shipped = List(12) {
        ms {
            val core = core("core", root)
            // Refused by a core that has loaded.
            try { core.call("nothing") } catch (_: CoreError) {}
            core.stop()
        }
    }
    say("the shipped script alone: median", shipped.drop(4).sorted()[4])

    walk(root)
    root.deleteRecursively()
    exitProcess(0)
}

private class Path(file: File) { val json = """{"path":${JsonPrimitive(file.path)}}""" }

private suspend fun walk(root: File) {
    val made = File(System.getProperty("user.home"), "Library/Caches/lydie-speed").listFiles { file -> file.name.matches(Regex("daily-.*\\.sqlite")) }
        ?.maxByOrNull { it.lastModified() }
        ?: return println("no workspace to measure on: bun --filter=@lydie/host run speed makes it")
    val core = core("speed", root)
    core.provide("file.copy") { json ->
        val asked = Json.parseToJsonElement(json).jsonObject.mapValues { File(it.value.jsonPrimitive.content) }
        // The copy is in what "open" measures: a clone where the disk can, as the iPhone's, and Java makes none.
        val clone = if (System.getProperty("os.name").startsWith("Mac")) "-c" else "--reflink=auto"
        check(ProcessBuilder("cp", clone, asked["path"]!!.path, asked["to"]!!.path).inheritIO().start().waitFor() == 0)
        "null"
    }
    val seeded = File(made.path.removeSuffix("sqlite") + "json").readText()
    val summary = core.call("speed", """{"path":${JsonPrimitive(made.path)},"seeded":$seeded,"only":"","samples":3}""")
    core.stop()
    System.getProperty("lydie.speed")?.let { File(it).writeText(summary) }
    Json.parseToJsonElement(summary).jsonObject.forEach { (name, result) -> say(name, result.jsonObject["ms"]!!.jsonPrimitive.double) }
}

private inline fun ms(run: () -> Unit): Double {
    val start = System.nanoTime()
    run()
    return (System.nanoTime() - start) / 1e6
}
private suspend fun median(count: Int, run: suspend () -> Unit) = List(count) { ms { run() } }.sorted()[count / 2]
private fun say(what: String, ms: Double) = println("%-70s %9.2f ms".format(java.util.Locale.ROOT, what, ms))
