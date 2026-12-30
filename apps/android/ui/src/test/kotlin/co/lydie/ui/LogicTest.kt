package co.lydie.ui

import androidx.compose.ui.unit.dp
import co.lydie.screens.CollectionColumn
import co.lydie.screens.CollectionPress
import co.lydie.screens.LydiePropertyType
import co.lydie.ui.logic.BoardCard
import co.lydie.ui.logic.BoardColumn
import co.lydie.ui.logic.ChartMark
import co.lydie.ui.logic.DropPlace
import co.lydie.ui.logic.beforeWhich
import co.lydie.ui.logic.cardAt
import co.lydie.ui.logic.cardsOnScreen
import co.lydie.ui.logic.columnAt
import co.lydie.ui.logic.dropPlace
import co.lydie.ui.logic.extent
import co.lydie.ui.logic.heatWeeks
import co.lydie.ui.logic.placeOf
import co.lydie.ui.logic.ring
import co.lydie.ui.logic.spokenMarks
import co.lydie.ui.logic.thinned
import co.lydie.ui.screens.collection.tableWidths
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The cases of the iPhone's LydieLogicTests, and those of what only Android works out.
class LogicTest {
    // Cards of 40 with 10 between, under a header of 44.
    private fun column(id: String, vararg cards: String) = BoardColumn(id, cards.mapIndexed { at, card -> BoardCard(card, 44f + at * 50, 40f) })
    private val board = listOf(column("Todo", "a", "b", "c"), column("Doing", "d"), column("Done"))
    private fun place(x: Float, y: Float, card: String) = dropPlace(board, 300f, 10f, x, y, card)

    @Test
    fun `the card under a finger, and none beside the cards`() {
        val under = cardAt(board, 300f, 10f, 100f)!!
        assertEquals(Triple(0, "Todo", "b"), Triple(under.index, under.column, under.card.id))
        assertEquals("d", cardAt(board, 300f, 310f, 60f)?.card?.id)
        assertNull(cardAt(board, 300f, 10f, 88f))
        assertNull(cardAt(board, 300f, 700f, 60f))
        assertNull(cardAt(board, 300f, -10f, 60f))
    }

    @Test
    fun `a drop lands before the first card whose middle is below it, the dragged one aside`() {
        assertEquals(DropPlace(0, 0, 39f), place(10f, 0f, "d"))
        assertEquals(DropPlace(0, 1, 89f), place(10f, 70f, "d"))
        assertEquals(DropPlace(0, 3, 189f), place(10f, 900f, "d"))
        // Among b and c only.
        assertEquals(1, place(10f, 130f, "a")?.at)
        assertEquals(DropPlace(2, 0, null), place(700f, 60f, "a"))
        assertEquals("past the last column is the last column", 2, place(5000f, 60f, "a")?.column)
    }

    @Test
    fun `the columns of a board that are read reach the one a swipe ends on`() =
        assertEquals(listOf(0, 0, 1, 1, 2), listOf(0f, 20f, 160f, 322f, 600f).map { columnAt(it, 322f) })

    @Test
    fun `the cards on screen are those measured there, also when half of one is`() {
        val cards = listOf(BoardCard("a", 44f, 60f), BoardCard("b", 112f, 100f), BoardCard("c", 220f, 60f))
        assertEquals(listOf("b"), cardsOnScreen(cards, 110f, 105f))
        assertEquals(listOf("a", "b", "c"), cardsOnScreen(cards, 100f, 130f))
        assertEquals("the board is still below the screen", emptyList<String>(), cardsOnScreen(cards, -900f, 844f))
    }

    private fun widths(title: Double, screen: Int, scale: Float, vararg columns: Pair<LydiePropertyType, Double?>) = tableWidths(
        title, columns.map { (type, width) -> CollectionColumn(id = "", key = "", name = "", type = type, width = width, press = CollectionPress.Open, enabled = true) }, screen.dp, scale,
    )

    @Test
    fun `the title leaves room for a column at any width it was given on the desktop`() {
        val table = widths(600.0, 400, 1f, LydiePropertyType.Text to 900.0, LydiePropertyType.Checkbox to null)
        assertEquals(208.dp to listOf(280.dp, 88.dp), table.title to table.columns)
        assertEquals(listOf(0.dp, 280.dp, 368.dp), table.starts)
        assertEquals("titles alone fill the screen", 400.dp, widths(0.0, 400, 1f).title)
    }

    @Test
    fun `a width nobody set is the phone's own, and large text widens by half at most`() {
        val columns = arrayOf(LydiePropertyType.Checkbox to 180.0, LydiePropertyType.Number to null, LydiePropertyType.Text to 200.0)
        assertEquals(listOf(88.dp, 108.dp, 200.dp), widths(0.0, 1000, 1f, *columns).columns)
        assertEquals(listOf(132.dp, 162.dp, 300.dp), widths(0.0, 1000, 3f, *columns).columns)
    }

    @Test
    fun `a long line keeps its peak`() {
        val kept = thinned(List(1000) { if (it == 501) 90.0 else it % 3.0 }, 100)
        assertTrue(kept.size <= 100 && 501 in kept)
        assertEquals(999, kept.last())
        assertEquals(kept.distinct().sorted(), kept)
        assertEquals(listOf(0, 1, 2), thinned(listOf(1.0, 2.0, 3.0), 4))
    }

    @Test
    fun `a long drawing is told by its ends and its extremes`() {
        val marks = listOf(3, 9, 1, 4).map { ChartMark("d$it", "$it", it.toDouble()) }
        assertEquals("d3: 3, d9: 9, d1: 1, d4: 4", spokenMarks(marks))
        assertEquals("14 points, first d3: 3, lowest d1: 1, highest d9: 9, last x: 5", spokenMarks(marks + List(10) { ChartMark("x", "5", 5.0) }))
    }

    @Test
    fun `a drawing has a height, also when all its values are one`() {
        assertEquals(0.0..9.0, extent(listOf(3.0, 9.0), fromZero = true))
        assertEquals(3.0..9.0, extent(listOf(3.0, 9.0), fromZero = false))
        assertEquals(-2.0..0.0, extent(listOf(-2.0, -1.0), fromZero = true))
        assertEquals(0.0..1.0, extent(listOf(0.0, 0.0), fromZero = true))
        assertEquals(4.0..6.0, extent(listOf(5.0), fromZero = false))
    }

    @Test
    fun `a ring goes once around, without what is less than nothing`() {
        assertEquals(listOf(0f to 90f, 90f to 0f, 90f to 270f), ring(listOf(1.0, -5.0, 3.0)))
        assertEquals(listOf(0f to 0f), ring(listOf(0.0)))
    }

    @Test
    fun `a heatmap ends with the week of today, and what has not come is no square`() {
        // A Tuesday.
        val weeks = heatWeeks(mapOf("2027-01-05" to 2.0, "2026-12-28" to 1.0), "2027-01-05", 2)
        assertEquals(listOf(listOf(1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), listOf(0.0, 2.0, null, null, null, null, null)), weeks)
        assertEquals(emptyList<List<Double?>>(), heatWeeks(emptyMap(), "soon", 2))
    }

    @Test
    fun `a row taken up goes where it was let go, but not above what stands still`() {
        val rows = listOf("title", "a", "b", "c")
        assertEquals(3, placeOf(1, 1.6f, least = 1, count = 4))
        assertEquals(1, placeOf(3, -9f, least = 1, count = 4))
        assertEquals("c", rows.beforeWhich(1, 2))
        assertEquals(null, rows.beforeWhich(1, 3))
        assertEquals("a", rows.beforeWhich(3, 1))
    }
}
