package co.lydie.ui.screens.collection

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.design.WebTheme
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionCheck
import co.lydie.screens.CollectionRow
import co.lydie.screens.CollectionSection
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.PageMenuItem
import co.lydie.ui.R
import co.lydie.ui.parts.Chevron
import co.lydie.ui.parts.Chip
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.Words
import co.lydie.ui.parts.now
import co.lydie.ui.parts.rememberPresses
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.PageMenu
import co.lydie.ui.shell.menuActions

// All rows of a view are as high as each other: a place that is not read yet takes the room of the page that comes.
@Composable
internal fun rowHeight(hasSecondLine: Boolean): Dp {
    val density = LocalDensity.current
    return with(density) { 24.dp + (if (hasSecondLine) 46f else 22f).dp * density.fontScale }.coerceAtLeast(RowSize.height)
}

internal fun LazyListScope.listRows(
    items: ListItems, slots: RowSlots<CollectionRow>, list: CollectionBody.List, canEdit: Boolean, menus: Map<String, LydieRowMenu>, dispatch: Dispatch<CollectionAction>,
) = items(items.size, items::key, { if (items.section(it) == null) "row" else "section" }) { index ->
    val section = items.section(index)
    if (section != null) GroupHeader(section, list.canAddToSection, dispatch)
    else ListRow(slots.at(items.position(index)), list.check, list.hasValues, canEdit, menus, dispatch)
}

@Composable
internal fun GroupHeader(section: CollectionSection, canAdd: Boolean, dispatch: Dispatch<CollectionAction>, modifier: Modifier = Modifier) =
    Row(modifier.fillMaxWidth().height(rowHeight(false)), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).fillMaxHeight().testTag("section:${section.id}").semantics {
                contentDescription = "${section.label}, ${section.count}"
                stateDescription = if (section.collapsed) "collapsed" else "expanded"
            }.clickable { dispatch(CollectionAction.ToggleSection(section.id)) }.padding(start = 20.dp),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
        ) {
            val style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold)
            val color = section.color
            if (color == null) Text(section.label, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis, style = style) else Chip(section.label, color, style)
            Text("${section.count}", color = Ink.secondary.now, style = MaterialTheme.typography.bodyMedium)
            Chevron(!section.collapsed, 18.dp)
        }
        if (canAdd) RowButton("New page in ${section.label}", { dispatch(CollectionAction.NewPage(section.id)) }) {
            Icon(painterResource(R.drawable.add), null, Modifier.size(20.dp), Ink.secondary.now)
        }
    }

@Composable
internal fun WaitingBar(width: Dp, modifier: Modifier = Modifier) = Box(modifier.size(width, 12.dp).background(Ink.pressed.now, RoundedCornerShape(WebTheme.Radius.sm)))

// `slot`: empty until its part of the view is read.
@Composable
internal fun ListRow(slot: State<CollectionRow?>, check: CollectionCheck?, hasValues: Boolean, canEdit: Boolean, menus: Map<String, LydieRowMenu>, dispatch: Dispatch<CollectionAction>) {
    val row = slot.value
    Row(Modifier.fillMaxWidth().height(rowHeight(hasValues)), verticalAlignment = Alignment.CenterVertically) {
        if (row == null) return@Row WaitingBar(200.dp, Modifier.padding(start = 20.dp))
        if (check != null) Box(
            Modifier.fillMaxHeight().testTag("check:${row.id}").semantics { contentDescription = check.name }
                .toggleable(row.checked, canEdit, Role.Checkbox) { dispatch(CollectionAction.PressCell(row.id, check.id)) }.padding(start = 20.dp, end = 10.dp),
            Alignment.Center,
        ) { Checkbox(row.checked, null, enabled = canEdit) }
        val said = remember(row) { (listOf(row.title) + row.values.map { it.text }).joinToString() }
        HeldPage(row.id, said, menus[row.menu]?.actions.orEmpty(), dispatch, Modifier.weight(1f).fillMaxHeight().padding(start = if (check == null) 20.dp else 0.dp, end = 20.dp)) {
            row.icon?.let { PageMark(it, false) }
            Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                Text(row.title, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (row.values.isNotEmpty()) Words(row.values, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

// A page in a collection: pressed it opens, held it offers its menu.
@Composable
internal fun HeldPage(
    page: String, said: String, actions: List<PageMenuItem>, dispatch: Dispatch<CollectionAction>, inside: Modifier, content: @Composable RowScope.() -> Unit,
) {
    val shell = LocalShell.current
    var isOpen by remember { mutableStateOf(false) }
    val spoken = remember(page, actions) { menuActions(page, actions, shell) }
    Box {
        Row(
            Modifier.testTag("row:$page").semantics {
                contentDescription = said
                customActions = spoken
            }.combinedClickable(
                rememberPresses { dispatch(CollectionAction.PressPage(page)) }, ripple(), role = Role.Button,
                onLongClickLabel = "Show menu", onLongClick = { isOpen = true }, onClick = { dispatch(CollectionAction.OpenPage(page)) },
            ).then(inside),
            Arrangement.spacedBy(8.dp),
            Alignment.CenterVertically,
            content,
        )
        PageMenu(page, actions, isOpen) { isOpen = false }
    }
}
