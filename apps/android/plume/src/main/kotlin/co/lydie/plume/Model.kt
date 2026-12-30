@file:OptIn(ExperimentalSerializationApi::class)

package co.lydie.plume

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

// The view protocol (packages/plume/src/types.ts). Offsets are UTF-16 units, as Kotlin's.
val PlumeJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    // The engine tells `false` from what is not said nowhere, so what is standard stays out.
    encodeDefaults = false
}

@Serializable
data class Block(
    val key: String,
    val kind: Kind,
    val type: String,
    val attrs: JsonObject = JsonObject(emptyMap()),
    // Outermost first. Those from `lead` on begin here and draw their marker on this block.
    val containers: List<Container> = emptyList(),
    val lead: Int = 0,
    val text: String,
    val runs: List<MarkRun> = emptyList(),
    val atoms: List<InlineAtom> = emptyList(),
    val code: Boolean = false,
    val view: JsonElement? = null,
    val label: String? = null,
    val decorations: List<Decoration> = emptyList(),
) {
    @Serializable
    enum class Kind {
        @SerialName("text") Text,
        @SerialName("atom") Atom,
    }
}

@Serializable
data class Container(val key: String, val type: String, val attrs: JsonObject = JsonObject(emptyMap()), val style: JsonObject = JsonObject(emptyMap()))

@Serializable
data class MarkRun(val from: Int, val to: Int, val marks: List<MarkValue>)

@Serializable
data class MarkValue(val type: String, val attrs: JsonObject? = null)

@Serializable
data class InlineAtom(val at: Int, val type: String, val attrs: JsonObject = JsonObject(emptyMap()), val view: JsonElement, val label: String)

@Serializable
data class Decoration(val id: String, val group: String, val type: String, val attrs: JsonObject = JsonObject(emptyMap()), val from: Int, val to: Int)

@Serializable
data class Point(val block: String, val offset: Int)

@Serializable
data class SelectionRange(val anchor: Point, val head: Point, val blocks: Boolean = false, val cells: Boolean = false)

@Serializable
data class Composing(val block: String, val from: Int, val to: Int)

@Serializable
data class FormatState(
    val marks: List<String> = emptyList(),
    val block: JsonObject? = null,
    val containers: List<String> = emptyList(),
    val can: Map<String, Boolean> = emptyMap(),
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
)

@Serializable
data class FindStatus(val query: String, val count: Int, val current: Int, val at: SelectionRange? = null)

@Serializable
data class TextChange(val from: Int, val to: Int, val insert: String)

@Serializable
@JsonClassDiscriminator("type")
sealed interface Patch {
    // After the block `after`, or at the start.
    @Serializable
    @SerialName("splice")
    data class Splice(val after: String? = null, val remove: List<String>, val insert: List<Block>) : Patch

    // Without `text` only the look changed. `whole` replaces whatever the view holds.
    @Serializable
    @SerialName("update")
    data class Update(val block: Block, val text: TextChange? = null, val whole: Boolean = false) : Patch
}

@Serializable
data class Snapshot(
    val id: Int = 0,
    val rev: Int = 0,
    val blocks: List<Block> = emptyList(),
    val selection: SelectionRange? = null,
    val format: FormatState = FormatState(),
    val more: Boolean = false,
)

@Serializable
data class Update(
    val rev: Int,
    // False: the platform does with the key what it would have.
    val handled: Boolean = false,
    // In place of patches, when the view and the engine are out of step.
    val reset: List<Block>? = null,
    val patches: List<Patch> = emptyList(),
    val selection: SelectionRange? = null,
    val composing: Composing? = null,
    val format: FormatState = FormatState(),
    val requests: List<JsonObject> = emptyList(),
    // The next Backspace takes this rule back.
    val ruled: String? = null,
    val find: FindStatus? = null,
    val more: Boolean = false,
    // Of the decorations just set, those whose quote is not in the document.
    val unplaced: List<String>? = null,
)

// What an answer about a shared page says beside the view's own update.
@Serializable
data class SharedOutput(
    // This side's changes since the last answer, and this person's presence when it changed, as base64.
    val yjs: List<String>,
    val awareness: List<String> = emptyList(),
    val editable: Boolean = false,
    // Why a page that was opened to be edited is read-only: for a program (SPEC.md), and in words.
    val code: String? = null,
    val reason: String? = null,
    // An update came that builds on one this side never got.
    val gap: Boolean = false,
)
