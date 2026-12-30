package co.lydie.ui.screens.views

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.LydieSheetPhase
import co.lydie.screens.LydieStep
import co.lydie.screens.ViewOptionsAction
import co.lydie.screens.ViewOptionsArranged
import co.lydie.screens.ViewOptionsDirection
import co.lydie.screens.ViewOptionsEdited
import co.lydie.screens.ViewOptionsEffect
import co.lydie.screens.ViewOptionsPage
import co.lydie.screens.ViewOptionsState
import co.lydie.screens.ViewOptionsValue
import co.lydie.ui.R
import co.lydie.ui.logic.beforeWhich
import co.lydie.ui.logic.moved
import co.lydie.ui.logic.placeOf
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PickRow
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.screens.page.icon
import co.lydie.ui.screens.property.DaysPicker
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement

val ViewOptions = Contract("viewOptions", ViewOptionsState.serializer(), ViewOptionsAction.serializer(), ViewOptionsEffect.serializer())

private val side = Modifier.padding(horizontal = RowSize.inset + RowSize.pad)

// What a view shows and in which order, for the person looking at it. `open`: the collection, the view, and a property whose column
// was pressed. State has one page of it at a time.
@Composable
fun ViewOptionsSheet(open: JsonElement) {
    val shell = LocalShell.current
    ScreenView(
        ViewOptions,
        open,
        perform = { effect, _ ->
            when (effect) {
                is ViewOptionsEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                ViewOptionsEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        BackHandler(state.canGoBack) { dispatch(ViewOptionsAction.GoBack) }
        Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (state.canGoBack) IconButton({ dispatch(ViewOptionsAction.GoBack) }, Modifier.padding(start = 4.dp)) { Icon(painterResource(R.drawable.arrow_back), "Back") }
                Box(if (state.canGoBack) Modifier.offset(x = (-12).dp) else Modifier) { SheetTitle(state.title) }
            }
            when (val page = state.page) {
                is ViewOptionsPage.All -> All(page, state.edited, dispatch)
                is ViewOptionsPage.Properties -> for (property in page.properties) PickRow("property:${property.id}", property.name, property.type.icon) {
                    dispatch(ViewOptionsAction.PickProperty(property.id))
                }
                is ViewOptionsPage.Columns -> Arranged(
                    page.columns, { id, shown -> dispatch(ViewOptionsAction.ShowColumn(id, shown)) }, { id, by -> dispatch(ViewOptionsAction.StepColumn(id, by)) },
                ) { id, before -> dispatch(ViewOptionsAction.PlaceColumn(id, before)) }
                is ViewOptionsPage.Grouping -> Grouping(page, dispatch)
                is ViewOptionsPage.Property -> OfProperty(page, dispatch)
                is ViewOptionsPage.Condition -> Condition(state.title, page, dispatch)
                ViewOptionsPage.Unknown -> Message("This needs a newer version of Lydie")
                null -> if (state.phase == LydieSheetPhase.Loading) Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() } else state.message?.let { Message(it) }
            }
        }
    }
}

@Composable
private fun Title(text: String) = Quiet(text, side.padding(top = 14.dp, bottom = 4.dp).semantics { heading() })

