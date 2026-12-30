package co.lydie.ui.screens.home

import co.lydie.screens.HomeEntry
import co.lydie.screens.HomeSection
import co.lydie.screens.HomeSectionKind

// Dragging a page in Home's tree: where it would land. As the iPhone's TreeDrag.swift.

data class TreePage(val id: String, val depth: Int, val parent: String?)

// `isTree`: whether its pages have their place there; favorites and the cards are pages that live elsewhere. `canArrange`:
// whether pages can be put at its top level.
data class TreeSection(val id: String, val isTree: Boolean, val canArrange: Boolean)

sealed interface TreeKind {
    data object Heading : TreeKind
    data class Page(val page: TreePage) : TreeKind
    data class More(val depth: Int) : TreeKind

    // In place of the pages where there are none.
    data object Empty : TreeKind
    data object Jump : TreeKind
}

// `key`: its own in the whole list, since the same page can stand among the favorites too.
data class TreeItem(val key: String, val section: TreeSection, val kind: TreeKind) {
    val page get() = (kind as? TreeKind.Page)?.page
}

// Home's sections as the one list it draws, in the order and by the keys of its rows. A page's parent is the page above it
// one level out.
fun treeItems(sections: List<HomeSection>): List<TreeItem> = buildList {
    for (listed in sections) {
        val section = TreeSection(listed.id, listed.kind == HomeSectionKind.Pages, listed.canArrange)
        if (listed.title != null) add(TreeItem("section:${listed.id}", section, TreeKind.Heading))
        if (listed.message != null) {
            add(TreeItem("empty:${listed.id}", section, TreeKind.Empty))
            continue
        }
        if (listed.kind == HomeSectionKind.Jump) {
            if (listed.entries.isNotEmpty()) add(TreeItem("jump:${listed.id}", section, TreeKind.Jump))
            continue
        }
        val above = HashMap<Int, String>()
        for (entry in listed.entries) when (entry) {
            is HomeEntry.Page -> {
                above[entry.depth] = entry.id
                add(TreeItem("${if (section.isTree) "page" else "favorite"}:${entry.id}", section, TreeKind.Page(TreePage(entry.id, entry.depth, above[entry.depth - 1]))))
            }
            is HomeEntry.More -> add(TreeItem("more:${entry.id}", section, TreeKind.More(entry.depth)))
            HomeEntry.Unknown -> Unit
        }
    }
}

private fun keyOf(id: String) = "page:$id"

// Where a page stands in the tree; null for one that only stands among the favorites.
fun rowIn(items: List<TreeItem>, id: String) = items.firstOrNull { it.section.isTree && it.key == keyOf(id) }

// The page and what shows of what is in it.
fun subtreeIn(items: List<TreeItem>, id: String): List<String> {
    val from = rowIn(items, id) ?: return emptyList()
    val pages = pagesOf(items, from.section.id)
    val at = pages.indexOfFirst { it.id == id }
    return listOf(id) + pages.drop(at + 1).takeWhile { it.depth > pages[at].depth }.map { it.id }
}

// Down the list's own window.
data class Spot(val y: Float, val height: Float)

// The row it goes into, or the item and edge the line is drawn at, as deep as it will stand.
sealed interface Mark {
    data class Into(val key: String) : Mark
    data class Line(val key: String, val isTop: Boolean, val depth: Int) : Mark
}

// As `dropPage` takes it. Without a neighbour it goes last.
data class TreeDrop(val section: String, val parent: String?, val mark: Mark, val before: String? = null, val after: String? = null)

// As much of a row's height at its top and its bottom is beside it; between, a page goes into it.
private const val EDGE = 0.25f

// `y`: where the finger is. `deeper`: how many levels it has moved to the right since it took the row.
// Null: no place to go, or where it is already.
fun treeDrop(items: List<TreeItem>, spots: Map<String, Spot>, id: String, y: Float, deeper: Int): TreeDrop? {
    val from = rowIn(items, id) ?: return null
    val page = from.page ?: return null
    val at = items.indices.filter { spots[items[it].key].let { spot -> spot != null && spot.y <= y } }.maxByOrNull { spots.getValue(items[it].key).y } ?: return null
    val over = items[at]
    if (!over.section.isTree) return null
    val drop = placeAt(items, spots, at, y, subtreeIn(items, id).toSet(), page.depth + deeper) ?: return null
    if (drop.parent == null && !over.section.canArrange) return null
    return drop.takeUnless { isWhereItIs(items, page, from.section, it) }
}

private fun placeAt(items: List<TreeItem>, spots: Map<String, Spot>, at: Int, y: Float, moving: Set<String>, wanted: Int): TreeDrop? {
    val item = items[at]
    val section = item.section.id
    return when (val kind = item.kind) {
        TreeKind.Jump -> null
        // The top of the section: before its first page, if it has one.
        TreeKind.Heading, TreeKind.Empty -> {
            val first = pagesOf(items, section).firstOrNull()
            if (first == null) TreeDrop(section, null, Mark.Line(item.key, isTop = false, depth = 0)) else if (first.id in moving) null else before(first, section)
        }
        is TreeKind.More -> {
            val last = pagesOf(items, section).lastOrNull { it.depth == kind.depth && (spots[keyOf(it.id)]?.y ?: Float.MAX_VALUE) <= y }
            if (last == null || last.id in moving) null
            else TreeDrop(section, last.parent, Mark.Line(item.key, isTop = false, last.depth), after = last.id)
        }
        is TreeKind.Page -> {
            val page = kind.page
            val spot = spots.getValue(item.key)
            val part = (y - spot.y) / spot.height
            when {
                page.id in moving -> null
                part < EDGE -> before(page, section)
                part < 1 - EDGE -> TreeDrop(section, page.id, Mark.Into(item.key))
                else -> below(pagesOf(items, section).filter { it.id !in moving }, page, section, wanted)
            }
        }
    }
}

private fun before(page: TreePage, section: String) = TreeDrop(section, page.parent, Mark.Line(keyOf(page.id), isTop = true, page.depth), before = page.id)

// Under a row: its first page when they show; else beside it, or beside one it is the last of, as far to the left as the
// finger is.
private fun below(pages: List<TreePage>, page: TreePage, section: String, wanted: Int): TreeDrop {
    val at = pages.indexOf(page)
    val next = pages.getOrNull(at + 1)
    if (next != null && next.depth > page.depth) return TreeDrop(section, page.id, Mark.Line(keyOf(page.id), isTop = false, next.depth), before = next.id)
    val depth = maxOf(next?.depth ?: 0, wanted)
    var anchor = page
    for (above in pages.take(at).asReversed()) {
        if (anchor.depth <= depth) break
        if (above.depth < anchor.depth) anchor = above
    }
    return TreeDrop(section, anchor.parent, Mark.Line(keyOf(page.id), isTop = false, anchor.depth), after = anchor.id)
}

private fun pagesOf(items: List<TreeItem>, section: String) = items.filter { it.section.id == section }.mapNotNull { it.page }

private fun isWhereItIs(items: List<TreeItem>, page: TreePage, section: TreeSection, drop: TreeDrop): Boolean {
    if (drop.section != section.id || drop.parent != page.parent) return false
    val siblings = pagesOf(items, section.id).filter { it.parent == page.parent }.map { it.id }
    val at = siblings.indexOf(page.id)
    return when {
        drop.before != null -> siblings.getOrNull(at + 1) == drop.before
        drop.after != null -> siblings.getOrNull(at - 1) == drop.after
        else -> at == siblings.lastIndex
    }
}
