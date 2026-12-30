package co.lydie.ui.screens.move

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import co.lydie.screens.MoveCardAction
import co.lydie.screens.MoveCardEffect
import co.lydie.screens.MoveCardState
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PickRow
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonElement

val MoveCard = Contract("moveCard", MoveCardState.serializer(), MoveCardAction.serializer(), MoveCardEffect.serializer())

// The columns of a board, to put a card in one. `open`: the collection, the view, the card and the column it is in.
@Composable
fun MoveCardSheet(open: JsonElement) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    ScreenView(
        MoveCard,
        open,
        perform = { effect, dispatch ->
            when (effect) {
                MoveCardEffect.Close -> shell.dismiss(place)
                is MoveCardEffect.Toast -> shell.say(
                    Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key, effect.undo?.label) {
                        effect.undo?.let { dispatch(MoveCardAction.UndoStep(it.step)) }
                    },
                )
                MoveCardEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            SheetTitle("Move to")
            for (group in state.groups) PickRow("group:${group.id}", group.label, color = group.color, isSelected = group.selected) { dispatch(MoveCardAction.PickGroup(group.id)) }
            state.message?.let { Message(it) }
        }
    }
}
