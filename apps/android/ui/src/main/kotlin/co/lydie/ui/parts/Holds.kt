package co.lydie.ui.parts

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.unit.Density

// A hold on something in a list, which opens its menu; moving on without letting go takes it along, as a launcher's icons do. The
// gesture is the list's: what scrolls off the screen under the finger is gone, and its own gesture with it.
internal fun <T : Any> Modifier.holds(
    key: Any,
    find: (Offset) -> T?,
    onHold: (T) -> Unit,
    canMove: (T) -> Boolean,
    onMove: Density.(T, from: Offset, to: Offset) -> Unit,
    onDrop: (T) -> Unit,
    onEnd: () -> Unit,
) = pointerInput(key) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, PointerEventPass.Initial)
        val from = down.position
        val held = find(from) ?: return@awaitEachGesture
        // The row takes the touch that comes down, which would read as the end of the hold: past that one.
        awaitPointerEvent(PointerEventPass.Final)
        awaitLongPressOrCancellation(down.id) ?: return@awaitEachGesture
        onHold(held)
        var isMoving = false
        try {
            // Before the row hears of them: it takes the end of a hold for a tap.
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) {
                    change.consume()
                    if (isMoving) onDrop(held)
                    break
                }
                isMoving = isMoving || canMove(held) && (change.position - from).getDistance() > viewConfiguration.touchSlop
                if (isMoving && change.positionChanged()) onMove(held, from, change.position)
                change.consume()
            }
        } finally {
            onEnd()
        }
    }
}
