package co.lydie.ui.screens.page

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import co.lydie.screens.LydieToastStyle
import co.lydie.screens.PageMenuAction
import co.lydie.screens.PageMenuActionId
import co.lydie.screens.PageMenuEffect
import co.lydie.screens.PageMenuPhase
import co.lydie.screens.PageMenuState
import co.lydie.ui.R
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.Quiet
import co.lydie.ui.shell.ActionItem
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonPrimitive

val PageMenuContract = Contract("pageMenu", PageMenuState.serializer(), PageMenuAction.serializer(), PageMenuEffect.serializer())

// The way up, and what can be done with the page.
@Composable
fun PageBarMenu(page: String) {
    val shell = LocalShell.current
    // The page went by this menu: nothing is left to look at.
    var isLeaving by rememberSaveable { mutableStateOf(false) }
    ScreenView(PageMenuContract, JsonPrimitive(page), perform = { effect, dispatch -> perform(effect, dispatch, shell) }) { state, dispatch ->
        LaunchedEffect(state.phase) { if (isLeaving && state.phase == PageMenuPhase.Gone) shell.close(page) }
        var isOpen by remember { mutableStateOf(false) }
        Box {
            IconButton(onClick = { isOpen = true }, Modifier.testTag("page menu")) { Icon(painterResource(R.drawable.more_vert), "Page menu") }
            DropdownMenu(isOpen, { isOpen = false }, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
                state.section?.let { Quiet(it, Modifier.padding(horizontal = 12.dp, vertical = 8.dp).semantics { heading() }) }
                for (crumb in state.above) DropdownMenuItem(
                    text = { Text(crumb.title) },
                    onClick = {
                        isOpen = false
                        dispatch(PageMenuAction.GoUp(crumb.id))
                    },
                    leadingIcon = { PageMark(crumb.icon, crumb.collection) },
                )
                if (state.section != null || state.above.isNotEmpty()) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                state.message?.let { Quiet(it, Modifier.padding(12.dp)) }
                for (action in state.actions) if (action.id != PageMenuActionId.Open) ActionItem(action) {
                    if (action.id == PageMenuActionId.Trash) isLeaving = true
                    isOpen = false
                    dispatch(PageMenuAction.Choose(action.id))
                }
            }
        }
    }
}

private fun perform(effect: PageMenuEffect, dispatch: Dispatch<PageMenuAction>, shell: Shell) = when (effect) {
    is PageMenuEffect.OpenPage -> shell.open(effect.page, effect.isNew)
    is PageMenuEffect.GoUp -> shell.goUp(effect.page)
    is PageMenuEffect.MovePage -> shell.present(Route.MovePage(effect.page))
    is PageMenuEffect.AskName -> shell.askName(effect.title) { dispatch(PageMenuAction.Rename(it)) }
    is PageMenuEffect.Copy -> shell.copy(effect.text, effect.copied)
    is PageMenuEffect.Trashed -> shell.say(
        Shell.Said(LydieToastStyle.Info, effect.message, lasts = effect.durationMs, key = effect.key, button = effect.undo) { dispatch(PageMenuAction.Undo) },
    )
    is PageMenuEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(PageMenuAction.Answer(effect.ask, it)) }
    is PageMenuEffect.Toast -> shell.say(
        Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key, effect.undo?.label) {
            effect.undo?.let { dispatch(PageMenuAction.UndoStep(it.step)) }
        },
    )
    is PageMenuEffect.Haptic -> shell.feel(effect.style)
    // A menu closes by itself.
    PageMenuEffect.Done, PageMenuEffect.Unknown -> Unit
}