@Composable
private fun All(page: ViewOptionsPage.All, edited: ViewOptionsEdited?, dispatch: Dispatch<ViewOptionsAction>) {
    Title("Filter")
    for (filter in page.filters) Entry("filter:${filter.index}", filter.label, null, filter.editable, { dispatch(ViewOptionsAction.OpenFilter(filter.index)) }) {
        dispatch(ViewOptionsAction.RemoveFilter(filter.index))
    }
    if (page.canAddFilter) PickRow("addFilter", "Add a filter", R.drawable.add) { dispatch(ViewOptionsAction.AddFilter) }
    page.filterNote?.let { Quiet(it, side.testTag("filterNote")) }
    Title("Sort")
    for (sort in page.sorts) Entry(
        "sort:${sort.property}", sort.label, if (sort.direction == ViewOptionsDirection.Desc) R.drawable.arrow_downward else R.drawable.arrow_upward, true,
        { dispatch(ViewOptionsAction.TurnSort(sort.property)) },
    ) { dispatch(ViewOptionsAction.RemoveSort(sort.property)) }
    PickRow("addSort", "Add a sort", R.drawable.add) { dispatch(ViewOptionsAction.AddSort) }
    if (page.properties != null || page.grouping != null) Title("Show")
    page.properties?.let { PickRow("columns", it, R.drawable.visibility) { dispatch(ViewOptionsAction.OpenColumns) } }
    page.grouping?.let { PickRow("grouping", it, R.drawable.view_kanban) { dispatch(ViewOptionsAction.OpenGrouping) } }
    if (edited == null) return
    Title("Only you see these changes")
    if (edited.canSave) Box {
        PickRow("save", "Save for everyone", R.drawable.group, isEnabled = !edited.saving) { dispatch(ViewOptionsAction.SaveView) }
        if (edited.saving) CircularProgressIndicator(Modifier.align(Alignment.CenterEnd).padding(end = 20.dp).size(20.dp).semantics { contentDescription = "Saving" }, strokeWidth = 2.dp)
    }
    PickRow("reset", "Reset", R.drawable.undo) { dispatch(ViewOptionsAction.ResetView) }
}

// A filter or a sort: pressed to change it, and taken out with its button.
@Composable
private fun Entry(id: String, label: String, icon: Int?, isEnabled: Boolean, onPress: () -> Unit, onRemove: () -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.weight(1f)) {
        PressRow(Modifier.testTag(id).semantics { contentDescription = label }, isEnabled = isEnabled, onClick = onPress) {
            if (icon != null) Icon(painterResource(icon), null, Modifier.padding(end = RowSize.gap).size(20.dp), Ink.secondary.now)
            Text(label, Modifier.padding(vertical = 8.dp).clearAndSetSemantics {})
        }
    }
    RowButton("Remove $label", onRemove, Modifier.testTag("remove:$id")) { Icon(painterResource(R.drawable.close), null, Modifier.size(20.dp), Ink.secondary.now) }
}

@Composable
private fun OfProperty(page: ViewOptionsPage.Property, dispatch: Dispatch<ViewOptionsAction>) {
    if (page.canSort) for ((id, label, icon) in listOf(
        Triple(ViewOptionsDirection.Asc, "Sort ascending", R.drawable.arrow_upward), Triple(ViewOptionsDirection.Desc, "Sort descending", R.drawable.arrow_downward),
    )) PickRow("sort:${id.name.lowercase()}", label, icon, isSelected = page.sorted == id) { dispatch(ViewOptionsAction.SortProperty(id)) }
    page.filter?.let { PickRow("filter", it, R.drawable.filter_list) { dispatch(ViewOptionsAction.FilterProperty) } }
}

@Composable
private fun Grouping(page: ViewOptionsPage.Grouping, dispatch: Dispatch<ViewOptionsAction>) {
    Title(page.heading)
    page.nothing?.let { PickRow("by:", it.label, isSelected = it.selected) { dispatch(ViewOptionsAction.GroupBy()) } }
    for (property in page.properties) PickRow("by:${property.id}", property.name, property.type.icon, isSelected = property.selected) { dispatch(ViewOptionsAction.GroupBy(property.id)) }
    if (page.buckets.isNotEmpty()) {
        Title("A group for each")
        OneOf(page.buckets.map { it.label to it.selected }) { dispatch(ViewOptionsAction.PickBucket(page.buckets[it].id)) }
    }
    if (page.directions.isNotEmpty()) {
        Title("Order")
        // None of them once the groups were put in an order by hand.
        OneOf(page.directions.map { it.label to it.selected }) { dispatch(ViewOptionsAction.PickDirection(page.directions[it].id)) }
    }
    page.hidesEmpty?.let { hides ->
        Row(
            Modifier.fillMaxWidth().testTag("hidesEmpty").toggleable(hides, role = Role.Switch) { dispatch(ViewOptionsAction.ToggleEmpty) }.then(side).heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Hide empty groups", Modifier.weight(1f))
            Switch(hides, null)
        }
    }
    if (page.groups.isEmpty()) return
    Title(page.groupsHeading)
    Arranged(page.groups, { id, shown -> dispatch(ViewOptionsAction.ShowGroup(id, shown)) }, { id, by -> dispatch(ViewOptionsAction.StepGroup(id, by)) }) { id, before ->
        dispatch(ViewOptionsAction.PlaceGroup(id, before))
    }
}

