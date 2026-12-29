package co.lydie.ui.screens.home

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.HomeAction
import co.lydie.screens.HomeEffect
import co.lydie.screens.HomeEntry
import co.lydie.screens.HomePhase
import co.lydie.screens.HomeSection
import co.lydie.screens.HomeSectionKind
import co.lydie.screens.HomeState
import co.lydie.screens.LydiePageKind
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.LydieStep
import co.lydie.screens.PageMenuItem
import co.lydie.ui.R
import co.lydie.ui.parts.Page
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.markWidth
import co.lydie.ui.parts.now
import co.lydie.ui.parts.touchTarget
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.PageMenu
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import co.lydie.ui.shell.menuActions
import kotlin.math.roundToInt

val Home = Contract("home", HomeState.serializer(), HomeAction.serializer(), HomeEffect.serializer())

@Composable
fun HomeScreen() {
    val shell = LocalShell.current
    ScreenView(
        Home,
        perform = { effect, dispatch ->
            when (effect) {
                is HomeEffect.OpenPage -> shell.open(effect.page, effect.isNew)
                // Nothing reads a page ahead before there is one to show.
                is HomeEffect.PreparePage -> Unit
                HomeEffect.OpenInbox -> shell.go(Route.Inbox)
                HomeEffect.OpenTrash -> shell.go(Route.Trash)
                HomeEffect.OpenWorkspaces -> shell.present(Route.Workspaces)
                is HomeEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(HomeAction.Answer(effect.ask, it)) }
                is HomeEffect.Toast -> shell.say(
                    Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key, effect.undo?.label) {
                        effect.undo?.let { dispatch(HomeAction.UndoStep(it.step)) }
                    },
                )
                is HomeEffect.Haptic -> shell.feel(effect.style)
                HomeEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Page(
            state.title,
            isLarge = true,
            leading = {
                if (state.canSwitch) IconButton(onClick = { dispatch(HomeAction.OpenWorkspaces) }) { Icon(painterResource(R.drawable.account_circle), "Workspaces") }
            },
            actions = {
                state.inbox?.let { inbox ->
                    val label = if (inbox.badge == null) "Inbox" else "Inbox, ${inbox.unread} unread"
                    IconButton(onClick = { dispatch(HomeAction.OpenInbox) }, Modifier.semantics { contentDescription = label }) {
                        BadgedBox(badge = { inbox.badge?.let { Badge { Text(it) } } }) { Icon(painterResource(R.drawable.inbox), null) }
                    }
                }
            },
            floating = { FloatingActionButton(onClick = { dispatch(HomeAction.NewPage()) }) { Icon(painterResource(R.drawable.edit_square), "New page") } },
        ) { HomeList(state, dispatch, it) }
    }
}

@Composable
private fun HomeList(state: HomeState, dispatch: Dispatch<HomeAction>, padding: PaddingValues) {
    val list = rememberLazyListState()
    val drag = remember(list) { TreeDrag(list) }
    val haptics = LocalHapticFeedback.current
    val menus = remember(state.menus) { state.menus.associateBy(LydieRowMenu::id) }
    val items = remember(state.sections) { treeItems(state.sections) }
    SideEffect { drag.items = items }
    drag.Pulling()

    Box(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("list").holdsPages(
                list, drag,
                onHold = { haptics.performHapticFeedback(HapticFeedbackType.LongPress) },
                onDrop = { page, to -> dispatch(HomeAction.DropPage(page.id, to.section, to.parent, to.before, to.after)) },
            ),
            list,
            // The last row clear of the button that floats.
            PaddingValues(bottom = padding.calculateBottomPadding() + 88.dp),
        ) {
            state.notice?.let { notice ->
                item("notice") {
                    PressRow(Modifier.testTag("notice"), isEnabled = notice.pressable, onClick = { dispatch(HomeAction.OpenNotice) }) { Quiet(notice.text) }
                }
            }
            // For a moment State can have a page at the place it left and at its new one, and Compose ends an app that uses
            // a key twice.
            val drawn = HashSet<String>()
            for (section in state.sections) {
                section.title?.let { title -> item("section:${section.id}") { SectionHeading(section, title, dispatch, Modifier.line(drag, "section:${section.id}")) } }
                section.message?.let { message ->
                    item("empty:${section.id}") {
                        Quiet(message, Modifier.line(drag, "empty:${section.id}").padding(horizontal = RowSize.inset + RowSize.pad, vertical = 12.dp).testTag("empty:${section.id}"))
                    }
                }
                if (section.kind == HomeSectionKind.Jump) {
                    val pages = section.entries.filterIsInstance<HomeEntry.Page>()
                    if (pages.isNotEmpty()) item("jump:${section.id}") { JumpBackIn(pages, menus, dispatch) }
                    continue
                }
                val kind = if (section.kind == HomeSectionKind.Pages) "page" else "favorite"
                for (entry in section.entries) when (entry) {
                    is HomeEntry.Page -> if (drawn.add("$kind:${entry.id}")) item("$kind:${entry.id}") {
                        TreeRow(entry, "$kind:${entry.id}", menus[entry.menu]?.actions.orEmpty(), dispatch, drag, Modifier.line(drag, "$kind:${entry.id}"))
                    }
                    is HomeEntry.More -> item("more:${entry.id}") {
                        PressRow(Modifier.line(drag, "more:${entry.id}").testTag("more:${entry.id}"), entry.depth, onClick = { dispatch(HomeAction.ShowMore(entry.id)) }) {
                            Quiet("Show more", Modifier.padding(start = markWidth() + RowSize.gap))
                        }
                    }
                    HomeEntry.Unknown -> Unit
                }
            }
            state.message?.let { message ->
                item("message") { Quiet(message, Modifier.fillMaxWidth().padding(start = 32.dp, end = 32.dp, top = 48.dp).testTag("message"), TextAlign.Center) }
            }
            if (state.phase != HomePhase.Loading) item("trash") {
                PressRow(Modifier.padding(top = 16.dp).testTag("trash"), onClick = { dispatch(HomeAction.OpenTrash) }) {
                    Icon(painterResource(R.drawable.delete), null, Modifier.size(markWidth()), Ink.secondary.now)
                    Spacer(Modifier.width(RowSize.gap))
                    Text("Trash", color = Ink.secondary.now)
                }
            }
        }
        Carried(state.sections, drag, list)
    }
}

