package co.lydie.ui.screens.page.text

import co.lydie.plume.Block
import co.lydie.plume.Container
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray

// The text of a page as the entries of a lazy list: a block each, and of a table each row. What spans several blocks, as a
// callout does, is drawn in pieces, so every entry knows where it begins and ends.
sealed interface Part {
    val key: String

    data class Line(val block: Block, val frame: Frame) : Part {
        override val key get() = block.key
    }

    // Rows that a cell joins are one entry.
    data class Rows(override val key: String, val table: String, val frame: Frame, val widths: List<Float?>, val isFirst: Boolean, val cells: List<Cell>) : Part
}

// `row` counts from the first of the entry.
data class Cell(
    val key: String, val row: Int, val column: Int, val rows: Int, val columns: Int, val isHeader: Boolean, val align: String?, val lines: List<Part.Line>,
)

// What something stands in, outermost first: those from `lead` on begin with it, and of those from `ends` on it is the last.
data class Frame(val wraps: List<Wrap>, val lead: Int, val ends: Int)

// `ContainerStyle` of the view protocol (packages/plume/src/types.ts), as far as a reader draws it.
data class Wrap(
    val key: String, val indent: Float, val marker: Marker?, val hasBar: Boolean, val fill: String?, val title: String?, val isOpen: Boolean?,
)

sealed interface Marker {
    data object Bullet : Marker
    data class Number(val value: Int) : Marker
    data class Box(val isChecked: Boolean) : Marker
}

fun partsOf(blocks: List<Block>): List<Part> = buildList {
    var at = 0
    while (at < blocks.size) {
        val block = blocks[at]
        val depth = block.containers.indexOfFirst { "grid" in it.style }
        if (depth < 0) {
            add(Part.Line(block, block.frame(0, block.containers.size, blocks.getOrNull(at + 1))))
            at++
            continue
        }
        val table = block.containers[depth].key
        var end = at
        while (end < blocks.size && blocks[end].containers.getOrNull(depth)?.key == table) end++
        addAll(rowsOf(blocks.subList(at, end), depth, blocks.getOrNull(end)))
        at = end
    }
}

private fun Block.frame(from: Int, to: Int, next: Block?): Frame {
    val shared = containers.zip(next?.containers.orEmpty()).takeWhile { (mine, its) -> mine.key == its.key }.size
    return Frame(containers.subList(from, to).map { it.wrap }, (lead - from).coerceIn(0, to - from), (shared - from).coerceIn(0, to - from))
}

private val Container.wrap: Wrap
    get() {
        val marker = style["marker"] as? JsonObject
        return Wrap(
            key, style["indent"].number?.toFloat() ?: 0f,
            when (marker?.get("kind").text) {
                "bullet" -> Marker.Bullet
                "number" -> Marker.Number(marker?.get("value").number?.toInt() ?: 1)
                "checkbox" -> Marker.Box((marker?.get("checked") as? JsonPrimitive)?.booleanOrNull == true)
                else -> null
            },
            (style["bar"] as? JsonPrimitive)?.booleanOrNull == true, style["fill"].text, style["title"].text, style["fold"].text?.let { it == "open" },
        )
    }

internal val JsonElement?.text get() = (this as? JsonPrimitive)?.contentOrNull
internal val JsonElement?.number get() = (this as? JsonPrimitive)?.doubleOrNull

private fun rowsOf(blocks: List<Block>, depth: Int, after: Block?): List<Part.Rows> {
    val table = blocks.first().containers[depth]
    val cells = mutableListOf<Cell>()
    // Cells arrive from left to right: each takes the next column its row has free, past one that comes down from above.
    val taken = HashSet<Pair<Int, Int>>()
    var row = -1
    var column = 0
    var at = 0
    while (at < blocks.size) {
        val inside = blocks[at].containers.indexOfFirst { "cell" in it.style }
        val container = blocks[at].containers.getOrNull(inside)
        if (container == null) {
            at++
            continue
        }
        var end = at
        while (end < blocks.size && blocks[end].containers.getOrNull(inside)?.key == container.key) end++
        val cell = container.style.getValue("cell") as JsonObject
        fun int(name: String) = (cell[name] as? JsonPrimitive)?.intOrNull ?: 0
        if (int("row") != row) {
            row = int("row")
            column = 0
        }
        while (row to column in taken) column++
        val (rows, columns) = int("rowspan").coerceAtLeast(1) to int("colspan").coerceAtLeast(1)
        for (down in 0 until rows) for (across in 0 until columns) taken += row + down to column + across
        val lines = (at until end).map { index ->
            val block = blocks[index]
            Part.Line(block, block.frame(inside + 1, block.containers.size, if (index + 1 < end) blocks[index + 1] else null))
        }
        cells += Cell(container.key, row, column, rows, columns, (cell["header"] as? JsonPrimitive)?.booleanOrNull == true, cell["align"].text, lines)
        column += columns
        at = end
    }

    val grid = table.style.getValue("grid") as JsonObject
    val told = grid["widths"]?.takeIf { it != JsonNull }?.jsonArray.orEmpty().map { it.number?.toFloat() }
    val widths = List(maxOf(grid["columns"].number?.toInt() ?: 0, cells.maxOfOrNull { it.column + it.columns } ?: 0)) { told.getOrNull(it) }

    val groups = mutableListOf<MutableList<Cell>>()
    var reaches = 0
    for (cell in cells) {
        if (groups.isEmpty() || cell.row >= reaches && cell.row != groups.last().last().row) groups += mutableListOf<Cell>()
        groups.last() += cell
        reaches = maxOf(reaches, cell.row + cell.rows)
    }
    val whole = blocks.last().frame(0, depth, after)
    return groups.mapIndexed { index, group ->
        val lead = if (index == 0) blocks.first().lead.coerceAtMost(depth) else depth
        val ends = if (index == groups.lastIndex) whole.ends else depth
        val first = group.first()
        Part.Rows("row of ${first.key}", table.key, Frame(whole.wraps, lead, ends), widths, index == 0, group.map { it.copy(row = it.row - first.row) })
    }
}
