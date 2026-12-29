package co.lydie.ui.shell

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import co.lydie.core.Core
import co.lydie.core.CoreError
import co.lydie.plume.Block
import co.lydie.plume.PlumeEngine
import co.lydie.plume.PlumeHost
import co.lydie.plume.SharedOutput
import co.lydie.plume.Update
import co.lydie.plume.applied
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.ScreenJson
import co.lydie.ui.screens.page.text.Part
import co.lydie.ui.screens.page.text.partsOf
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

// What the core says of a page's text (apps/ios/js/phone/texts.ts).
@Serializable
data class TextState(
    // There is a text to show. Until then an empty document may only mean that it has not arrived.
    val shown: Boolean = false,
    val isLoading: Boolean = true,
    val line: String? = null,
    val canRetry: Boolean = false,
    val pages: List<Inside> = emptyList(),
    val menus: List<LydieRowMenu> = emptyList(),
    // How many are open.
    val comments: Int = 0,
    val canComment: Boolean = false,
) {
    @Serializable
    data class Inside(val id: String, val title: String, val icon: String? = null, val collection: Boolean = false, val menu: String? = null)
}

// Where a link leads (`LinkGoes` in packages/host/src/editor/link.ts).
@Serializable
data class LinkGoes(val kind: String, val url: String? = null, val id: String? = null)

// The texts of the pages that are open, to be read. The engine is on a thread of its own: nobody types, so nothing waits for
// its answer, and a long page would hold the main thread for tenths of a second.
class PageTexts(private val core: Core, private val engine: (isHosted: Boolean) -> PlumeHost) {
    private val open = ConcurrentHashMap<Int, PageText>()
    private var last = 0
    private val hosts = HashMap<Boolean, PlumeHost>()
    internal val reader = Executors.newSingleThreadExecutor { Thread(null, it, "Lydie reader", 8L shl 20).apply { isDaemon = true } }.asCoroutineDispatcher()

    init {
        for (name in listOf("load", "flush", "document", "close", "yjs", "embed", "comments")) core.provide("text.$name") { json ->
            val input = ScreenJson.parseToJsonElement(json).jsonObject
            val text = open[input.getValue("text").jsonPrimitive.int] ?: throw CoreError("no page's text is open under this number")
            withContext(reader) { text.answer(name, input) }.toString()
        }
    }

    // One for all pages of a kind, each a session in it.
    internal fun host(isHosted: Boolean) = hosts.getOrPut(isHosted) { engine(isHosted) }

    fun open(page: String, isHosted: Boolean): PageText {
        val text = PageText(page, ++last, isHosted, core, this)
        open[text.number] = text
        text.start()
        return text
    }
    internal fun forget(text: PageText) {
        open -= text.number
    }
}

// The text of one open page. The core holds it by its number until it is told that the page has gone.
//
// Of a hosted page this is the relay's replica (packages/sync/src/pages/relay.ts), whatever the person may do with the page
// elsewhere: it is opened to be read, answers that it cannot be edited, and has nothing to give.
class PageText internal constructor(val page: String, internal val number: Int, private val isHosted: Boolean, private val core: Core, private val texts: PageTexts) : AutoCloseable {
    var state by mutableStateOf(TextState())
        private set
    var parts by mutableStateOf<List<Part>>(emptyList())
        private set
    private val main = Handler(Looper.getMainLooper())

    // On the reader's thread.
    private var engine: PlumeEngine? = null
    private var replica = 0
    private var blocks: List<Block> = emptyList()
    // The commented passages as the core knows them, and those that are not in the text.
    private var comments = "[]"
    private var unplaced: List<String>? = null

    internal fun start() {
        core.listen("text $number") { json ->
            val next = ScreenJson.decodeFromString(TextState.serializer(), json)
            main.post { state = next }
        }
        send("openText") { put("page", page) }
    }

    fun retry() = send("retryText")

    // Opens or closes what is folded, in this view alone.
    fun fold(key: String, event: String) {
        CoroutineScope(texts.reader).launch {
            val engine = engine ?: return@launch
            take(engine, engine.dispatch(buildJsonObject {
                put("type", "event")
                put("key", key)
                put("name", event)
            }))
        }
    }

    // Null: it could not be asked.
    fun follow(type: String, attrs: JsonObject, then: (LinkGoes?) -> Unit) {
        val asked = buildJsonObject {
            put("text", number)
            put("type", type)
            put("attrs", attrs)
        }
        CoroutineScope(Dispatchers.Main).launch {
            then(runCatching { ScreenJson.decodeFromString(LinkGoes.serializer(), core.call("followLink", asked.toString())) }.getOrNull())
        }
    }

