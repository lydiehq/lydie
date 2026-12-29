package co.lydie.plume

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

// What an adapter does, without a text view: it changes text itself the way a native view would, and applies the engine's
// patches. It fails where a patch does not fit what it holds, which is what a real view would get wrong on screen.
class ViewWithoutText(private val engine: PlumeEngine, snapshot: Snapshot) {
    var blocks = snapshot.blocks
        private set
    var selection = snapshot.selection
        private set
    var last: Update? = null
        private set
    val requests = mutableListOf<JsonObject>()
    // Where it just deleted text itself, and the marks text typed there gets.
    private var carried: Pair<Point, List<MarkValue>>? = null

    private fun index(key: String) = blocks.indexOfFirst { it.key == key }.also { check(it >= 0) { "the view has no block $key" } }
    private fun json(point: Point) = PlumeJson.encodeToJsonElement(Point.serializer(), point)

    fun send(intent: JsonObject) {
        val head = selection?.head?.let(::json)
        val stays = head != null && intent["type"]?.jsonPrimitive?.content == "select" && intent["anchor"] == head && intent["head"] == head
        if (!stays) carried = null
        apply(engine.dispatch(intent))
    }

    // The text between two points of a block, changed by the view first. `selected`: where its caret is then, when that is
    // not the end of the text.
    fun replace(text: String, from: Point, to: Point, composing: Boolean = false, selected: SelectionRange? = null) {
        val index = index(from.block)
        val block = blocks[index]
        val marks = carried?.takeIf { it.first == from && from == to }?.second
        blocks = blocks.toMutableList().also { it[index] = block.edited(from.offset, to.offset, text, marks) }
        val deleted = if (text.isEmpty() && to.offset > from.offset) from to block.marksAt(from.offset) else null
        send(edit(text, from, to, isApplied = true, composing) {
            selected?.let { put("selection", PlumeJson.encodeToJsonElement(SelectionRange.serializer(), it)) }
        })
        carried = deleted
    }

    // Typed text: inside one text block the view changes its own text and reports it, otherwise it asks.
    fun type(text: String, composing: Boolean = false) {
        val (anchor, head, blocksSelected, cellsSelected) = checkNotNull(selection) { "nothing is selected" }
        val isText = blocks[index(head.block)].kind == Block.Kind.Text
        if (anchor.block == head.block && isText && !blocksSelected && !cellsSelected) {
            val (from, to) = listOf(anchor, head).sortedBy { it.offset }
            replace(text, from, to, composing)
        } else send(edit(text, anchor, head, isApplied = false, composing))
    }

    private fun edit(text: String, from: Point, to: Point, isApplied: Boolean, composing: Boolean, more: JsonObjectBuilder.() -> Unit = {}) = buildJsonObject {
        put("type", "edit")
        put("from", json(from))
        put("to", json(to))
        put("text", text)
        put("applied", isApplied)
        put("composing", composing)
        more()
    }

    fun apply(update: Update) {
        last = update
        requests += update.requests
        selection = update.selection
        val held = (update.reset ?: blocks).toMutableList()
        fun at(key: String) = held.indexOfFirst { it.key == key }.also { check(it >= 0) { "a patch is for $key, which the view has not" } }
        for (patch in update.patches) when (patch) {
            is Patch.Splice -> {
                for (key in patch.remove) held.removeAt(at(key))
                held.addAll(patch.after?.let { at(it) + 1 } ?: 0, patch.insert)
            }
            is Patch.Update -> {
                val index = at(patch.block.key)
                val shown = patch.text?.let { held[index].text.replaceRange(it.from, it.to, it.insert) } ?: held[index].text
                check(patch.whole || shown == patch.block.text) { "a patch leaves \"$shown\" where the engine has \"${patch.block.text}\"" }
                held[index] = patch.block
            }
        }
        blocks = held
    }
}
