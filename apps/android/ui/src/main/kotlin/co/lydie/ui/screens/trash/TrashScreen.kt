package co.lydie.ui.screens.trash

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import co.lydie.design.RowSize
import co.lydie.screens.TrashAction
import co.lydie.screens.TrashEffect
import co.lydie.screens.TrashEntry
import co.lydie.screens.TrashPhase
import co.lydie.screens.TrashState
import co.lydie.ui.R
import co.lydie.ui.parts.Page
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.coroutines.delay

val Trash = Contract("trash", TrashState.serializer(), TrashAction.serializer(), TrashEffect.serializer())

@Composable
fun TrashScreen() {
    val shell = LocalShell.current
    ScreenView(
        Trash,
        perform = { effect, dispatch ->
            when (effect) {
                is TrashEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(TrashAction.Answer(effect.ask, it)) }
                is TrashEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                // The app stays in the trash, where more can be brought back.
                is TrashEffect.OpenPage -> Unit
                TrashEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Page("Trash", actions = { if (state.canEmpty) TextButton(onClick = { dispatch(TrashAction.Empty) }, enabled = !state.busy) { Text("Empty trash") } }) {
            TrashList(state, dispatch, it)
        }
        // The trash does not follow the store by itself.
        var wasAway by remember { mutableStateOf(false) }
        LifecycleEventEffect(Lifecycle.Event.ON_STOP) { wasAway = true }
        LifecycleEventEffect(Lifecycle.Event.ON_START) {
            if (wasAway) dispatch(TrashAction.Refresh)
            wasAway = false
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TrashList(state: TrashState, dispatch: Dispatch<TrashAction>, padding: PaddingValues) =
    PullToRefreshBox(isRefreshing = false, onRefresh = { dispatch(TrashAction.Refresh) }, Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
        LazyColumn(Modifier.fillMaxSize().testTag("list"), contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 16.dp)) {
            val detail = state.detail
            if (state.phase == TrashPhase.Ready && detail != null) item("detail") {
                Text(
                    detail, Modifier.padding(horizontal = RowSize.inset + RowSize.pad, vertical = 8.dp).testTag("detail"),
                    MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium,
                )
            }
            // No `animateItem` here or in Home: PicturesTest found rows that have it not drawn until something else is.
            items(state.entries, key = { it.id }) { TrashRow(it, state.busy, dispatch) }
            if (state.phase == TrashPhase.Loading) item("loading") { Box(Modifier.fillParentMaxSize(), Alignment.Center) { Waiting() } }
            state.message?.let { message -> item("message") { Message(state, message, dispatch, Modifier.fillParentMaxSize()) } }
        }
    }

// Once it takes a while: a shorter wait would flicker.
@Composable
private fun Waiting() {
    var isLate by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(150)
        isLate = true
    }
    if (isLate) CircularProgressIndicator(Modifier.semantics { contentDescription = "Loading" })
}

@Composable
private fun Message(state: TrashState, message: String, dispatch: Dispatch<TrashAction>, modifier: Modifier) =
    Column(modifier.padding(32.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Icon(painterResource(if (state.phase == TrashPhase.Failed) R.drawable.error else R.drawable.delete), null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(message, Modifier.testTag("message"), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        state.detail?.let {
            Text(it, Modifier.testTag("detail"), MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        }
        state.retry?.let { FilledTonalButton(onClick = { dispatch(TrashAction.Refresh) }) { Text(it) } }
    }

@Composable
private fun TrashRow(entry: TrashEntry, isBusy: Boolean, dispatch: Dispatch<TrashAction>) {
    val words = @Composable { place: Modifier ->
        Column(
            place.padding(vertical = 10.dp).clearAndSetSemantics {
                contentDescription = "${entry.title}, ${entry.detail}"
                testTag = "entry:${entry.id}"
            },
            Arrangement.spacedBy(2.dp),
        ) {
            Text(entry.title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyLarge)
            Text(entry.detail, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        }
    }
    val buttons = @Composable {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (entry.canRestore) TextButton(
                onClick = { dispatch(TrashAction.Restore(entry.id)) },
                Modifier.testTag("restore:${entry.id}").semantics { contentDescription = "Restore ${entry.title}" },
                enabled = !isBusy,
            ) { Text("Restore", Modifier.clearAndSetSemantics {}) }
            if (entry.canDelete) IconButton(onClick = { dispatch(TrashAction.Delete(entry.id)) }, Modifier.testTag("delete:${entry.id}"), enabled = !isBusy) {
                Icon(painterResource(R.drawable.delete), "Delete ${entry.title} forever")
            }
        }
    }
    val start = Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = RowSize.inset + RowSize.pad, end = 4.dp)
    // Side by side, the largest text leaves the title no room.
    if (LocalDensity.current.fontScale >= 1.5f) Column(start) {
        words(Modifier.fillMaxWidth())
        // The button's word under the title, not its ground.
        Box(Modifier.offset(x = (-12).dp)) { buttons() }
    } else Row(start, verticalAlignment = Alignment.CenterVertically) {
        words(Modifier.weight(1f))
        buttons()
    }
}
