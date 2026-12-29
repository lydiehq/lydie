package co.lydie.ui.parts

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.PageMenuActionId
import co.lydie.screens.PageMenuItem
import co.lydie.ui.R
import co.lydie.ui.shell.LocalShell
import kotlinx.coroutines.launch

@Composable
fun Quiet(text: String, modifier: Modifier = Modifier, align: TextAlign? = null) =
    Text(text, modifier, Ink.secondary.now, style = MaterialTheme.typography.bodyMedium, textAlign = align)

fun startOf(depth: Int): Dp = RowSize.pad + RowSize.indent * depth.coerceAtMost(RowSize.deepest)

// A row to press: an inset, rounded ground, and what is said as a finger comes down on it. `modifier` is of what is pressed.
@Composable
fun PressRow(
    modifier: Modifier = Modifier,
    depth: Int = 0,
    isSelected: Boolean = false,
    isEnabled: Boolean = true,
    onPress: () -> Unit = {},
    onHold: (() -> Unit)? = null,
    onClick: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) {
    val presses = rememberPresses(onPress)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = RowSize.inset, vertical = 1.dp).clip(RoundedCornerShape(RowSize.radius))
            .background(if (isSelected) Ink.rowSelected.now else Ink.surface.now).then(modifier)
            .then(
                if (onHold == null) Modifier.clickable(presses, ripple(), isEnabled, role = Role.Button, onClick = onClick)
                else Modifier.combinedClickable(presses, ripple(), isEnabled, role = Role.Button, onLongClickLabel = "Show menu", onLongClick = onHold, onClick = onClick),
            )
            .heightIn(min = RowSize.height).padding(start = startOf(depth), end = RowSize.pad),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
fun rememberPresses(onPress: () -> Unit): MutableInteractionSource {
    val presses = remember { MutableInteractionSource() }
    val says by rememberUpdatedState(onPress)
    LaunchedEffect(presses) { presses.interactions.collect { if (it is PressInteraction.Press) says() } }
    return presses
}

@Composable
fun Chevron(isOpen: Boolean, size: Dp) {
    val turn by animateFloatAsState(if (isOpen) 90f else 0f, label = "chevron")
    Icon(painterResource(R.drawable.chevron_right), null, Modifier.size(size).rotate(turn), Ink.tertiary.now)
}

// A button at the end of a row, as high as the row: Material's own is higher.
@Composable
fun RowButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) = Box(
    modifier.size(48.dp, RowSize.height).clip(RoundedCornerShape(RowSize.radius))
        .clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
    Alignment.Center,
) { content() }

// A listed page under a finger that goes sideways: to the start it goes to the trash, to the end it is a favorite, when its menu
// has that. Both can be taken back. The rest of the menu is under a hold.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Swipes(page: String, actions: List<PageMenuItem>, modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    val shell = LocalShell.current
    val scope = rememberCoroutineScope()
    val state = rememberSwipeToDismissBoxState()
    fun of(id: PageMenuActionId) = actions.firstOrNull { it.id == id }
    val (trash, favorite) = of(PageMenuActionId.Trash) to of(PageMenuActionId.Favorite)
    SwipeToDismissBox(
        state,
        backgroundContent = {
            val (icon, ground, side) = when (state.dismissDirection) {
                SwipeToDismissBoxValue.EndToStart -> Triple(R.drawable.delete, Ink.swipeTrash.now, Alignment.CenterEnd)
                SwipeToDismissBoxValue.StartToEnd -> Triple(R.drawable.star, Ink.swipeFavorite.now, Alignment.CenterStart)
                SwipeToDismissBoxValue.Settled -> return@SwipeToDismissBox
            }
            Box(
                Modifier.fillMaxSize().padding(horizontal = RowSize.inset, vertical = 1.dp).clip(RoundedCornerShape(RowSize.radius)).background(ground).padding(horizontal = 20.dp),
                side,
            ) { Icon(painterResource(icon), null, tint = Color.White) }
        },
        modifier,
        enableDismissFromStartToEnd = favorite != null,
        enableDismissFromEndToStart = trash != null,
        onDismiss = { way ->
            (if (way == SwipeToDismissBoxValue.EndToStart) trash else favorite)?.let { shell.choose(it.id, page) }
            // The row goes when State says so, and a favorite stays.
            scope.launch { state.reset() }
        },
        content = content,
    )
}