@Composable
private fun Quiet(text: String, modifier: Modifier = Modifier, align: TextAlign? = null) =
    Text(text, modifier, Ink.secondary.now, style = MaterialTheme.typography.bodyMedium, textAlign = align)

private fun startOf(depth: Int): Dp = RowSize.pad + RowSize.indent * depth.coerceAtMost(RowSize.deepest)

// A row to press: an inset, rounded ground, and what is said as a finger comes down on it.
@Composable
private fun PressRow(
    modifier: Modifier = Modifier,
    depth: Int = 0,
    isSelected: Boolean = false,
    isEnabled: Boolean = true,
    onPress: () -> Unit = {},
    onClick: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) = Row(
    Modifier.fillMaxWidth().padding(horizontal = RowSize.inset, vertical = 1.dp).clip(RoundedCornerShape(RowSize.radius))
        .background(if (isSelected) Ink.rowSelected.now else Ink.surface.now).then(modifier)
        .clickable(rememberPresses(onPress), ripple(), isEnabled, role = Role.Button, onClick = onClick)
        .heightIn(min = touchTarget).padding(start = startOf(depth), end = RowSize.pad),
    verticalAlignment = Alignment.CenterVertically,
    content = content,
)

@Composable
private fun rememberPresses(onPress: () -> Unit): MutableInteractionSource {
    val presses = remember { MutableInteractionSource() }
    val says by rememberUpdatedState(onPress)
    LaunchedEffect(presses) { presses.interactions.collect { if (it is PressInteraction.Press) says() } }
    return presses
}

@Composable
private fun Chevron(isOpen: Boolean, size: Dp) {
    val turn by animateFloatAsState(if (isOpen) 90f else 0f, label = "chevron")
    Icon(painterResource(R.drawable.chevron_right), null, Modifier.size(size).rotate(turn), Ink.tertiary.now)
}

// The heading of a part of the list, which closes it.
@Composable
private fun SectionHeading(section: HomeSection, title: String, dispatch: Dispatch<HomeAction>, modifier: Modifier) =
    Row(modifier.fillMaxWidth().padding(start = RowSize.inset, end = RowSize.inset, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clip(RoundedCornerShape(RowSize.radius)).testTag("section:${section.id}")
                .semantics {
                    heading()
                    stateDescription = if (section.collapsed) "collapsed" else "expanded"
                }
                .clickable { dispatch(HomeAction.ToggleSection(section.id)) }.heightIn(min = touchTarget).padding(start = RowSize.pad),
            Arrangement.spacedBy(2.dp),
            Alignment.CenterVertically,
        ) {
            Text(title, Modifier.weight(1f, fill = false), Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleSmall)
            Chevron(!section.collapsed, 18.dp)
        }
        if (section.canAdd) IconButton(onClick = { dispatch(HomeAction.NewPage(section.id)) }) {
            Icon(painterResource(R.drawable.add), "New page in $title", Modifier.size(20.dp), Ink.secondary.now)
        }
    }

