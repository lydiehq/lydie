package co.lydie.ui.screens.collection

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FloatingActionButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionEffect
import co.lydie.screens.CollectionPhase
import co.lydie.screens.CollectionRow
import co.lydie.screens.CollectionScreenPhase
import co.lydie.screens.CollectionState
import co.lydie.screens.CollectionTableRow
import co.lydie.screens.LydieColor
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.LydieViewType
import co.lydie.ui.R
import co.lydie.ui.parts.Floating
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.SearchRow
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.parts.option
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.serialization.json.JsonPrimitive

val Collection = Contract("collection", CollectionState.serializer(), CollectionAction.serializer(), CollectionEffect.serializer())

// The pages of a collection, under the head of the page it is.
@Composable
fun CollectionScreen(id: String, list: LazyListState = rememberLazyListState(), head: @Composable () -> Unit = {}) {
    val shell = LocalShell.current
    // The period the core asked a calendar to show, until it does.
    val goal = remember { mutableStateOf<Int?>(null) }
    ScreenView(
        Collection,
        JsonPrimitive(id),
        perform = { effect, _ ->
            when (effect) {
                is CollectionEffect.OpenPage -> shell.open(effect.page, effect.isNew)
                is CollectionEffect.PreparePage -> Unit
                is CollectionEffect.EditValue -> shell.present(Route.EditProperty(effect.page, effect.property))
                CollectionEffect.ShowViews -> shell.present(Route.CollectionViews(id))
                is CollectionEffect.ShowOptions -> shell.present(Route.ViewOptions(id, effect.view, effect.property))
                is CollectionEffect.ChooseColumn -> shell.present(Route.MoveCard(id, effect.view, effect.card, effect.from))
                is CollectionEffect.Haptic -> shell.feel(effect.style)
                is CollectionEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                is CollectionEffect.ScrollToPeriod -> goal.value = effect.period
                CollectionEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Box(Modifier.fillMaxSize()) {
            when (state.phase) {
                CollectionScreenPhase.Loading -> Column {
                    head()
                    Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() }
                }
                CollectionScreenPhase.Ready -> key(state.view) { Body(state, dispatch, list, goal, head) }
                else -> Message(state.message ?: "This collection is no longer here")
            }
            if (state.canAdd) Floating { NewButton(state, dispatch) }
        }
    }
}

// What stands over the pages, as the first items of their list.
private const val ABOVE = 1

@Composable
private fun Body(state: CollectionState, dispatch: Dispatch<CollectionAction>, list: LazyListState, goal: MutableState<Int?>, head: @Composable () -> Unit) {
    val above = @Composable {
        Column {
            head()
            ViewBar(state, dispatch)
        }
    }
    val menus = remember(state.menus) { state.menus.associateBy(LydieRowMenu::id) }
    when (val body = state.body) {
        is CollectionBody.List -> {
            val items = remember(body.grouped, body.total, body.sections) { listItems(body.grouped, body.total, body.sections) }
            val slots = remember { RowSlots(CollectionRow::position) }
            remember(body.rows, items) { slots.take(body.rows, items) }
            ShowsItems(list, items.size, ABOVE, dispatch)
            LazyColumn(Modifier.fillMaxSize().testTag("list"), list, contentPadding = under) {
                item("above") { above() }
                listRows(items, slots, body, state.canAdd, menus, dispatch)
                Below(body.phase, items.size, body.message, body.canAdd, dispatch)
            }
        }
        is CollectionBody.Table -> {
            val items = remember(body.grouped, body.total, body.sections) { listItems(body.grouped, body.total, body.sections) }
            val slots = remember { RowSlots(CollectionTableRow::position) }
            remember(body.rows, items) { slots.take(body.rows, items) }
            // The names of the columns are an item of their own.
            ShowsItems(list, items.size, ABOVE + 1, dispatch)
            CollectionTable(body, items, slots, menus, list, dispatch, above) { Below(body.phase, items.size, body.message, body.canAdd, dispatch) }
        }
        CollectionBody.None -> above()
        is CollectionBody.Board -> CollectionBoard(body, menus, dispatch, above)
        is CollectionBody.Calendar -> CollectionCalendar(body, state.canAdd, menus, list, goal.value, { goal.value = null }, dispatch, above)
        is CollectionBody.Chart -> CollectionChart(body, above)
        CollectionBody.Unknown -> Message("This view needs a newer version of Lydie")
    }
}

// Room for the button that floats.
internal val under = PaddingValues(bottom = 96.dp)

// Says which of the items are at least partly on screen as the list scrolls.
@Composable
private fun ShowsItems(list: LazyListState, count: Int, above: Int, says: Dispatch<CollectionAction>) {
    val size by rememberUpdatedState(count)
    val dispatch by rememberUpdatedState(says)
    LaunchedEffect(list) {
        snapshotFlow {
            val shown = list.layoutInfo.visibleItemsInfo
            val first = shown.firstOrNull { it.index >= above && it.offset + it.size > 0 }?.index
            if (first == null) 0..-1 else (first - above).coerceAtMost(size)..(shown.last().index - above).coerceAtMost(size - 1)
        }.distinctUntilChanged().collect { dispatch(CollectionAction.ShowItems(it.first, maxOf(it.first, it.last + 1))) }
    }
}

internal fun LazyListScope.Below(phase: CollectionPhase, count: Int, message: String?, canAdd: Boolean, dispatch: Dispatch<CollectionAction>) {
    if (phase == CollectionPhase.Loading) item("loading") { Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() } }
    if (count == 0 && message != null) item("message") { Message(message) }
    if (canAdd) item("new") {
        PressRow(Modifier.semantics { contentDescription = "New page" }, onClick = { dispatch(CollectionAction.NewPage()) }) {
            Icon(painterResource(R.drawable.add), null, Modifier.padding(end = 8.dp).size(20.dp), Ink.secondary.now)
            Quiet("New page")
        }
    }
}

