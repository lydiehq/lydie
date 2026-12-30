package co.lydie.ui.screens.captures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.CapturesAction
import co.lydie.screens.CapturesEffect
import co.lydie.screens.CapturesItem
import co.lydie.screens.CapturesState
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.now
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell

val Captures = Contract("captures", CapturesState.serializer(), CapturesAction.serializer(), CapturesEffect.serializer())

// What other apps shared that is not saved yet.
@Composable
fun CapturesSheet() {
    val shell = LocalShell.current
    ScreenView(
        Captures,
        perform = { effect, dispatch ->
            when (effect) {
                is CapturesEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(CapturesAction.Answer(effect.ask, it)) }
                is CapturesEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                CapturesEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), Arrangement.spacedBy(12.dp)) {
            SheetTitle("Shared to Lydie")
            for (item in state.items) Held(item, state.busy, dispatch)
            state.retry?.let { retry ->
                Button({ dispatch(CapturesAction.Retry) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag("retry"), enabled = !state.busy) {
                    Text(retry)
                    if (state.busy) {
                        Spacer(Modifier.width(12.dp))
                        CircularProgressIndicator(Modifier.size(18.dp), LocalContentColor.current, 2.dp)
                    }
                }
            }
            state.message?.let { Message(it) }
        }
    }
}

@Composable
private fun Held(item: CapturesItem, isBusy: Boolean, dispatch: Dispatch<CapturesAction>) = Column(
    Modifier.fillMaxWidth().padding(horizontal = 16.dp).background(Ink.pressed.now, RoundedCornerShape(RowSize.radius)).padding(start = 12.dp, end = 12.dp, top = 12.dp),
) {
    Column(
        Modifier.clearAndSetSemantics {
            testTag = "item:${item.id}"
            contentDescription = "${item.title}, ${item.reason}"
        },
        Arrangement.spacedBy(4.dp),
    ) {
        Text(item.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium)
        Quiet(item.reason)
    }
    Row {
        item.redirect?.let { TextButton({ dispatch(CapturesAction.RedirectItem(item.id)) }, Modifier.testTag("redirect:${item.id}"), enabled = !isBusy) { Text(it) } }
        TextButton({ dispatch(CapturesAction.DeleteItem(item.id)) }, Modifier.testTag("delete:${item.id}").semantics { contentDescription = "Delete ${item.title}" }, enabled = !isBusy) {
            Text("Delete", Modifier.clearAndSetSemantics {}, if (isBusy) LocalContentColor.current else Ink.danger.now)
        }
    }
}
