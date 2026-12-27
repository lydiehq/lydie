// What the generated types need besides themselves. Copied into a shell as it is.
// Not compiled yet: there is no Kotlin compiler where it was written.
package co.lydie.screens

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.modules.plus

/** Reads and writes the generated types. Say the sealed type when writing one, or it has no tag. */
val ScreenJson = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
    encodeDefaults = true
    serializersModule = screenSharedModule + collectionScreenModule + homeScreenModule +
        pageMenuScreenModule + movePageScreenModule + trashScreenModule + searchScreenModule
}

/** The State is not the one the patch was made for: ask for a whole one (`resync`). */
class PatchDoesNotFit(path: List<String>) : Exception("A patch does not fit at ${path.joinToString("/")}")

private val JsonElement.id: String?
    get() = ((this as? JsonObject)?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.content

fun JsonElement.apply(patches: List<ScreenPatch>): JsonElement =
    patches.fold(this) { state, patch ->
        when (patch) {
            is ScreenPatch.Set -> state.change(patch.path) { patch.value }
            is ScreenPatch.List -> state.change(patch.path) { old ->
                val entries = old as? JsonArray ?: throw PatchDoesNotFit(patch.path)
                val known = (entries + patch.added).associateBy { it.id }
                JsonArray(patch.ids.map { known[it] ?: throw PatchDoesNotFit(patch.path + it) })
            }
            is ScreenPatch.Unknown -> throw PatchDoesNotFit(emptyList())
        }
    }

private fun JsonElement.change(path: List<String>, body: (JsonElement) -> JsonElement): JsonElement {
    val step = path.firstOrNull() ?: return body(this)
    val rest = path.drop(1)
    return when (this) {
        is JsonObject -> {
            val field = this[step] ?: throw PatchDoesNotFit(path)
            JsonObject(this + (step to field.change(rest, body)))
        }
        is JsonArray -> {
            if (none { it.id == step }) throw PatchDoesNotFit(path)
            JsonArray(map { if (it.id == step) it.change(rest, body) else it })
        }
        else -> throw PatchDoesNotFit(path)
    }
}
