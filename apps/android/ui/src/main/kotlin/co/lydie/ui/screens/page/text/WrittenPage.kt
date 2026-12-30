package co.lydie.ui.screens.page.text

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.design.WebTheme
import co.lydie.plume.Block
import co.lydie.screens.PageMenuItem
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.now
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.PageMenu
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.TextState
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

// A page's head and its text, to be read. A recording has only the head.
@Composable
fun WrittenPage(page: String, rows: LazyListState, under: Dp, head: @Composable () -> Unit) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    val text = remember(shell, place, page) { shell.text(place, page) }
    val state = text?.state ?: TextState(isLoading = false)
    val parts = if (state.shown) text!!.parts else emptyList()
    val actions = remember(shell, text) {
        object : TextActions {
            override val page = page
            override fun follow(type: String, attrs: JsonObject) {
                text?.let { shell.follow(it, type, attrs) }
            }
            override fun fold(key: String, event: String) {
                text?.fold(key, event)
            }
            override fun comment(thread: String) = shell.present(Route.Comments(page, thread))
        }
    }
    LoadsAhead(page, parts, rows)
    val tables = remember { HashMap<String, ScrollState>() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val wide = maxWidth - PAGE_SIDE * 2
        LazyColumn(Modifier.fillMaxSize().testTag("list"), rows, PaddingValues(bottom = under)) {
            item("head", "head") { head() }
            if (text != null) item("notes", "notes") { Notes(state, isEmpty = parts.isEmpty(), text::retry) { shell.present(Route.Comments(page, null)) } }
            items(parts, { it.key }, { if (it is Part.Rows) "rows" else (it as Part.Line).block.kind }) { PartView(it, wide, { table -> tables.getOrPut(table) { ScrollState(0) } }, actions) }
            if (state.pages.isNotEmpty()) item("space") { Spacer(Modifier.height(16.dp)) }
            items(state.pages, { "inside:${it.id}" }, { "inside" }) { PageInside(it, state.menus.firstOrNull { menu -> menu.id == it.menu }?.actions.orEmpty()) }
        }
    }
}

// What there is to say about the text, over it.
@Composable
private fun Notes(state: TextState, isEmpty: Boolean, retry: () -> Unit, comments: () -> Unit) = Column(Modifier.fillMaxWidth().padding(horizontal = PAGE_SIDE).padding(bottom = 12.dp), Arrangement.spacedBy(12.dp)) {
    if (state.shown) Quiet(
        "You can read this page here. This version of the app cannot edit its text yet.",
        Modifier.fillMaxWidth().background(Ink.pressed.now, RoundedCornerShape(WebTheme.Radius.xl)).padding(12.dp, 10.dp).testTag("read only"),
    )
    state.line?.let { Quiet(it, Modifier.testTag("line")) }
    // Where nobody has written one, the way to the first: there is no passage to select for it here yet.
    if (state.comments > 0 || state.canComment) TextButton(comments, Modifier.testTag("comments"), contentPadding = PaddingValues(horizontal = 4.dp)) {
        Text(if (state.comments == 0) "Comment" else if (state.comments == 1) "1 comment" else "${state.comments} comments", color = Ink.secondary.now)
    }
    if (state.canRetry) OutlinedButton(retry) { Text("Try again") }
    if (state.isLoading || state.shown && isEmpty) Column(
        Modifier.padding(top = 4.dp).semantics(mergeDescendants = true) { contentDescription = "Loading" }.testTag("text loading"), Arrangement.spacedBy(14.dp),
    ) { for (width in listOf(280, 240, 260)) Box(Modifier.size(width.dp, 12.dp).background(Ink.pressed.now, RoundedCornerShape(WebTheme.Radius.sm))) }
}

// The images of what comes next are read before it is on screen, so that each has its right room there.
@Composable
private fun LoadsAhead(page: String, parts: List<Part>, rows: LazyListState) {
    val shell = LocalShell.current
    val now by rememberUpdatedState(parts)
    val wide = with(LocalDensity.current) { 480.dp.roundToPx() }
    LaunchedEffect(page, rows) {
        val asked = HashSet<String>()
        snapshotFlow { (rows.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) / 10 to now.size }.distinctUntilChanged().collect { (tens, _) ->
            for (part in now.drop((tens * 10 - 10).coerceAtLeast(0)).take(AHEAD)) for (src in part.images()) if (asked.add(src)) launch { shell.pictures.load(page, src, wide) }
        }
    }
}
private const val AHEAD = 60

private fun Part.images(): List<String> = when (this) {
    is Part.Line -> block.images()
    is Part.Rows -> cells.flatMap { cell -> cell.lines.flatMap { it.block.images() } }
}
private fun Block.images() = (atoms.map { it.view } + view).mapNotNull { each -> (each as? JsonObject)?.takeIf { it["kind"].text == "image" }?.get("src").text }

@Composable
private fun PageInside(inside: TextState.Inside, actions: List<PageMenuItem>) {
    val shell = LocalShell.current
    var isOpen by remember { mutableStateOf(false) }
    Box {
        PressRow(Modifier.testTag("inside:${inside.id}"), onHold = { isOpen = true }.takeIf { actions.isNotEmpty() }, onClick = { shell.open(inside.id) }) {
            PageMark(inside.icon, inside.collection)
            Spacer(Modifier.width(RowSize.gap))
            Text(inside.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        PageMenu(inside.id, actions, isOpen) { isOpen = false }
    }
}
