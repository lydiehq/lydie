package co.lydie.ui.screens.collection

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.gestures.snapping.SnapPosition
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.WebTheme
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBoardColumn
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionCard
import co.lydie.screens.CollectionColumnPhase
import co.lydie.screens.CollectionCover
import co.lydie.screens.CollectionPhase
import co.lydie.screens.LydieColor
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.PageMenuItem
import co.lydie.ui.R
import co.lydie.ui.logic.BoardCard
import co.lydie.ui.logic.BoardColumn
import co.lydie.ui.logic.CardUnder
import co.lydie.ui.logic.DropPlace
import co.lydie.ui.logic.cardAt
import co.lydie.ui.logic.cardsOnScreen
import co.lydie.ui.logic.columnAt
import co.lydie.ui.logic.dropPlace
import co.lydie.ui.parts.Chip
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.Words
import co.lydie.ui.parts.holds
import co.lydie.ui.parts.now
import co.lydie.ui.parts.option
import co.lydie.ui.parts.rememberPresses
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.PageMenu
import co.lydie.ui.shell.menuActions
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.distinctUntilChanged

private val START = 16.dp
private val GAP = 10.dp
private val CARD_GAP = 8.dp

// Where things are, for a finger and for what is on screen. Nothing is drawn from the places, so nothing watches them.
private class BoardDrag(val row: LazyListState, val down: ScrollState, private val density: Density, private val step: Float) {
    val cards = HashMap<String, HashMap<String, BoardCard>>()
    var columns = emptyList<CollectionBoardColumn>()
    // From the top of what scrolls to the top of the columns.
    var top = 0f

    var menu by mutableStateOf<String?>(null)
    var held by mutableStateOf<CardUnder?>(null)
        private set
    var target by mutableStateOf<DropPlace?>(null)
        private set
    var finger by mutableStateOf(Offset.Zero)
        private set
    // Points a frame that the board moves by itself while the finger is at one of its edges.
    var pull by mutableStateOf(Offset.Zero)
        private set

    private val start = with(density) { START.toPx() }
    private val scrolled get() = row.firstVisibleItemIndex * step + row.firstVisibleItemScrollOffset

    fun placed(column: CollectionBoardColumn) = BoardColumn(column.id, column.cards.mapNotNull { cards[column.id]?.get(it.id) })
    private fun inBoard(at: Offset) = Offset(at.x - start + scrolled, at.y)
    fun find(at: Offset) = inBoard(at).let { cardAt(columns.map(::placed), step, it.x, it.y) }

    fun move(card: CardUnder, to: Offset, wide: Float) {
        menu = null
        held = card
        finger = to
        val edge = with(density) { 48.dp.toPx() }
        // On the screen, and not in the board, which is higher.
        val y = to.y + top - down.value
        pull = Offset(
            if (to.x < edge) -edge / 6 else if (to.x > wide - edge) edge / 6 else 0f,
            if (y < edge) -edge / 8 else if (y > down.viewportSize - edge) edge / 8 else 0f,
        )
        aim()
    }
    private fun aim() {
        val card = held ?: return
        val at = inBoard(finger)
        target = dropPlace(columns.map(::placed), step, with(density) { CARD_GAP.toPx() }, at.x, at.y, card.card.id)
    }
    fun end() {
        held = null
        target = null
        pull = Offset.Zero
    }

    // The cards on screen, the column in front first.
    fun onScreen(): List<String> {
        val front = row.firstVisibleItemIndex
        return columns.drop(front).take(2).flatMap { cardsOnScreen(placed(it).cards, down.value - top, down.viewportSize.toFloat()) }
    }
    val last get() = columnAt(scrolled, step).coerceAtMost((columns.size - 1).coerceAtLeast(0))

