package co.lydie.ui.screens.move

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.LydiePageHit
import co.lydie.screens.MovePageAction
import co.lydie.screens.MovePageEffect
import co.lydie.screens.MovePageEntry
import co.lydie.screens.MovePagePhase
import co.lydie.screens.MovePageState
import co.lydie.ui.parts.Again
import co.lydie.ui.parts.Heading
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.MoreRow
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.PickRow
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.SearchRow
import co.lydie.ui.parts.Toggle
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonPrimitive

val MovePage = Contract("movePage", MovePageState.serializer(), MovePageAction.serializer(), MovePageEffect.serializer())

// Picking where a page goes: the tree, or the pages found by name.
@Composable
fun MovePageSheet(id: String) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    ScreenView(
        MovePage,
        JsonPrimitive(id),
        perform = { effect, dispatch ->
            when (effect) {
                MovePageEffect.Close -> shell.dismiss(place)
                is MovePageEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(MovePageAction.Answer(effect.ask, it)) }
                is MovePageEffect.Toast -> shell.say(
                    Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key, effect.undo?.label) {
                        effect.undo?.let { dispatch(MovePageAction.UndoStep(it.step)) }
                    },
                )
                MovePageEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().imePadding(), Arrangement.spacedBy(8.dp)) {
            SheetTitle("Move to") {
                if (state.moving) CircularProgressIndicator(Modifier.size(20.dp).semantics { contentDescription = "Moving" }, strokeWidth = 2.dp)
            }
            SearchRow(state.search, "Search pages") { dispatch(MovePageAction.Search(it)) }
            Places(state, dispatch)
        }
    }
}

@Composable
fun SheetTitle(title: String, beside: @Composable () -> Unit = {}) = Row(Modifier.padding(horizontal = RowSize.inset + RowSize.pad), verticalAlignment = Alignment.CenterVertically) {
    Text(title, Modifier.weight(1f).semantics { heading() }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge)
    beside()
}

// While a move is on its way nothing else is picked.
@Composable
private fun Places(state: MovePageState, dispatch: Dispatch<MovePageAction>) = LazyColumn(Modifier.testTag("list"), contentPadding = PaddingValues(bottom = 24.dp)) {
    // For a moment State can have a page at two places (HomeScreen.kt).
    val drawn = HashSet<String>()
    for (section in state.sections) {
        section.title?.let { title ->
            item("section:${section.id}") { Heading(section.id, title, section.collapsed) { dispatch(MovePageAction.ToggleSection(section.id)) } }
        }
        section.top?.let { top ->
            item("top:${section.id}") { PickRow("top:${section.id}", top.label, isSelected = top.selected, isEnabled = !state.moving) { dispatch(MovePageAction.PickTop(section.id)) } }
        }
        for (entry in section.entries) when (entry) {
            is MovePageEntry.Page -> if (drawn.add(entry.id)) item("page:${entry.id}") { PlaceRow(entry, state.moving, dispatch) }
            is MovePageEntry.More -> item("more:${entry.id}") { MoreRow(entry.id, entry.depth) { dispatch(MovePageAction.ShowMore(entry.id)) } }
            MovePageEntry.Unknown -> Unit
        }
    }
    items(state.found, key = { "found:${it.id}" }) { FoundRow(it, state.moving, dispatch) }
    state.message?.let { message -> item("message") { Message(message) } }
    state.retry?.let { retry -> item("retry") { Again(retry) { dispatch(MovePageAction.Retry) } } }
    if (state.phase == MovePagePhase.Loading && state.search.isEmpty() && state.sections.isEmpty()) item("loading") {
        Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() }
    }
}

@Composable
private fun PlaceRow(page: MovePageEntry.Page, isMoving: Boolean, dispatch: Dispatch<MovePageAction>) = Box {
    PressRow(
        Modifier.testTag("page:${page.id}").alpha(if (page.disabled) 0.4f else 1f), page.depth,
        isEnabled = !page.disabled && !isMoving, onClick = { dispatch(MovePageAction.PickPage(page.id)) },
    ) {
        PageMark(page.icon, page.collection)
        Spacer(Modifier.width(RowSize.gap))
        Text(page.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (page.expanded != null) Spacer(Modifier.width(RowSize.height - RowSize.pad))
    }
    page.expanded?.let { isExpanded -> Toggle(page.id, page.title, isExpanded, Modifier.align(Alignment.CenterEnd)) { dispatch(MovePageAction.TogglePage(page.id)) } }
}

@Composable
private fun FoundRow(hit: LydiePageHit, isMoving: Boolean, dispatch: Dispatch<MovePageAction>) = PressRow(
    Modifier.testTag("page:${hit.id}").semantics { contentDescription = listOfNotNull(hit.title, hit.where).joinToString() },
    isEnabled = !isMoving, onClick = { dispatch(MovePageAction.PickPage(hit.id)) },
) {
    PageMark(hit.icon, hit.collection)
    Spacer(Modifier.width(RowSize.gap))
    Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
        Text(hit.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
        hit.where?.let { Text(it, color = Ink.tertiary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall) }
    }
}