@Composable
private fun OneOf(parts: List<Pair<String, Boolean>>, onPick: (Int) -> Unit) = SingleChoiceSegmentedButtonRow(side.fillMaxWidth()) {
    parts.forEachIndexed { at, (label, isSelected) ->
        SegmentedButton(isSelected, { onPick(at) }, SegmentedButtonDefaults.itemShape(at, parts.size), Modifier.testTag("part:$label"), icon = {}) { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

private val ARRANGED = 48.dp

// What shows of a view and in which order: its properties, or its groups. A row is taken up by its handle.
@Composable
private fun Arranged(entries: List<ViewOptionsArranged>, onShow: (String, Boolean) -> Unit, onStep: (String, LydieStep) -> Unit, onPlace: (id: String, before: String?) -> Unit) {
    // As the finger left them, until State has it: they would jump back in between.
    var dropped by remember(entries) { mutableStateOf<List<ViewOptionsArranged>?>(null) }
    LaunchedEffect(dropped) {
        delay(400)
        dropped = null
    }
    var held by remember { mutableStateOf<String?>(null) }
    var by by remember { mutableFloatStateOf(0f) }
    val high = with(LocalDensity.current) { ARRANGED.toPx() }
    val shown = dropped ?: entries
    val still = shown.indexOfFirst { it.canMoveUp || it.canMoveDown }.coerceAtLeast(0)
    val from = shown.indexOfFirst { it.id == held }
    val to = if (from < 0) -1 else placeOf(from, by / high, still, shown.size)
    val drops by rememberUpdatedState {
        if (from >= 0 && to != from) {
            onPlace(shown[from].id, shown.map { it.id }.beforeWhich(from, to))
            dropped = shown.moved(from, to)
        }
        held = null
    }
    Column {
        shown.forEachIndexed { at, entry ->
            key(entry.id) {
                val canMove = entry.canMoveUp || entry.canMoveDown
                val away = when {
                    from < 0 -> 0f
                    at == from -> by
                    at in (from + 1)..to -> -high
                    at in to..<from -> high
                    else -> 0f
                }
                Row(Modifier.zIndex(if (at == from) 1f else 0f).graphicsLayer { translationY = away }, verticalAlignment = Alignment.CenterVertically) {
                    Row(
                        Modifier.weight(1f).testTag("arranged:${entry.id}").semantics {
                            contentDescription = entry.label
                            customActions = listOfNotNull(
                                step("Move up", LydieStep.Up.takeIf { entry.canMoveUp }) { onStep(entry.id, it) }, step("Move down", LydieStep.Down.takeIf { entry.canMoveDown }) { onStep(entry.id, it) },
                            )
                        }.toggleable(entry.shown, entry.canToggle, Role.Switch) { onShow(entry.id, it) }.height(ARRANGED).padding(start = RowSize.inset + RowSize.pad, end = 8.dp),
                        Arrangement.spacedBy(RowSize.gap), Alignment.CenterVertically,
                    ) {
                        entry.type?.let { Icon(painterResource(it.icon), null, Modifier.size(20.dp), Ink.secondary.now) }
                        Text(entry.label, Modifier.weight(1f).clearAndSetSemantics {}, if (entry.shown) Ink.text.now else Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Switch(entry.shown, null, enabled = entry.canToggle)
                    }
                    if (!canMove) Box(Modifier.width(48.dp)) else Box(
                        // A screen reader has the row's own actions for it.
                        Modifier.size(48.dp, ARRANGED).clearAndSetSemantics {}.testTag("handle:${entry.id}").pointerInput(entry.id) {
                            detectDragGestures(
                                onDragStart = {
                                    by = 0f
                                    held = entry.id
                                },
                                onDragEnd = { drops() }, onDragCancel = { held = null },
                            ) { change, amount ->
                                change.consume()
                                by += amount.y
                            }
                        },
                        Alignment.Center,
                    ) { Icon(painterResource(R.drawable.drag_handle), null, tint = Ink.tertiary.now) }
                }
            }
        }
    }
}

private fun step(name: String, by: LydieStep?, does: (LydieStep) -> Unit) = by?.let {
    CustomAccessibilityAction(name) {
        does(it)
        true
    }
}

@Composable
private fun Condition(name: String, page: ViewOptionsPage.Condition, dispatch: Dispatch<ViewOptionsAction>) {
    if (page.operators.size > 1) Operators(name, page, dispatch)
    when (val value = page.value) {
        is ViewOptionsValue.Choices -> {
            for (choice in value.choices) PickRow("choice:${choice.id}", choice.label, color = choice.color, isSelected = choice.selected) { dispatch(ViewOptionsAction.PickValue(choice.id)) }
            value.day?.let { day -> DaysPicker(day.selected, null, day.today, side.padding(top = 8.dp)) { dispatch(ViewOptionsAction.PickDay(it)) } }
        }
        is ViewOptionsValue.Text -> key(page.key) { Letters(value, dispatch) }
        ViewOptionsValue.None, ViewOptionsValue.Unknown -> Unit
    }
    if (page.canRemove) PickRow("removeCondition", "Remove this filter", R.drawable.delete, isDestructive = true) { dispatch(ViewOptionsAction.RemoveCondition) }
}

@Composable
private fun Operators(name: String, page: ViewOptionsPage.Condition, dispatch: Dispatch<ViewOptionsAction>) {
    var isOpen by remember { mutableStateOf(false) }
    val now = page.operators.firstOrNull { it.selected }?.label.orEmpty()
    Box {
        PressRow(
            Modifier.testTag("operator").semantics {
                contentDescription = name
                stateDescription = now
            },
            onClick = { isOpen = true },
        ) {
            Text(now, Modifier.weight(1f).clearAndSetSemantics {})
            Icon(painterResource(R.drawable.expand_more), null, Modifier.size(20.dp), Ink.secondary.now)
        }
        DropdownMenu(isOpen, { isOpen = false }) {
            for (operator in page.operators) DropdownMenuItem(
                { Text(operator.label) },
                {
                    isOpen = false
                    dispatch(ViewOptionsAction.PickOperator(operator.id))
                },
                Modifier.testTag("operator:${operator.id}"), trailingIcon = { if (operator.selected) Icon(painterResource(R.drawable.check), null) },
            )
        }
    }
}

@Composable
private fun Letters(value: ViewOptionsValue.Text, dispatch: Dispatch<ViewOptionsAction>) {
    var text by remember { mutableStateOf(value.text) }
    val focus = remember { FocusRequester() }
    val focuses = LocalFocusManager.current
    LaunchedEffect(Unit) { if (text.isEmpty()) focus.requestFocus() }
    OutlinedTextField(
        text,
        onValueChange = {
            if (it != text) {
                text = it
                dispatch(ViewOptionsAction.TypeValue(it))
            }
        },
        side.fillMaxWidth().padding(vertical = 8.dp).focusRequester(focus).testTag("field").semantics { contentDescription = value.label },
        placeholder = { Text(value.placeholder, Modifier.clearAndSetSemantics {}) }, singleLine = true,
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, if (value.number) KeyboardType.Number else KeyboardType.Text, ImeAction.Done),
        keyboardActions = KeyboardActions { focuses.clearFocus() },
    )
}