    @Composable
    fun Pulling() {
        if (pull != Offset.Zero) LaunchedEffect(pull) {
            while (true) {
                withFrameNanos {}
                row.scrollBy(pull.x)
                down.scrollBy(pull.y)
                aim()
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CollectionBoard(board: CollectionBody.Board, menus: Map<String, LydieRowMenu>, says: Dispatch<CollectionAction>, above: @Composable () -> Unit) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val width = (maxWidth * 0.8f).coerceAtMost(340.dp)
    val (wide, high) = maxWidth to maxHeight
    val row = rememberLazyListState()
    val down = rememberScrollState()
    val drag = remember(density, width) { BoardDrag(row, down, density, with(density) { (width + GAP).toPx() }) }
    drag.columns = board.columns
    drag.Pulling()
    val dispatch by rememberUpdatedState(says)
    LaunchedEffect(drag) { snapshotFlow { drag.last }.distinctUntilChanged().collect { dispatch(CollectionAction.ShowColumns(it)) } }
    // Again with each State: cards that came are placed by then.
    LaunchedEffect(drag, board.columns) {
        snapshotFlow { Triple(row.firstVisibleItemIndex, down.value, down.viewportSize) }.collect {
            withFrameNanos {}
            val ids = drag.onScreen()
            if (ids.isNotEmpty()) dispatch(CollectionAction.ShowCards(ids))
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(down).padding(bottom = 96.dp)) {
        above()
        if (board.phase == CollectionPhase.Empty || board.phase == CollectionPhase.Failed) board.message?.let { Message(it) }
        if (board.phase == CollectionPhase.Loading) Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() }
        Box(Modifier.onPlaced { drag.top = it.positionInParent().y }) {
            LazyRow(
                // Beside the last column and under a short one: the column that is nearest takes a card.
                Modifier.fillMaxWidth().heightIn(min = high * 0.6f).testTag("columns").holds(
                    drag,
                    find = drag::find,
                    onHold = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        drag.menu = it.card.id
                    },
                    canMove = { board.canMove },
                    onMove = { card, _, to -> drag.move(card, to, wide.toPx()) },
                    onDrop = { card ->
                        drag.target?.let { to -> dispatch(CollectionAction.DropCard(card.card.id, card.column, drag.columns[to.column].id, to.at)) }
                    },
                    onEnd = drag::end,
                ),
                row, PaddingValues(horizontal = START), horizontalArrangement = Arrangement.spacedBy(GAP), verticalAlignment = Alignment.Top,
                flingBehavior = rememberSnapFlingBehavior(row, SnapPosition.Start),
            ) { items(board.columns, { it.id }) { column -> ColumnView(board, column, width, menus, drag, dispatch) } }
            drag.held?.let { Carried(board, it, width, drag) }
        }
    }
}

@Composable
private fun ColumnView(board: CollectionBody.Board, column: CollectionBoardColumn, width: Dp, menus: Map<String, LydieRowMenu>, drag: BoardDrag, dispatch: Dispatch<CollectionAction>) {
    val ink = LydieColor.Blue.option.mark
    val ground = if (column.tinted) column.color?.option?.fill?.now ?: Ink.sunken.now else Ink.sunken.now
    Column(
        Modifier.width(width).background(ground, RoundedCornerShape(WebTheme.Radius.xl2)).drawWithContent {
            drawContent()
            val place = drag.target?.takeIf { drag.columns.getOrNull(it.column)?.id == column.id } ?: return@drawWithContent
            val (y, side) = (place.line ?: 48.dp.toPx()) to 12.dp.toPx()
            drawRoundRect(ink, Offset(side, y - 1.dp.toPx()), Size(size.width - 2 * side, 2.dp.toPx()), CornerRadius(1.dp.toPx()))
        }.padding(bottom = 6.dp),
    ) {
        Row(Modifier.fillMaxWidth().height(44.dp).padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).testTag("section:${column.id}").clearAndSetSemantics { contentDescription = "${column.label}, ${column.count}" }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                val style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold)
                column.color?.let { Chip(column.label, it, style) } ?: Text(column.label, maxLines = 1, style = style)
                Quiet("${column.count}")
            }
            if (board.canMove) RowButton("New page in ${column.label}", { dispatch(CollectionAction.NewPage(column.id)) }) { Icon(painterResource(R.drawable.add), null, tint = Ink.secondary.now) }
        }
        for (card in column.cards) CardView(board, column.id, card, menus[card.menu]?.actions.orEmpty(), drag, dispatch)
        if (column.phase == CollectionColumnPhase.Loading) Box(Modifier.fillMaxWidth().padding(16.dp), Alignment.Center) { Waiting() }
        if (column.more > 0) TextButton(
            { dispatch(CollectionAction.ShowMore(column.id)) },
            Modifier.semantics {
                contentDescription = "Show more in ${column.label}"
                stateDescription = "${column.more}"
            },
        ) { Text("Show more (${column.more})", Modifier.clearAndSetSemantics {}) }
    }
}

