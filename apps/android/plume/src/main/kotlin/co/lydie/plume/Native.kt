package co.lydie.plume

// What the view holds after it changed a block's text itself, as the engine predicts it (`editNatively` in
// packages/plume/src/patch.ts): a plain letter is answered without a patch. Inserted text takes `marks` where they are given
// (typed where the view just deleted: the deleted text's), else those of the character before it. Text typed at a
// decoration's edge stays outside it.
fun Block.edited(from: Int, to: Int, text: String, marks: List<MarkValue>? = null): Block {
    val end = from + text.length
    val delta = end - to
    val runs = mutableListOf<MarkRun>()
    if (marks != null) {
        for (run in this.runs) if (run.from < from) runs.push(run.from, minOf(run.to, from), run.marks)
        if (marks.isNotEmpty()) runs.push(from, end, marks)
        for (run in this.runs) if (run.to > to) runs.push(maxOf(run.from, to) + delta, run.to + delta, run.marks)
    } else {
        for (run in this.runs) {
            val start = if (run.from < from) run.from else if (run.from >= to) run.from + delta else end
            val stop = if (run.to < from) run.to else if (run.to > to) run.to + delta else end
            runs.push(start, stop, run.marks)
        }
    }
    return copy(
        text = this.text.replaceRange(from, to, text),
        runs = runs,
        atoms = atoms.mapNotNull { if (it.at < from) it else if (it.at >= to) it.copy(at = it.at + delta) else null },
        decorations = decorations.mapNotNull { it.moved(from, to, text.length) },
    )
}

fun Block.marksAt(offset: Int): List<MarkValue> = runs.firstOrNull { offset in it.from until it.to }?.marks.orEmpty()

private fun Decoration.moved(from: Int, to: Int, length: Int): Decoration? {
    fun map(at: Int, isEnd: Boolean): Int {
        val kept = if (at <= from) at else if (at >= to) at - (to - from) else from
        return if (kept < from || kept == from && isEnd) kept else kept + length
    }
    if (this.from == this.to) return map(this.from, isEnd = true).let { copy(from = it, to = it) }
    val (start, stop) = map(this.from, isEnd = false) to map(this.to, isEnd = true)
    return if (stop > start) copy(from = start, to = stop) else null
}

private fun MutableList<MarkRun>.push(from: Int, to: Int, marks: List<MarkValue>) {
    if (to <= from) return
    val last = lastOrNull()
    if (last != null && last.to == from && last.marks == marks) this[lastIndex] = last.copy(to = to)
    else add(MarkRun(from, to, marks))
}
