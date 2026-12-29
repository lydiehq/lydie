package co.lydie.ui.shell

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import co.lydie.design.RowSize
import co.lydie.screens.PageMenuActionId
import co.lydie.screens.PageMenuItem
import co.lydie.screens.RowActionsAction
import co.lydie.screens.RowActionsEffect
import co.lydie.screens.RowActionsState
import co.lydie.ui.R
import co.lydie.ui.parts.touchTarget

val RowActions = Contract("rowActions", RowActionsState.serializer(), RowActionsAction.serializer(), RowActionsEffect.serializer())

internal fun perform(effect: RowActionsEffect, dispatch: Dispatch<RowActionsAction>, shell: Shell) = when (effect) {
    is RowActionsEffect.OpenPage -> shell.open(effect.page, effect.isNew)
    is RowActionsEffect.MovePage -> shell.present(Route.MovePage(effect.page))
    is RowActionsEffect.AskName -> shell.askName(effect.title) { dispatch(RowActionsAction.Rename(effect.page, it)) }
    is RowActionsEffect.Copy -> shell.copy(effect.text, effect.copied)
    is RowActionsEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(RowActionsAction.Answer(effect.ask, it)) }
    is RowActionsEffect.Toast -> shell.say(
        Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key, effect.undo?.label) {
            effect.undo?.let { dispatch(RowActionsAction.UndoStep(it.step)) }
        },
    )
    is RowActionsEffect.Haptic -> shell.feel(effect.style)
    RowActionsEffect.Unknown -> Unit
}

// What a hold on a listed page offers.
@Composable
fun PageMenu(page: String, actions: List<PageMenuItem>, isOpen: Boolean, onClose: () -> Unit) {
    val shell = LocalShell.current
    // In light its ground is the page's: the line is what sets it apart.
    DropdownMenu(isOpen, onClose, offset = DpOffset(RowSize.inset + RowSize.pad, 0.dp), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        for (action in actions) {
            val ink = if (action.id == PageMenuActionId.Trash) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
            DropdownMenuItem(
                text = { Text(action.title) },
                onClick = {
                    onClose()
                    shell.choose(action.id, page)
                },
                modifier = Modifier.heightIn(min = touchTarget).testTag("menu:${action.title}"),
                leadingIcon = { Icon(painterResource(action.id.icon), null) },
                colors = MenuDefaults.itemColors(textColor = ink, leadingIconColor = ink),
            )
        }
    }
}

// The same for a screen reader, without the menu.
fun menuActions(page: String, actions: List<PageMenuItem>, shell: Shell) = actions.map { action ->
    CustomAccessibilityAction(action.title) {
        shell.choose(action.id, page)
        true
    }
}

private val PageMenuActionId.icon
    get() = when (this) {
        PageMenuActionId.Open, PageMenuActionId.Unknown -> R.drawable.open_in_new
        PageMenuActionId.NewInside -> R.drawable.add
        PageMenuActionId.Rename -> R.drawable.edit
        PageMenuActionId.Duplicate -> R.drawable.content_copy
        PageMenuActionId.Favorite -> R.drawable.star
        PageMenuActionId.Move -> R.drawable.drive_file_move
        PageMenuActionId.CopyLink -> R.drawable.link
        PageMenuActionId.Trash -> R.drawable.delete
    }