@Composable
private fun CardView(board: CollectionBody.Board, column: String, card: CollectionCard, actions: List<PageMenuItem>, drag: BoardDrag, dispatch: Dispatch<CollectionAction>) {
    val shell = LocalShell.current
    val said = remember(card) { (listOf(card.title) + card.lines.flatMap { line -> line.values.map { it.text } }).joinToString() }
    fun choose() = dispatch(CollectionAction.ChooseColumn(card.id, column))
    val spoken = remember(card.id, actions, board.canMove, board.groupName) {
        listOfNotNull(
            CustomAccessibilityAction("Change ${board.groupName}") {
                choose()
                true
            }.takeIf { board.canMove },
        ) + menuActions(card.id, actions, shell)
    }
    Box(
        Modifier.fillMaxWidth().onPlaced {
            // The gap below is the card's, but not of its height.
            drag.cards.getOrPut(column) { HashMap() }[card.id] = BoardCard(card.id, it.positionInParent().y, it.size.height.toFloat())
        }.padding(start = CARD_GAP, end = CARD_GAP).alpha(if (drag.held?.card?.id == card.id) 0.4f else 1f),
    ) {
        Box(Modifier.padding(bottom = CARD_GAP)) {
            CardFace(
                card, board.cover,
                Modifier.testTag("card:${card.id}").semantics {
                    contentDescription = said
                    customActions = spoken
                    onLongClick("Show menu") {
                        drag.menu = card.id
                        true
                    }
                }.clickable(rememberPresses { dispatch(CollectionAction.PressPage(card.id)) }, ripple(), role = Role.Button) { dispatch(CollectionAction.OpenPage(card.id)) },
            )
        }
        PageMenu(card.id, actions, drag.menu == card.id, first = {
            if (board.canMove) {
                DropdownMenuItem(
                    { Text("Change ${board.groupName}…") },
                    {
                        drag.menu = null
                        choose()
                    },
                    Modifier.testTag("menu:column"), { Icon(painterResource(R.drawable.view_kanban), null) },
                )
                HorizontalDivider()
            }
        }) { drag.menu = null }
    }
}

@Composable
private fun CardFace(card: CollectionCard, cover: CollectionCover?, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(WebTheme.Radius.lg)
    Column(Modifier.fillMaxWidth().clip(shape).background(Ink.raised.now).border(1.dp, Ink.border.now, shape).then(modifier)) {
        val image = card.image
        if (cover != null && image != null) {
            val pictures = LocalShell.current.pictures
            val wide = with(LocalDensity.current) { 340.dp.roundToPx() }
            val picture by produceState(pictures.kept(card.id, image), card.id, image) { value = value ?: pictures.load(card.id, image, wide) }
            Box(Modifier.fillMaxWidth().height(cover.height.dp).background(Ink.pressed.now)) {
                picture?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = if (cover.whole) ContentScale.Fit else ContentScale.Crop) }
            }
        }
        Column(Modifier.heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 10.dp).clearAndSetSemantics {}, Arrangement.spacedBy(4.dp, Alignment.CenterVertically)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                card.icon?.let { PageMark(it, false) }
                Text(card.title, fontWeight = FontWeight.Medium, style = MaterialTheme.typography.bodyMedium)
            }
            for (line in card.lines) Words(line.values, wraps = true, room = 0.dp)
        }
    }
}

// The card under the finger.
@Composable
private fun Carried(board: CollectionBody.Board, held: CardUnder, width: Dp, drag: BoardDrag) {
    val card = board.columns.firstNotNullOfOrNull { column -> column.cards.firstOrNull { it.id == held.card.id } } ?: return
    val half = with(LocalDensity.current) { width.toPx() / 2 }
    Surface(
        Modifier.offset { IntOffset((drag.finger.x - half).roundToInt(), (drag.finger.y - held.card.height / 2).roundToInt()) }.widthIn(max = width).testTag("dragging").clearAndSetSemantics {},
        RoundedCornerShape(WebTheme.Radius.lg), Ink.raised.now, shadowElevation = 8.dp,
    ) { CardFace(card.copy(image = null), null) }
}
