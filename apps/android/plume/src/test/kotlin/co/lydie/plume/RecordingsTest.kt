package co.lydie.plume

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// The editor's recordings, as packages/plume/conformance/README.md says an adapter replays them, without a text view.
class RecordingsTest {
    // What the protocol says and `Model.kt` does not know is a failure here.
    private val strict = Json { explicitNulls = false }
    private var wordsComposed = 0
    private val hosts = HashMap<String, TimedHost>()

    @Test
    fun `every recording replays with the same results`() = replay("typed", composesWords = false)

    @Test
    fun `and with each word composed, as Android's keyboards type`() = replay("composed", composesWords = true)

    private fun replay(how: String, composesWords: Boolean) {
        val files = listOf("plume", "plume-lydie").flatMap { File(packages, "$it/conformance").listFiles { file -> file.extension == "json" }!!.sorted() }
        assertTrue(files.size > 300)
        var steps = 0
        val failed = files.mapNotNull { file ->
            val recording = Json.parseToJsonElement(file.readText()).jsonObject
            runCatching { steps += Replay(recording, composesWords).run() }.exceptionOrNull()?.let { "${file.name}: ${it.message ?: it}" }
        }
        hosts.values.forEach { it.close() }
        println("editor, $how: ${files.size - failed.size} of ${files.size} recordings, $steps steps" + if (composesWords) ", $wordsComposed words composed" else "")
        if (composesWords) assertTrue(wordsComposed > 500)
        assertEquals("", failed.joinToString("\n"))
    }

    private fun hostOf(recording: JsonObject): TimedHost {
        val schema = recording["schema"]!!.jsonPrimitive.content
        val tables = recording["preset"]?.jsonObject?.get("tables")?.jsonPrimitive?.content ?: "object"
        return hosts.getOrPut(if (schema == "standard") schema else "$schema-$tables") { TimedHost(if (schema == "standard") schema else "$schema-$tables") }
    }

