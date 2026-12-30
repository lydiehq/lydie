package co.lydie.ui

import co.lydie.core.core
import co.lydie.core.newFolder
import co.lydie.screens.ScreenJson
import co.lydie.screens.ScreenPatch
import co.lydie.screens.apply
import co.lydie.ui.shell.Connection
import co.lydie.ui.shell.ScreenSource
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import kotlinx.coroutines.delay
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private val repository = File(System.getProperty("lydie.repository"))
private val recordings = File(repository, "packages/contract/generated/screens/recordings")

fun recordingsOf(vararg screens: String) = recordings.list()!!.map { it.removeSuffix(".json") }.filter { it.substringBefore("-") in screens }.sorted()
fun recording(name: String) = ScreenJson.parseToJsonElement(File(recordings, "$name.json").readText()).jsonObject

val JsonElement.type get() = (this as? JsonObject)?.get("type")?.jsonPrimitive?.contentOrNull

// Null and left out are the same.
val JsonElement.bare: JsonElement
    get() = when (this) {
        is JsonObject -> JsonObject(filterValues { it != JsonNull }.mapValues { it.value.bare })
        is JsonArray -> JsonArray(map { it.bare })
        else -> this
    }

// Plays one recording of the contract: the store, its seed and its gates are the harness's own, in the core; the screen
// is the real one. As the iPhone's Harness/Replay.swift, but in the process of the test.
class Replay(private val recording: JsonObject) : ScreenSource {
    override val isRecording = true
    val screen = recording.getValue("screen").jsonPrimitive.content
    val steps = recording["steps"]?.jsonArray.orEmpty().map { it.jsonObject }

    private val root = newFolder()
    private val core = core("replay", root)
    private var expected = recording["start"]?.jsonObject?.get("state") ?: JsonNull
    private var receive: ((String) -> Unit)? = null
    private var settle: suspend () -> Unit = {}
    private val said = LinkedBlockingQueue<JsonElement>()
    private val effects = LinkedBlockingQueue<JsonElement>()

    // Only the recording's own: a row's menu or a sheet over it has nobody to talk to.
    override fun connect(name: String, open: JsonElement, receive: (String) -> Unit): Connection {
        if (name != screen || this.receive != null) return Connection(send = {}, close = {})
        this.receive = receive
        return Connection(
            send = { message ->
                ScreenJson.parseToJsonElement(message).jsonObject["action"]?.let { said += it.bare }
                core.send("replayTell", """{"message":${JsonPrimitive(message)}}""")
            },
            close = {},
        )
    }
    override fun opened(name: String, settle: suspend () -> Unit) {
        if (name == screen) this.settle = settle
    }

    suspend fun start() {
        val receive = checkNotNull(receive) { "The screen $screen was not opened" }
        core.listen("screen 0") { text ->
            ScreenJson.parseToJsonElement(text).jsonObject.let { if (it.type == "effect") effects += it.getValue("effect").bare }
            receive(text)
        }
        core.call("replayOpen", JsonObject(mapOf("script" to JsonObject(recording - "steps" - "start"))).toString())
    }

    class Answer(val state: JsonElement, val wrong: List<String>)

    // The step is done here, or was done on the screen (`did`, with the Effects of getting there besides the step's own).
    // `isOwn`: what the screen said is its own, as which rows are near it.
    suspend fun ask(step: Int, did: List<String>?, isOwn: Boolean = false): Answer {
        val wrong = mutableListOf<String>()
        val now = steps.getOrNull(step)
        val wanted = now?.get("action")?.bare
        if (did != null && wanted != null && !isOwn && !hears(wanted)) {
            wrong += "the screen did not say $wanted"
            act(now)
        }
        if (did == null && now != null) act(now)
        val state = ScreenJson.parseToJsonElement(core.call("replayQuiet", "{}"))
        settle()
        val expect = now?.get("expect")?.jsonObject ?: recording["start"]?.jsonObject
        now?.let { expected = expected.apply(ScreenJson.decodeFromJsonElement(ListSerializer(ScreenPatch.serializer()), expect!!.getValue("patches"))) }
        compare(expected.bare, state.bare, emptyList(), wrong)
        val recorded = expect?.get("effects")?.jsonArray?.map { it.bare }.orEmpty()
        val besides = did.orEmpty() + "preparePage"
        val heard = generateSequence { effects.poll() }.toList().filter { it in recorded || it.type !in besides }
        if (heard != recorded) wrong += "effects: want $recorded have $heard"
        said.clear()
        return Answer(state, wrong)
    }

    // The core's State now: a screen can have said more since, as which rows it shows of a list that has become short.
    suspend fun now(): JsonElement = ScreenJson.parseToJsonElement(core.call("replayQuiet", "{}")).also { settle() }

    // Against the recording. A long list has the rows near its own screen, so there only those in both.
    private fun compare(want: JsonElement?, have: JsonElement?, path: List<String>, wrong: MutableList<String>) {
        if (want == have) return
        val isRows = path == listOf("body", "rows") && want is JsonArray && have is JsonArray
        when {
            want is JsonObject && have is JsonObject -> for (key in (want.keys + have.keys).sorted()) compare(want[key], have[key], path + key, wrong)
            // Of a list that has become short: the real one has read what it shows by now.
            isRows && (want as JsonArray).isEmpty() -> Unit
            isRows && maxOf((want as JsonArray).size, (have as JsonArray).size) >= 50 -> {
                val known = have.associateBy { it.jsonObject["id"] }
                for (row in want) known[row.jsonObject["id"]]?.let { compare(row, it, path + "row", wrong) }
            }
            else -> wrong += "${path.joinToString("/")}: want ${want.toString().take(300)} have ${have.toString().take(300)}"
        }
    }

    private suspend fun hears(wanted: JsonElement): Boolean {
        repeat(200) {
            if (wanted in said) return true
            delay(10)
        }
        return false
    }
    suspend fun act(step: JsonObject) = core.call("replayAct", JsonObject(mapOf("step" to JsonObject(step - "expect"))).toString())

    suspend fun stop() {
        core.stop()
        root.deleteRecursively()
    }
}
