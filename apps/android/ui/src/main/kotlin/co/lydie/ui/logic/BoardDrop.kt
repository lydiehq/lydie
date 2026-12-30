package co.lydie.ui.logic

import kotlin.math.ceil

// Dragging a card on a board, as the iPhone's BoardDrop.swift: the card under a finger, and where one would land. Places are the
// board's own: x from the first column, y from the columns' top. What a drop writes is the core's (`dropCard`).

data class BoardCard(val id: String, val y: Float, val height: Float)

data class BoardColumn(val id: String, val cards: List<BoardCard>)

data class CardUnder(val index: Int, val column: String, val card: BoardCard)

// `step`: from the left of a column to the left of the next.
fun cardAt(columns: List<BoardColumn>, step: Float, x: Float, y: Float): CardUnder? {
    if (x < 0) return null
    val index = (x / step).toInt()
    val column = columns.getOrNull(index) ?: return null
    return column.cards.firstOrNull { y >= it.y && y < it.y + it.height }?.let { CardUnder(index, column.id, it) }
}

// `at`: its place among the column's other cards, as `dropCard` takes it. `line`: where to draw that; null in an empty column.
data class DropPlace(val column: Int, val at: Int, val line: Float?)

fun dropPlace(columns: List<BoardColumn>, step: Float, gap: Float, x: Float, y: Float, card: String): DropPlace? {
    if (columns.isEmpty()) return null
    val column = (x / step).toInt().coerceIn(columns.indices)
    val others = columns[column].cards.filter { it.id != card }
    val at = others.indexOfFirst { it.y + it.height / 2 > y }.let { if (it < 0) others.size else it }
    val line = others.getOrNull(at)?.let { it.y - gap / 2 } ?: others.lastOrNull()?.let { it.y + it.height + gap / 2 }
    return DropPlace(column, at, line)
}

// The last column that is on screen by more than an edge, when each takes `step`.
fun columnAt(scrolled: Float, step: Float): Int = ceil(scrolled / step - 0.1f).toInt().coerceAtLeast(0)

// The cards between `top` and `top + height` of their column, in order.
fun cardsOnScreen(cards: List<BoardCard>, top: Float, height: Float): List<String> = cards.filter { it.y < top + height && it.y + it.height > top }.map { it.id }
