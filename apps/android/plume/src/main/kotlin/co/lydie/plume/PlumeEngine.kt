package co.lydie.plume

import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// One page in the engine, as the iPhone's Engine.swift has it: every call answers at once, on the thread of the view.
//
// A shared page is a replica of its Yjs document: every answer also carries what the others must hear. The answer to a call
// the app made is given to the app; of what the view does itself `onShared` tells, at once and in order.
class PlumeEngine(private val host: PlumeHost) {
    private var session = 0
    var rev = 0
        private set
    var isShared = false
        private set
    // Without a document the view's calls change nothing.
    var isOpen = false
        private set
    // A shared page can stop taking edits with any answer.
    var takesEdits = false
        private set
    var onShared: ((SharedOutput) -> Unit)? = null
    // What the engine threw, or answered that nobody can read. An app must not end for it: the view is given an update that
    // changes nothing, and its next intent finds out whether the two are still in step.
    var onFailure: ((String) -> Unit)? = null
    private var lock: Pair<String?, String?>? = null

    // `doc` is the document as ProseMirror JSON, passed on unread. `first`: about so many blocks, and `more` gives the rest.
    // `editable = false`: to be read, and what is asked of it changes the view alone.
    fun open(doc: String?, first: Int? = null, placeholder: String? = null, mac: Boolean = false, editable: Boolean = true): Snapshot {
        isShared = false
        val options = buildJsonObject {
            put("mac", mac)
            if (!editable) put("editable", false)
            first?.let { put("first", it) }
            placeholder?.let { put("placeholder", it) }
        }.toString()
        val answer = answer("open", if (doc == null) options else "${options.dropLast(1)},\"doc\":$doc}")
        return opened(answer ?: JsonObject(emptyMap()), editable)
    }

    // `config`: { state, user: { name, color }, editable, focused }.
    fun openShared(config: JsonObject): Pair<Snapshot, SharedOutput> {
        if (isShared) closeShared()
        isOpen = false
        val answer = asked("openYjs", config.toString())
        isShared = true
        return opened(answer) to outputOf(answer)
    }

    private fun opened(answer: JsonObject, editable: Boolean = true): Snapshot {
        val snapshot = PlumeJson.decodeFromJsonElement(Snapshot.serializer(), answer)
        session = snapshot.id
        isOpen = snapshot.id != 0
        if (!isShared) takesEdits = isOpen && editable
        rev = snapshot.rev
        return snapshot
    }

    fun close() {
        if (isShared) closeShared() else if (isOpen) host.call("close", session)
        isOpen = false
        takesEdits = false
    }

    // What the person does. The revision goes with it.
    fun dispatch(intent: JsonObject): Update = update("dispatch", JsonObject(intent + ("rev" to JsonPrimitive(rev))).toString())

    // The next blocks of a page opened with `first`; all of them without a count.
    fun more(count: Int? = null): Update = if (count == null) update("more") else update("more", count)

    // { query }, { step: 1 | -1 } or { close: true, select? }.
    fun find(request: JsonObject): Update = update("find", request.toString())

    // ProseMirror steps made elsewhere. `undoable`: whether this person's undo takes them back.
    fun transact(steps: String, undoable: Boolean = true): Update =
        if (undoable) update("transact", steps) else update("transact", steps, """{"undoable":false}""")

    fun decorate(group: String, decorations: String): Update = update("decorate", group, decorations)

    fun snapshot(): Snapshot {
        val answer = if (isOpen) answer("snapshot", session) else null
        val snapshot = answer?.let { read(Snapshot.serializer(), it) } ?: return Snapshot(rev = rev)
        rev = snapshot.rev
        return snapshot
    }

    // The top-level nodes that changed since the last call. Each call starts the next from here, so only the save may ask.
    fun changes(): String? = text("changes", session)
    fun document(): String? = text("document", session)
    // { text, fragment, html? } of the selection.
    fun copy(): String? = text("copy", session, "")
    // The passage in a range, by default the selection, as a comment keeps it.
    fun quote(range: SelectionRange? = null): String? =
        if (range == null) text("quote", session) else text("quote", session, PlumeJson.encodeToString(SelectionRange.serializer(), range))

    // Shared pages. These throw, since the app has to know.

    fun applyUpdates(updates: List<String>): Pair<Update, SharedOutput> =
        shared("applyUpdates", PlumeJson.encodeToString(ListSerializer(kotlinx.serialization.serializer<String>()), updates))
    fun applyAwareness(update: String) = shared("applyAwareness", update)
    fun tick() = shared("tick")

    private fun shared(method: String, vararg arguments: Any?): Pair<Update, SharedOutput> {
        if (!isShared) throw PlumeError("No shared page is open")
        val answer = asked(method, session, *arguments)
        val update = PlumeJson.decodeFromJsonElement(Update.serializer(), answer)
        rev = update.rev
        return update to outputOf(answer)
    }

    // Others see this person's caret only while they edit.
    fun setFocused(isFocused: Boolean): Update? = if (isShared) update("setFocused", isFocused) else null

    fun stateVector(): String = host.call("stateVector", session).orEmpty()
    // What a replica with this state vector lacks.
    fun state(vector: String): String = host.call("state", session, vector).orEmpty()

    // The last answer tells the others that this person left.
    fun closeShared(): SharedOutput {
        if (!isShared) throw PlumeError("No shared page is open")
        val output = outputOf(asked("close", session))
        isShared = false
        isOpen = false
        takesEdits = false
        return output
    }

    // Answers

    private fun asked(method: String, vararg arguments: Any?): JsonObject {
        val text = host.call(method, *arguments) ?: throw PlumeError("$method answered nothing")
        return PlumeJson.parseToJsonElement(text) as? JsonObject ?: throw PlumeError("$method answered ${text.take(100)}")
    }

    private fun answer(method: String, vararg arguments: Any?): JsonObject? = try {
        asked(method, *arguments)
    } catch (error: PlumeError) {
        failed(error)
    } catch (error: SerializationException) {
        failed(error)
    }

    private fun <T> read(type: DeserializationStrategy<T>, answer: JsonElement): T? = try {
        PlumeJson.decodeFromJsonElement(type, answer)
    } catch (error: SerializationException) {
        failed(error)
    }

    private fun failed(error: Exception): Nothing? {
        onFailure?.invoke(error.message ?: error.toString())
        return null
    }

    private fun update(method: String, vararg arguments: Any?): Update {
        val nothing = Update(rev)
        if (!isOpen) return nothing
        val answer = answer(method, session, *arguments) ?: return nothing
        val update = read(Update.serializer(), answer) ?: return nothing
        rev = update.rev
        if (isShared) {
            val before = lock to takesEdits
            val output = outputOf(answer)
            if (before != lock to takesEdits || output.yjs.isNotEmpty() || output.awareness.isNotEmpty()) onShared?.invoke(output)
        }
        return update
    }

    private fun outputOf(answer: JsonObject): SharedOutput {
        val output = PlumeJson.decodeFromJsonElement(SharedOutput.serializer(), answer)
        takesEdits = output.editable
        lock = output.code to output.reason
        return output
    }

    private fun text(method: String, vararg arguments: Any?): String? = if (!isOpen) null else try {
        host.call(method, *arguments)?.takeIf { it != "null" }
    } catch (error: PlumeError) {
        failed(error)
    }
}