@Composable
private fun TreeRow(page: HomeEntry.Page, key: String, actions: List<PageMenuItem>, dispatch: Dispatch<HomeAction>, drag: TreeDrag, modifier: Modifier) {
    val shell = LocalShell.current
    val expanded = page.expanded
    // A favorite stands in its section too, but its place is in the tree.
    val isInTree = key.startsWith("page:")
    val spoken = remember(page.id, actions, isInTree) {
        fun step(name: String, by: LydieStep) = CustomAccessibilityAction(name) {
            dispatch(HomeAction.StepPage(page.id, by))
            true
        }
        menuActions(page.id, actions, shell) + if (isInTree) listOf(step("Move up", LydieStep.Up), step("Move down", LydieStep.Down)) else emptyList()
    }
    Box(modifier.alpha(if (isInTree && drag.dragged?.id == page.id) 0.4f else 1f)) {
        PressRow(
            Modifier.testTag(key).semantics {
                customActions = spoken
                onLongClick("Show menu") {
                    drag.menu = key
                    true
                }
            },
            page.depth,
            isSelected = drag.target?.mark == Mark.Into(key),
            onPress = { dispatch(HomeAction.PressPage(page.id)) },
            onClick = { dispatch(HomeAction.OpenPage(page.id)) },
        ) {
            PageMark(page.icon, page.page == LydiePageKind.Collection)
            Spacer(Modifier.width(RowSize.gap))
            Text(page.title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (expanded != null) Spacer(Modifier.width(touchTarget - RowSize.pad))
        }
        if (expanded != null) IconButton(
            onClick = { dispatch(HomeAction.TogglePage(page.id)) },
            Modifier.align(Alignment.CenterEnd).padding(end = RowSize.inset).testTag("toggle:${page.id}").semantics {
                contentDescription = if (expanded) "Close ${page.title}" else "Show pages in ${page.title}"
                stateDescription = if (expanded) "expanded" else "collapsed"
            },
        ) { Chevron(expanded, 20.dp) }
        PageMenu(page.id, actions, drag.menu == key) { drag.menu = null }
    }
}

// The line of a page that would land at an edge of this item.
@Composable
private fun Modifier.line(drag: TreeDrag, key: String): Modifier {
    val ink = Ink.text.now
    return drawWithContent {
        drawContent()
        val mark = drag.target?.mark
        if (mark !is Mark.Line || mark.key != key) return@drawWithContent
        val (start, thick) = (RowSize.inset + startOf(mark.depth)).toPx() to 3.dp.toPx()
        val width = size.width - start - (RowSize.inset + RowSize.pad).toPx()
        drawRoundRect(ink, Offset(start, if (mark.isTop) 0f else size.height - thick), Size(width, thick), CornerRadius(thick / 2))
    }
}

// The page under the finger.
@Composable
private fun Carried(sections: List<HomeSection>, drag: TreeDrag, list: LazyListState) {
    val id = drag.dragged?.id ?: return
    val page = sections.firstNotNullOfOrNull { section -> section.entries.firstOrNull { it is HomeEntry.Page && it.id == id } } as? HomeEntry.Page ?: return
    val above = with(LocalDensity.current) { touchTarget.toPx() }
    Surface(
        Modifier.offset { IntOffset(RowSize.inset.roundToPx() * 3, (drag.y - list.layoutInfo.viewportStartOffset - above).roundToInt()) }.testTag("dragging"),
        RoundedCornerShape(RowSize.radius), Ink.raised.now, shadowElevation = 6.dp,
    ) {
        Row(Modifier.padding(horizontal = RowSize.pad, vertical = 8.dp), Arrangement.spacedBy(RowSize.gap), Alignment.CenterVertically) {
            PageMark(page.icon, page.page == LydiePageKind.Collection)
            Text(page.title, maxLines = 1)
        }
    }
}

// What was opened here last, beside each other.
@Composable
private fun JumpBackIn(pages: List<HomeEntry.Page>, menus: Map<String, LydieRowMenu>, dispatch: Dispatch<HomeAction>) {
    val width = (132.dp * LocalDensity.current.fontScale).coerceAtMost(238.dp)
    LazyRow(contentPadding = PaddingValues(horizontal = RowSize.inset + RowSize.pad), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        items(pages, key = { it.id }) { page -> JumpCard(page, menus[page.menu]?.actions.orEmpty(), dispatch, width) }
    }
}

@Composable
private fun JumpCard(page: HomeEntry.Page, actions: List<PageMenuItem>, dispatch: Dispatch<HomeAction>, width: Dp) {
    val shell = LocalShell.current
    var isOpen by remember { mutableStateOf(false) }
    val spoken = remember(page.id, actions) { menuActions(page.id, actions, shell) }
    val shape = RoundedCornerShape(RowSize.radius)
    Box {
        Surface(Modifier.width(width).clip(shape), shape, Ink.surface.now, border = BorderStroke(1.dp, Ink.outline.now)) {
            Column(
                Modifier.testTag("jump:${page.id}").semantics { customActions = spoken }
                    .combinedClickable(
                        rememberPresses { dispatch(HomeAction.PressPage(page.id)) }, ripple(), role = Role.Button,
                        onLongClickLabel = "Show menu", onLongClick = { isOpen = true }, onClick = { dispatch(HomeAction.OpenPage(page.id)) },
                    )
                    .heightIn(min = 96.dp).padding(12.dp),
                Arrangement.SpaceBetween,
            ) {
                PageMark(page.icon, page.page == LydiePageKind.Collection, 22)
                Spacer(Modifier.size(8.dp))
                Text(page.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            }
        }
        PageMenu(page.id, actions, isOpen) { isOpen = false }
    }
}
