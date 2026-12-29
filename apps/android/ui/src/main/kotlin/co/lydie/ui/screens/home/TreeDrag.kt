package co.lydie.ui.screens.home

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.unit.dp
import co.lydie.design.RowSize
import kotlin.math.roundToInt

// The row that is held, its menu, and where it would land once the finger moves on with it. The gesture is the list's: a row
// that scrolls off the screen under the finger is gone, and its gesture with it.
class TreeDrag(private val list: LazyListState) {
    var items = emptyList<TreeItem>()
    // The key of the row whose menu shows.
    var menu by mutableStateOf<String?>(null)
    var dragged by mutableStateOf<TreePage?>(null)
        private set
    var target by mutableStateOf<TreeDrop?>(null)
        private set
    var y by mutableFloatStateOf(0f)
        private set
    // Points a frame that the list moves by itself while the finger is at one of its ends.
    var pull by mutableFloatStateOf(0f)
        private set
    private var deeper = 0

    private val spots get() = list.layoutInfo.visibleItemsInfo.associate { it.key.toString() to Spot(it.offset.toFloat(), it.size.toFloat()) }

    internal fun itemAt(y: Float): TreeItem? {
        val key = list.layoutInfo.visibleItemsInfo.firstOrNull { y >= it.offset && y < it.offset + it.size }?.key
        return items.firstOrNull { it.key == key }
    }

    internal fun move(page: TreePage, to: Offset, from: Offset, indent: Float, edge: Float) {
        menu = null
        dragged = page
        deeper = ((to.x - from.x) / indent).roundToInt()
        y = to.y
        val window = list.layoutInfo
        pull = when {
            y < window.viewportStartOffset + edge -> -edge / 8
            y > window.viewportEndOffset - edge -> edge / 8
            else -> 0f
        }
        aim()
    }
    internal fun aim() {
        target = dragged?.let { treeDrop(items, spots, it.id, y, deeper) }
    }
    internal fun end() {
        dragged = null
        target = null
        pull = 0f
    }

    @Composable
    internal fun Pulling() {
        if (pull != 0f) LaunchedEffect(pull) {
            while (true) {
                withFrameNanos {}
                list.scrollBy(pull)
                aim()
            }
        }
    }
}

// A hold on a page opens its menu; moving on without letting go puts it away and takes the page along, as a launcher's icons do.
internal fun Modifier.holdsPages(list: LazyListState, drag: TreeDrag, onHold: () -> Unit, onDrop: (TreePage, TreeDrop) -> Unit) = pointerInput(list, drag) {
    val (indent, edge) = RowSize.indent.toPx() to 56.dp.toPx()
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, PointerEventPass.Initial)
        fun inList(at: Offset) = at.copy(y = at.y + list.layoutInfo.viewportStartOffset)
        val from = inList(down.position)
        val item = drag.itemAt(from.y) ?: return@awaitEachGesture
        val page = item.page ?: return@awaitEachGesture
        // The row takes the touch that comes down, which would read as the end of the hold: past that one.
        awaitPointerEvent(PointerEventPass.Final)
        awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
        onHold()
        drag.menu = item.key
        try {
            // Before the row hears of them: it takes the end of a hold for a tap.
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) {
                    change.consume()
                    drag.target?.let { onDrop(page, it) }
                    break
                }
                val at = inList(change.position)
                val isMoving = drag.dragged != null || (at - from).getDistance() > viewConfiguration.touchSlop
                if (item.section.isTree && isMoving && change.positionChanged()) drag.move(page, at, from, indent, edge)
                change.consume()
            }
        } finally {
            drag.end()
        }
    }
}
