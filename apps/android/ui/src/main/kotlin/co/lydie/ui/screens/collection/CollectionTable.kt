package co.lydie.ui.screens.collection

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.WebTheme
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionCell
import co.lydie.screens.CollectionColumn
import co.lydie.screens.CollectionDirection
import co.lydie.screens.CollectionPress
import co.lydie.screens.CollectionTableRow
import co.lydie.screens.LydiePropertyType
import co.lydie.screens.LydieRowMenu
import co.lydie.ui.R
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.Words
import co.lydie.ui.parts.now
import co.lydie.ui.parts.rememberPresses
import co.lydie.ui.screens.page.icon
import co.lydie.ui.shell.Dispatch

// How wide each column is on a phone, and where it starts, right of the title.
data class TableWidths(val title: Dp, val columns: List<Dp>) {
    val starts = columns.runningFold(0.dp) { at, width -> at + width }
    val total get() = starts.last()

    // The columns near the screen, one more on either side than there is room for.
    fun near(from: Dp, room: Dp): IntRange {
        val first = columns.indices.firstOrNull { starts[it + 1] > from } ?: return IntRange.EMPTY
        val last = columns.indices.last { starts[it] < from + room || it == first }
        return (first - 1).coerceAtLeast(0)..(last + 1).coerceAtMost(columns.lastIndex)
    }
}

// What the desktop gives a column nobody set, which is wide for a phone.
private const val UNSET = 180.0

fun tableWidths(titleWidth: Double, columns: List<CollectionColumn>, screen: Dp, fontScale: Float): TableWidths {
    val scale = fontScale.coerceIn(1f, 1.5f)
    val title = if (columns.isEmpty()) screen else titleWidth.dp.coerceAtMost(screen * 0.52f).coerceAtLeast(150.dp)
    return TableWidths(
        title,
        columns.map { column -> ((column.width?.takeIf { it != UNSET }?.dp ?: column.type.width).coerceAtLeast(80.dp) * scale).coerceAtMost(screen * 0.7f) },
    )
}

private val LydiePropertyType.width
    get() = when (this) {
        LydiePropertyType.Checkbox -> 88.dp
        LydiePropertyType.Number -> 108.dp
        LydiePropertyType.UniqueId -> 96.dp
        LydiePropertyType.Date, LydiePropertyType.Select, LydiePropertyType.Status -> 136.dp
        else -> 160.dp
    }

// Rows and columns as on the desktop. The titles stand still at the side; what is right of them scrolls sideways together.
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CollectionTable(
    table: CollectionBody.Table, items: ListItems, slots: RowSlots<CollectionTableRow>, menus: Map<String, LydieRowMenu>, list: LazyListState,
    dispatch: Dispatch<CollectionAction>, above: @Composable () -> Unit, below: LazyListScope.() -> Unit,
) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val density = LocalDensity.current
    val screen = maxWidth
    val sideways = rememberScrollState()
    val widths = remember(table.titleWidth, table.columns, screen, density.fontScale) { tableWidths(table.titleWidth, table.columns, screen, density.fontScale) }
    val near by remember(widths) { derivedStateOf { widths.near(with(density) { sideways.value.toDp() }, screen - widths.title) } }
    val columns = table.columns
    LazyColumn(Modifier.fillMaxSize().testTag("list"), list, contentPadding = under) {
        item("above") { above() }
        stickyHeader("columns") { ColumnNames(table, widths, sideways, dispatch) }
        items(items.size, items::key, { if (items.section(it) == null) "row" else "section" }) { index ->
            val section = items.section(index)
            if (section != null) GroupHeader(section, table.canAddToSection, dispatch)
            else TableRow(slots.at(items.position(index)), columns, widths, near, sideways, menus, dispatch)
        }
        below()
    }
}

@Composable
private fun Modifier.ruled(isAcross: Boolean = false, isDown: Boolean = false): Modifier {
    val ink = Ink.border.now
    return drawBehind {
        if (isAcross) drawLine(ink, Offset(0f, size.height), Offset(size.width, size.height))
        if (isDown) drawLine(ink, Offset(size.width, 0f), Offset(size.width, size.height))
    }
}