// Which view is open, and what narrows and orders it.
@Composable
private fun ViewBar(state: CollectionState, dispatch: Dispatch<CollectionAction>) {
    val view = state.views.firstOrNull { it.id == state.view } ?: return
    var isSearching by rememberSaveable { mutableStateOf(state.search.isNotEmpty()) }
    Column(Modifier.padding(bottom = 8.dp)) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Surface(
                onClick = { dispatch(CollectionAction.ShowViews) }, Modifier.testTag("view").semantics { contentDescription = "View: ${view.name}" },
                enabled = state.views.size > 1, CircleShape, Ink.pressed.now,
            ) {
                Row(Modifier.heightIn(min = 36.dp).padding(horizontal = 13.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) {
                    Icon(painterResource(view.type.icon), null, Modifier.size(18.dp), Ink.secondary.now)
                    Text(view.name, color = Ink.text.now, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                    if (state.views.size > 1) Icon(painterResource(R.drawable.expand_more), null, Modifier.size(16.dp), Ink.secondary.now)
                }
            }
            Box(Modifier.weight(1f))
            RowButton("Search this collection", { isSearching = !isSearching }) { Icon(painterResource(R.drawable.search), null, Modifier.size(22.dp), Ink.secondary.now) }
            val ink = if (state.narrowing.isEmpty()) Ink.secondary.now else LydieColor.Blue.option.mark
            RowButton("View options", { dispatch(CollectionAction.ShowOptions()) }, Modifier.testTag("options").semantics { stateDescription = state.narrowing.joinToString() }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(painterResource(R.drawable.tune), null, Modifier.size(22.dp), ink)
                    if (state.narrowing.isNotEmpty()) Text("${state.narrowing.size}", color = ink, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        if (isSearching) SearchRow(state.search, "Search", Modifier.padding(top = 4.dp), isFocused = true) { dispatch(CollectionAction.Search(it)) }
        if (state.edited) Row(Modifier.padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Quiet("Only you see it this way", Modifier.weight(1f))
            if (state.canSave) TextButton(onClick = { dispatch(CollectionAction.SaveView) }) { Text("Save for everyone") }
            TextButton(onClick = { dispatch(CollectionAction.ResetView) }, Modifier.semantics { contentDescription = "Reset the view" }) { Text("Reset") }
        }
    }
}

// A tap makes a page as the collection does; held, it offers the templates. Material's own button takes no hold.
@Composable
private fun NewButton(state: CollectionState, dispatch: Dispatch<CollectionAction>) = Box {
    var isOpen by remember { mutableStateOf(false) }
    val new = { dispatch(CollectionAction.NewPage()) }
    val shape = FloatingActionButtonDefaults.shape
    Surface(Modifier.clip(shape), shape, MaterialTheme.colorScheme.primaryContainer, shadowElevation = 6.dp) {
        Box(
            Modifier.size(56.dp).semantics { contentDescription = "New page in this collection" }.combinedClickable(
                role = Role.Button, onLongClickLabel = "Templates".takeIf { state.templates.isNotEmpty() },
                onLongClick = { isOpen = true }.takeIf { state.templates.isNotEmpty() }, onClick = new,
            ),
            Alignment.Center,
        ) { Icon(painterResource(R.drawable.add), null) }
    }
    DropdownMenu(isOpen, { isOpen = false }) {
        for (template in state.templates) DropdownMenuItem(
            text = { Text(template.name) },
            onClick = {
                isOpen = false
                dispatch(CollectionAction.NewPage(template = template.id))
            },
            trailingIcon = if (template.isDefault) ({ Icon(painterResource(R.drawable.check), "The default") }) else null,
        )
    }
}

internal val LydieViewType.icon
    get() = when (this) {
        LydieViewType.Table -> R.drawable.table_rows
        LydieViewType.Board -> R.drawable.view_kanban
        LydieViewType.List, LydieViewType.Unknown -> R.drawable.list
        LydieViewType.Calendar -> R.drawable.calendar_month
        LydieViewType.Chart -> R.drawable.bar_chart
    }
