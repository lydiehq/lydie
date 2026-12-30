package co.lydie.plume

// What a view holds after an update. Throws where a patch does not fit what it held: then `PlumeEngine.snapshot` has it all.
fun List<Block>.applied(update: Update): List<Block> {
    if (update.reset == null && update.patches.isEmpty()) return this
    val held = (update.reset ?: this).toMutableList()
    fun at(key: String) = held.indexOfFirst { it.key == key }.also { check(it >= 0) { "a patch is for $key, which the view has not" } }
    for (patch in update.patches) when (patch) {
        is Patch.Splice -> {
            val gone = patch.remove.toSet()
            val before = held.size
            if (gone.isNotEmpty()) held.removeAll { it.key in gone }
            check(before - held.size == gone.size) { "a patch removes blocks that the view has not" }
            held.addAll(patch.after?.let { at(it) + 1 } ?: 0, patch.insert)
        }
        is Patch.Update -> {
            val index = at(patch.block.key)
            val shown = patch.text?.let { held[index].text.replaceRange(it.from, it.to, it.insert) } ?: held[index].text
            check(patch.whole || shown == patch.block.text) { "a patch leaves \"$shown\" where the engine has \"${patch.block.text}\"" }
            held[index] = patch.block
        }
    }
    return held
}