@Composable
private fun ColumnNames(table: CollectionBody.Table, widths: TableWidths, sideways: ScrollState, dispatch: Dispatch<CollectionAction>) =
    Row(Modifier.fillMaxWidth().height(rowHeight(false)).background(Ink.surface.now).ruled(isAcross = true)) {
        val style = MaterialTheme.typography.bodySmall
        Box(Modifier.width(widths.title).fillMaxHeight().ruled(isDown = true).padding(start = 20.dp, end = 10.dp), Alignment.CenterStart) {
            Text(table.titleName, Modifier.testTag("column:title").semantics { heading() }, Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = style)
        }
        Row(Modifier.weight(1f).horizontalScroll(sideways)) {
            table.columns.forEachIndexed { at, column ->
                val order = when (column.sorted) {
                    CollectionDirection.Asc -> ", ascending"
                    CollectionDirection.Desc -> ", descending"
                    else -> ""
                }
                Row(
                    Modifier.width(widths.columns[at]).fillMaxHeight().ruled(isDown = true).testTag("column:${column.id}").semantics { contentDescription = column.name + order }
                        .clickable(column.type != LydiePropertyType.Button, role = Role.Button) { dispatch(CollectionAction.ShowOptions(column.id)) }.padding(horizontal = 10.dp),
                    Arrangement.spacedBy(6.dp),
                    Alignment.CenterVertically,
                ) {
                    Icon(painterResource(column.type.icon), null, Modifier.size(16.dp), Ink.tertiary.now)
                    Text(column.name, Modifier.weight(1f, fill = false), Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = style)
                    if (order.isNotEmpty()) Icon(painterResource(if (column.sorted == CollectionDirection.Asc) R.drawable.arrow_upward else R.drawable.arrow_downward), null, Modifier.size(14.dp), Ink.secondary.now)
                }
            }
        }
    }

@Composable
private fun TableRow(
    slot: State<CollectionTableRow?>, columns: List<CollectionColumn>, widths: TableWidths, near: IntRange, sideways: ScrollState, menus: Map<String, LydieRowMenu>,
    dispatch: Dispatch<CollectionAction>,
) {
    val row = slot.value
    Row(Modifier.fillMaxWidth().height(rowHeight(false)).ruled(isAcross = true)) {
        Box(Modifier.width(widths.title).fillMaxHeight().ruled(isDown = true), Alignment.CenterStart) {
            if (row == null) WaitingBar(widths.title * 0.6f, Modifier.padding(start = 20.dp))
            else HeldPage(row.id, row.title, menus[row.menu]?.actions.orEmpty(), dispatch, Modifier.fillMaxSize().padding(start = 20.dp, end = 10.dp)) {
                row.icon?.let { PageMark(it, false) }
                Text(row.title, Modifier.weight(1f), fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            }
        }
        Box(Modifier.weight(1f).fillMaxHeight().horizontalScroll(sideways)) {
            Box(Modifier.width(widths.total).fillMaxHeight()) {
                for (at in near) {
                    val cell = row?.cells?.getOrNull(at)
                    val place = Modifier.offset(x = widths.starts[at]).width(widths.columns[at]).fillMaxHeight().ruled(isDown = true)
                    if (row == null || cell == null) Box(place, Alignment.CenterStart) { WaitingBar(widths.columns[at] * 0.6f, Modifier.padding(horizontal = 10.dp)) }
                    else Cell(row, columns[at], cell, dispatch, place)
                }
            }
        }
    }
}

@Composable
private fun Cell(row: CollectionTableRow, column: CollectionColumn, cell: CollectionCell, dispatch: Dispatch<CollectionAction>, place: Modifier) {
    val said = when (column.type) {
        LydiePropertyType.Checkbox -> if (cell.checked) "checked" else "not checked"
        LydiePropertyType.Button -> if (cell.busy) "running" else column.button ?: column.name
        else -> if (cell.values.isEmpty()) "empty" else cell.values.joinToString { it.text }
    }
    val isButton = column.type == LydiePropertyType.Button
    Box(
        place.testTag("cell:${row.id}:${column.id}").semantics {
            contentDescription = "${column.name} of ${row.title}"
            stateDescription = said
        }.clickable(
            rememberPresses { if (column.press == CollectionPress.Open) dispatch(CollectionAction.PressPage(row.id)) }, ripple(),
            enabled = !isButton || (column.enabled && !cell.busy), role = if (column.press == CollectionPress.Toggle) Role.Checkbox else Role.Button,
        ) { dispatch(CollectionAction.PressCell(row.id, column.id)) }.padding(horizontal = 10.dp),
        Alignment.CenterStart,
    ) {
        when (column.type) {
            LydiePropertyType.Checkbox -> Checkbox(cell.checked, null)
            LydiePropertyType.Button -> Row(
                Modifier.background(Ink.pressed.now, RoundedCornerShape(WebTheme.Radius.md)).padding(horizontal = 10.dp, vertical = 5.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically,
            ) {
                if (cell.busy) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 2.dp)
                Text(column.button ?: column.name, color = if (column.enabled) Ink.text.now else Ink.tertiary.now, maxLines = 1, style = MaterialTheme.typography.bodySmall)
            }
            else -> Words(cell.values, isStrong = true, style = MaterialTheme.typography.bodyMedium)
        }
    }
}
