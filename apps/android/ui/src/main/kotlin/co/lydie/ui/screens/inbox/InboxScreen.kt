package co.lydie.ui.screens.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.InboxAction
import co.lydie.screens.InboxEffect
import co.lydie.screens.InboxEntry
import co.lydie.screens.InboxPhase
import co.lydie.screens.InboxState
import co.lydie.screens.LydieToastStyle
import co.lydie.ui.R
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.Page
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell

val Inbox = Contract("inbox", InboxState.serializer(), InboxAction.serializer(), InboxEffect.serializer())

// What others said to the person, and the rows they were put on.
@Composable
fun InboxScreen() {
    val shell = LocalShell.current
    ScreenView(
        Inbox,
        perform = { effect, _ ->
            when (effect) {
                is InboxEffect.OpenPage -> {
                    shell.open(effect.page)
                    effect.thread?.let { shell.present(Route.Comments(effect.page, it)) }
                }
                is InboxEffect.PreparePage -> Unit
                // This app takes none yet, so it cannot turn them on.
                is InboxEffect.TurnOnNotifications -> shell.say(Shell.Said(LydieToastStyle.Error, effect.failed))
                is InboxEffect.OpenSettings -> shell.openSettings(effect.failed)
                InboxEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Page(
            "Inbox",
            actions = {
                if (state.canReadAll) IconButton(onClick = { dispatch(InboxAction.ReadAll) }) { Icon(painterResource(R.drawable.check), "Mark all as read") }
            },
        ) { InboxList(state, dispatch, it) }
    }
}

@Composable
private fun InboxList(state: InboxState, dispatch: Dispatch<InboxAction>, padding: PaddingValues) = LazyColumn(
    Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).testTag("list"),
    contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 24.dp),
) {
    state.offer?.let { offer ->
        item("offer") {
            Column(Modifier.padding(horizontal = RowSize.inset + RowSize.pad, vertical = 8.dp), Arrangement.spacedBy(12.dp)) {
                Quiet(offer.text, Modifier.testTag("offer"))
                OutlinedButton(onClick = { dispatch(InboxAction.PressOffer) }, Modifier.testTag("pressOffer")) { Text(offer.button) }
            }
        }
    }
    items(state.items, key = { "item:${it.id}" }) { InboxRow(it, dispatch) }
    state.message?.let { message -> item("message") { Message(message) } }
    if (state.phase == InboxPhase.Loading) item("loading") { Box(Modifier.fillParentMaxSize(), Alignment.Center) { Waiting() } }
}

@Composable
private fun InboxRow(item: InboxEntry, dispatch: Dispatch<InboxAction>) = PressRow(
    Modifier.testTag("item:${item.id}").semantics { contentDescription = listOfNotNull("Unread".takeIf { !item.read }, item.title, item.text, item.`when`).joinToString() },
    onPress = { dispatch(InboxAction.PressItem(item.id)) },
    onClick = { dispatch(InboxAction.OpenItem(item.id)) },
) {
    Row(Modifier.padding(vertical = 10.dp), Arrangement.spacedBy(RowSize.gap)) {
        Box(Modifier.padding(top = 8.dp).size(8.dp).background(if (item.read) Color.Transparent else Ink.danger.now, CircleShape))
        val words = @Composable { modifier: Modifier ->
            Column(modifier, Arrangement.spacedBy(2.dp)) {
                Text(item.title, fontWeight = if (item.read) FontWeight.Normal else FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                item.text?.let { Text(it, color = Ink.secondary.now, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium) }
            }
        }
        val time = @Composable { Text(item.`when`, color = Ink.secondary.now, style = MaterialTheme.typography.bodySmall) }
        // Beside them, the largest text leaves the words no room.
        if (LocalDensity.current.fontScale >= 1.5f) Column(Modifier.fillMaxWidth()) {
            words(Modifier)
            time()
        } else {
            words(Modifier.weight(1f))
            time()
        }
    }
}
