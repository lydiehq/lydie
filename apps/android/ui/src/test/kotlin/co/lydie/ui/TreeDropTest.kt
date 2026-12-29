package co.lydie.ui

import co.lydie.screens.HomeEntry
import co.lydie.screens.HomeSection
import co.lydie.screens.HomeSectionKind
import co.lydie.ui.screens.home.Mark
import co.lydie.ui.screens.home.Spot
import co.lydie.ui.screens.home.TreeDrop
import co.lydie.ui.screens.home.TreeItem
import co.lydie.ui.screens.home.rowIn
import co.lydie.ui.screens.home.subtreeIn
import co.lydie.ui.screens.home.treeDrop
import co.lydie.ui.screens.home.treeItems
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The cases of the iPhone's TreeDragTests.swift.
class TreeDropTest {
    private fun page(id: String, depth: Int = 0) = HomeEntry.Page(id = id, title = id, depth = depth)
    private fun section(id: String, kind: HomeSectionKind, vararg entries: HomeEntry, message: String? = null, canArrange: Boolean = true, title: String? = id) =
        HomeSection(id = id, kind = kind, title = title, collapsed = false, canAdd = true, canArrange = canArrange, message = message, entries = entries.toList())

    // 40 each, from the top.
    private val items = treeItems(
        listOf(
            section("favorites", HomeSectionKind.Favorites, page("b"), canArrange = false), // 0, 40
            section(
                "t1", HomeSectionKind.Pages, // 80
                page("a"), page("a1", 1), page("a2", 1), page("deep", 2), page("b"), HomeEntry.More("t1", 0), // 120, 160, 200, 240, 280, 320
            ),
            section("private", HomeSectionKind.Pages, message = "None"), // 360, 400
            section("shared", HomeSectionKind.Pages, page("s"), page("under", 1), canArrange = false), // 440, 480, 520
        ),
    )
    private fun spots(items: List<TreeItem>) = items.withIndex().associate { (at, item) -> item.key to Spot(at * 40f, 40f) }
    private fun drop(id: String, y: Int, deeper: Int = 0) = treeDrop(items, spots(items), id, y.toFloat(), deeper)
    private fun line(key: String, depth: Int, isTop: Boolean = false) = Mark.Line(key, isTop, depth)

    @Test
    fun `a page lands before, in or after the row under the finger`() {
        assertEquals(TreeDrop("t1", "a", line("page:a1", 1, isTop = true), before = "a1"), drop("b", 165))
        assertEquals(TreeDrop("t1", "a1", Mark.Into("page:a1")), drop("b", 180))
        assertEquals(TreeDrop("t1", "a", line("page:a1", 1), after = "a1"), drop("b", 195, 1))
        // Under a row whose pages show: the first of them.
        assertEquals(TreeDrop("t1", "a", line("page:a", 1), before = "a1"), drop("b", 155))
    }

    @Test
    fun `after the last of a level the finger's place to the side says how deep`() {
        assertEquals(TreeDrop("t1", "a2", line("page:deep", 2), after = "deep"), drop("s", 275, 2))
        assertEquals(TreeDrop("t1", "a", line("page:deep", 1), after = "a2"), drop("s", 275, 1))
        assertEquals(TreeDrop("t1", null, line("page:deep", 0), after = "a"), drop("s", 275, 0))
        assertEquals(TreeDrop("t1", null, line("page:deep", 0), after = "a"), drop("s", 275, -3))
    }

    @Test
    fun `sections take pages at their top, but not another person's`() {
        assertEquals(TreeDrop("t1", null, line("page:a", 0, isTop = true), before = "a"), drop("b", 90))
        assertEquals(TreeDrop("private", null, line("section:private", 0)), drop("b", 370))
        assertEquals(TreeDrop("private", null, line("empty:private", 0)), drop("b", 410))
        assertEquals(TreeDrop("t1", null, line("more:t1", 0), after = "b"), drop("s", 330))
        assertNull(drop("b", 450))
        assertNull(drop("b", 485))
        assertEquals(TreeDrop("shared", "s", Mark.Into("page:s")), drop("b", 500))
        assertNull(drop("b", 50))
    }

    @Test
    fun `where it is, and in itself, is no place to go`() {
        for ((id, y) in listOf("a" to 90, "a" to 130, "a" to 260, "a" to 285, "b" to 330, "a2" to 195, "a1" to 205)) assertNull("$id at $y", drop(id, y))
        // Out of its parent, to right under it.
        assertEquals(TreeDrop("t1", null, line("page:a1", 0), after = "a"), drop("a2", 195, -1))
    }

    @Test
    fun `a page carries what is in it, and a favorite is not the page's place`() {
        assertEquals(listOf("a", "a1", "a2", "deep"), subtreeIn(items, "a"))
        assertEquals(listOf("b"), subtreeIn(items, "b"))
        assertEquals("t1", rowIn(items, "b")?.section?.id)
        assertNull(rowIn(items, "favorite:b"))
        assertEquals(items.size, items.map { it.key }.toSet().size)
    }

    @Test
    fun `the list of the notes on this phone has no headings`() {
        val plain = treeItems(listOf(section("documents", HomeSectionKind.Pages, page("a"), page("b"), title = null)))
        val first = treeDrop(plain, spots(plain), "b", 5f, 0)
        assertEquals(null to "a", first?.parent to first?.before)
        val last = treeDrop(plain, spots(plain), "a", 900f, 0)
        assertEquals(null to "b", last?.parent to last?.after)
    }
}