    // Its screen has gone. The core asks to close it once it is done with it.
    override fun close() = send("leaveText") { put("how", "removed") }

    private fun send(name: String, more: JsonObjectBuilder.() -> Unit = {}) = core.send(
        name,
        buildJsonObject {
            put("text", number)
            more()
        }.toString(),
    )

    // The core's questions (`LocalView` and `Replica`), on the reader's thread.
    internal fun answer(name: String, input: JsonObject): JsonElement = when (name) {
        "load" -> {
            load(input.getValue("json").jsonPrimitive.contentOrNull)
            buildJsonObject {
                put("loaded", true)
                put("changes", JsonNull)
            }
        }
        "yjs" -> shared(input.getValue("call").jsonPrimitive.content, input.getValue("replica").jsonPrimitive.int, input)
        "close" -> {
            engine?.close()
            engine = null
            core.listen("text $number", null)
            texts.forget(this)
            JsonNull
        }
        "embed" -> JsonPrimitive(false)
        "comments" -> {
            comments = input.getValue("decorations").toString()
            placeComments()
            JsonNull
        }
        // "flush" and "document": nothing was typed.
        else -> JsonNull
    }

    private fun newEngine() = PlumeEngine(texts.host(isHosted)).also {
        engine?.close()
        engine = it
    }

    private fun load(json: String?) {
        val engine = newEngine()
        // One that is read already comes whole: a shorter one for a moment would lose the place in it.
        val snapshot = engine.open(json, first = FIRST.takeIf { blocks.isEmpty() }, editable = false)
        if (!engine.isOpen) throw CoreError("This page's text could not be read")
        show(snapshot.blocks)
        if (snapshot.more) CoroutineScope(texts.reader).launch { if (this@PageText.engine === engine) take(engine, engine.more()) }
    }

    private fun shared(call: String, number: Int, input: JsonObject): JsonElement {
        if (call == "open") {
            val engine = newEngine()
            replica = number
            val config = JsonObject(input.getValue("config").jsonObject + ("editable" to JsonPrimitive(false)))
            val (snapshot, output) = engine.openShared(config)
            show(snapshot.blocks)
            unplaced = null
            placeComments()
            return said(output)
        }
        val engine = engine.takeIf { replica == number && it?.isShared == true } ?: throw CoreError("no replica $number is open")
        fun took(answer: Pair<Update, SharedOutput>): JsonElement {
            take(engine, answer.first)
            return said(answer.second)
        }
        return when (call) {
            "applyUpdates" -> took(engine.applyUpdates(input.getValue("updates").jsonArray.map { it.jsonPrimitive.content })).also {
                // The text of one may just have come.
                if (!unplaced.isNullOrEmpty()) placeComments()
            }
            "applyAwareness" -> took(engine.applyAwareness(input.getValue("update").jsonPrimitive.content))
            "tick" -> took(engine.tick())
            "stateVector" -> JsonPrimitive(engine.stateVector())
            // Asked of one that can be edited, which this never is.
            "state" -> JsonPrimitive(NO_UPDATE)
            else -> said(engine.closeShared())
        }
    }

    // Marks the commented passages, once there is a text to find them in, and tells the core which are gone.
    private fun placeComments() {
        val engine = engine?.takeIf { it.isShared } ?: return
        val update = engine.decorate("comments", comments)
        take(engine, update)
        val missing = update.unplaced.orEmpty()
        if (missing == unplaced) return
        unplaced = missing
        send("textUnplaced") { put("threads", JsonArray(missing.map(::JsonPrimitive))) }
    }

    // Reading a page can change the engine's copy of it, and that must not reach anybody.
    private fun said(output: SharedOutput) = buildJsonObject {
        put("yjs", JsonArray(emptyList()))
        put("awareness", JsonArray(emptyList()))
        put("editable", false)
        put("reason", output.reason)
        put("code", output.code)
        put("gap", output.gap)
    }

    private fun take(engine: PlumeEngine, update: Update) = show(runCatching { blocks.applied(update) }.getOrElse { engine.snapshot().blocks })

    private fun show(next: List<Block>) {
        if (next === blocks) return
        blocks = next
        val made = partsOf(next)
        main.post { parts = made }
    }

    private companion object {
        // More than a screen has.
        const val FIRST = 60

        // Yjs's update that says nothing.
        const val NO_UPDATE = "AAA="
    }
}