    private inner class Replay(private val recording: JsonObject, private val composesWords: Boolean) {
        private val host = hostOf(recording)
        private val engine = PlumeEngine(host).apply { onFailure = { error("the engine failed: $it") } }
        private val view: ViewWithoutText
        // Keys as `k1`, `k2`, … in the order a view first holds them.
        private val ordinals = HashSet<String>()
        private val keys = HashMap<String, String>()
        // Later steps name a block that is as it was by its ordinal alone.
        private var expected = emptyMap<String, JsonObject>()

        init {
            val placeholder = recording["open"]?.jsonObject?.get("placeholder")?.jsonPrimitive?.content
            view = ViewWithoutText(engine, engine.open(recording["doc"].toString(), placeholder = placeholder, mac = true))
        }

        fun run(): Int {
            learn()
            compare("start", recording["start"]!!.jsonObject)
            val steps = recording["steps"]!!.jsonArray.map { it.jsonObject }
            steps.forEachIndexed { index, step ->
                view.requests.clear()
                perform(step)
                learn()
                compare("step ${index + 1} (${step["do"]!!.jsonPrimitive.content})", step["expect"]!!.jsonObject)
            }
            engine.close()
            return steps.size
        }

        private fun learn() {
            for (key in view.blocks.flatMap { block -> block.containers.map { it.key } + block.key }) if (ordinals.add(key)) keys["k${ordinals.size}"] = key
        }

        private fun key(ordinal: String) = checkNotNull(keys[ordinal]) { "no key for $ordinal" }

        // With ordinals made the engine's keys, but not in what the document or the app holds.
        private fun keyed(value: JsonElement, names: Set<String> = setOf("key", "block")): JsonElement = when (value) {
            is JsonObject -> JsonObject(value.mapValues { (name, inner) ->
                if (name in names && inner is JsonPrimitive && inner.isString) JsonPrimitive(key(inner.content))
                else if (name in setOf("attrs", "props", "payload", "args")) inner
                else keyed(inner, names)
            })
            is JsonArray -> JsonArray(value.map { keyed(it, names) })
            else -> value
        }
        private fun point(value: JsonElement?) = strict.decodeFromJsonElement(Point.serializer(), keyed(value!!))

        private fun perform(step: JsonObject) {
            fun text(name: String) = step[name]!!.jsonPrimitive.content
            when (text("do")) {
                "type" -> if (composesWords) typeWords(text("text")) else characters(text("text")).forEach { view.type(it) }
                "compose" -> compose(step)
                "wait" -> host.now += step["ms"]!!.jsonPrimitive.long
                "replace" -> view.replace(
                    text("text"), point(step["from"]), point(step["to"]),
                    selected = strict.decodeFromJsonElement(SelectionRange.serializer(), keyed(step["selection"]!!)),
                )
                "intent" -> {
                    val intent = step["intent"]!!.jsonObject
                    val isKey = intent["type"]!!.jsonPrimitive.content == "key"
                    repeat(step["times"]?.jsonPrimitive?.int ?: 1) { view.send(keyed(intent, if (isKey) setOf("block") else setOf("key", "block")).jsonObject) }
                }
                "remote" -> view.apply(engine.transact(step["steps"].toString(), step["undoable"]?.jsonPrimitive?.boolean ?: true))
                "decorate" -> view.apply(
                    step["find"]?.let { engine.find(it.jsonObject) } ?: engine.decorate(text("group"), keyed(step["decorations"]!!).toString()),
                )
                else -> error("a step ${text("do")}")
            }
        }

        private fun compose(step: JsonObject) {
            val texts = step["texts"]?.jsonArray
            if (texts == null) characters(step["text"]!!.jsonPrimitive.content).forEach { view.type(it, composing = true) }
            else for (text in texts.map { it.jsonPrimitive.content }) {
                val shown = view.last?.composing
                if (shown == null) view.type(text, composing = true)
                else view.replace(text, Point(shown.block, shown.from), Point(shown.block, shown.to), composing = true)
            }
            // A text the engine refused leaves no composition to end.
            if (step["open"]?.jsonPrimitive?.boolean != true && view.last!!.handled) view.send(JsonObject(mapOf("type" to JsonPrimitive("compositionEnd"))))
        }

        // Gboard and its like mark the word as it grows, and end that before the character after it.
        private fun typeWords(text: String) {
            fun end() {
                if (view.last?.composing == null) return
                wordsComposed++
                view.send(JsonObject(mapOf("type" to JsonPrimitive("compositionEnd"))))
            }
            for (character in characters(text)) {
                val shown = view.last?.composing
                if (!Character.isLetter(character.codePointAt(0))) {
                    end()
                    view.type(character)
                } else if (shown == null) view.type(character, composing = true)
                else {
                    val word = view.blocks.first { it.key == shown.block }.text.substring(shown.from, shown.to)
                    view.replace(word + character, Point(shown.block, shown.from), Point(shown.block, shown.to), composing = true)
                }
            }
            end()
        }

        private fun characters(text: String) = text.codePoints().toArray().map { String(Character.toChars(it)) }

        private fun same(place: String, want: Any?, have: Any?) = check(want == have) { "$place\n    want $want\n    have $have" }

        private fun compare(place: String, expect: JsonObject) {
            val blocks = expect["blocks"]!!.jsonArray.map { if (it is JsonObject) it else expected.getValue(it.jsonPrimitive.content) }
            expected = blocks.associateBy { it["key"]!!.jsonPrimitive.content }
            same("$place: blocks", blocks.size, view.blocks.size)
            blocks.forEachIndexed { index, block -> same("$place: block ${index + 1}", strict.decodeFromJsonElement(Block.serializer(), keyed(block)), view.blocks[index]) }
            same("$place: selection", expect.read("selection") { strict.decodeFromJsonElement(SelectionRange.serializer(), keyed(it)) }, view.selection)
            val last = view.last ?: return
            val format = strict.decodeFromJsonElement(FormatState.serializer(), expect["format"]!!)
            same("$place: format", format.marks to format.block, last.format.marks to last.format.block)
            if ("handled" !in expect) return
            same("$place: handled", expect["handled"]!!.jsonPrimitive.boolean, last.handled)
            same("$place: requests", expect["requests"]?.jsonArray?.toList().orEmpty(), view.requests)
            same("$place: composing", expect.read("composing") { strict.decodeFromJsonElement(Composing.serializer(), keyed(it)) }, last.composing)
            same("$place: ruled", expect["ruled"]?.jsonPrimitive?.contentOrNull, last.ruled)
            same("$place: find", expect.read("find") { strict.decodeFromJsonElement(FindStatus.serializer(), keyed(it)) }, last.find)
        }

        private fun <T> JsonObject.read(name: String, read: (JsonElement) -> T): T? = this[name]?.takeIf { it != JsonNull }?.let(read)
    }
}
