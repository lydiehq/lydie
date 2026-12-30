package co.lydie.ui.screens.collection

import androidx.compose.runtime.MutableState
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import co.lydie.screens.CollectionSection

// A list or a table as one column of headings and rows, which is what `showItems` counts in. `itemsOf` of the contract
// (collection/items.ts) once more, without an entry for each row.
data class ListItems(private val parts: List<Part>, val size: Int) {
    data class Part(val section: CollectionSection?, val first: Int, val start: Int, val rows: Int)

    // The section it is the heading of, or the place of the page it is among all of the view.
    fun section(index: Int): CollectionSection? = partAt(index).let { if (it.section != null && index == it.first) it.section else null }
    fun position(index: Int): Int = partAt(index).let { it.start + index - it.first - if (it.section == null) 0 else 1 }

    fun key(index: Int): Any = section(index)?.let { "section:${it.id}" } ?: position(index)

    // By halves: the list asks for every row it shows, and there can be a thousand groups.
    private fun partAt(index: Int): Part {
        var (low, high) = 0 to parts.lastIndex
        while (low < high) {
            val middle = (low + high + 1) / 2
            if (parts[middle].first <= index) low = middle else high = middle - 1
        }
        return parts[low]
    }
}

fun listItems(isGrouped: Boolean, total: Int, sections: List<CollectionSection>): ListItems {
    if (!isGrouped) return ListItems(listOf(ListItems.Part(null, 0, 0, total)), total)
    var at = 0
    val parts = sections.map { section ->
        val rows = if (section.collapsed) 0 else section.count
        ListItems.Part(section, at, section.start, rows).also { at += rows + 1 }
    }
    return ListItems(parts, at)
}

// The rows that have been read, each watched by itself: when the core tells of others, only those on screen that changed are
// drawn again, and not the list of all of them.
class RowSlots<Row : Any>(private val position: (Row) -> Int) {
    private val slots = HashMap<Int, MutableState<Row?>>()
    private var items: ListItems? = null

    fun at(position: Int): State<Row?> = slots.getOrPut(position) { mutableStateOf(null) }

    // One that is no longer told of keeps what it had, to be there when it is scrolled back to; in a list that is another one
    // now, its place may be another row's.
    fun take(rows: List<Row>, of: ListItems) {
        val told = rows.associateBy(position)
        if (of != items) for ((at, slot) in slots) if (at !in told) slot.value = null
        items = of
        for ((at, row) in told) slots.getOrPut(at) { mutableStateOf(null) }.value = row
    }
}
