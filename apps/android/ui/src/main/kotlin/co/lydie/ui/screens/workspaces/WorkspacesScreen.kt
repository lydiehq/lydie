package co.lydie.ui.screens.workspaces

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.design.WebTheme
import co.lydie.screens.WorkspacesAction
import co.lydie.screens.WorkspacesEffect
import co.lydie.screens.WorkspacesEntry
import co.lydie.screens.WorkspacesState
import co.lydie.ui.R
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import co.lydie.ui.shell.openStore

val Workspaces = Contract("workspaces", WorkspacesState.serializer(), WorkspacesAction.serializer(), WorkspacesEffect.serializer())

// Which notes the app shows, the ones on this phone or a workspace of the account, and the account itself.
@Composable
fun WorkspacesScreen() {
    val shell = LocalShell.current
    ScreenView(
        Workspaces,
        perform = { effect, dispatch ->
            when (effect) {
                WorkspacesEffect.GoHome -> shell.goHome()
                WorkspacesEffect.SignIn -> shell.present(Route.SignIn)
                WorkspacesEffect.DeleteAccount -> shell.present(Route.DeleteAccount)
                WorkspacesEffect.OpenCaptures -> shell.present(Route.Captures)
                WorkspacesEffect.OpenStore -> shell.openStore()
                is WorkspacesEffect.Share -> shell.share(effect.text)
                is WorkspacesEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(WorkspacesAction.Answer(effect.ask, it)) }
                is WorkspacesEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                WorkspacesEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch -> WorkspacesList(state, dispatch) }
}

@Composable
private fun WorkspacesList(state: WorkspacesState, dispatch: Dispatch<WorkspacesAction>) {
    val shell = LocalShell.current
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), Arrangement.spacedBy(16.dp)) {
        Text("Workspaces", Modifier.padding(horizontal = RowSize.inset + RowSize.pad).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
        val (here, hosted) = state.workspaces.partition { it.id == null }
        Column { for (entry in here) WorkspaceRow(entry, dispatch) }
        state.heading?.let { heading ->
            Column {
                Note(heading, "heading", Modifier.semantics { heading() })
                for (entry in hosted) WorkspaceRow(entry, dispatch)
                if (state.loading) Box(Modifier.fillMaxWidth().padding(8.dp), Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(24.dp).testTag("loading").semantics { contentDescription = "Loading" }, strokeWidth = 2.dp)
                }
                state.message?.let { Note(it, "message") }
                state.retry?.let { Does(it, "retry") { dispatch(WorkspacesAction.Retry) } }
            }
        }
        state.update?.let { update ->
            Column {
                Note(update.text, "update")
                Does(update.button, "openStore") { dispatch(WorkspacesAction.Update) }
            }
        }
        if (state.sync != null || state.refused != null) Column {
            state.sync?.let { Note(it, "sync") }
            state.refused?.let { refused ->
                refused.reasons.forEachIndexed { at, reason -> Note(reason, "refused:$at") }
                Does(refused.button, "dismiss") { dispatch(WorkspacesAction.DismissRefused) }
            }
        }
        for (kept in state.kept) Column {
            Note(kept.text, "kept:${kept.id}")
            Does("Copy or share the text", "share:${kept.id}") { dispatch(WorkspacesAction.ShareText(kept.id)) }
            Does("Delete the text", "delete:${kept.id}", isDestructive = true) { dispatch(WorkspacesAction.DeleteText(kept.id)) }
        }
        Column {
            state.account?.let { Note(it, "account") }
            state.signIn?.let { Does(it, "signIn") { dispatch(WorkspacesAction.SignIn) } }
            if (state.canSignOut) Does("Sign out", "signOut", isEnabled = !state.signingOut) { dispatch(WorkspacesAction.SignOut) }
            if (state.canDelete) Does("Delete account…", "deleteAccount", isDestructive = true, isEnabled = !state.signingOut) { dispatch(WorkspacesAction.DeleteAccount) }
        }
        Column {
            if (state.diagnostics.isNotEmpty()) Does("Diagnostics", "diagnostics") { shell.present(Route.Diagnostics(state.diagnostics)) }
            state.waiting?.let { Does(it, "captures") { dispatch(WorkspacesAction.OpenCaptures) } }
            Note(state.sharing, "sharing")
        }
    }
}

@Composable
private fun Note(text: String, id: String, modifier: Modifier = Modifier) =
    Quiet(text, modifier.padding(horizontal = RowSize.inset + RowSize.pad, vertical = 6.dp).testTag(id))

@Composable
private fun Does(text: String, id: String, isDestructive: Boolean = false, isEnabled: Boolean = true, onClick: () -> Unit) =
    PressRow(Modifier.testTag(id), isEnabled = isEnabled, onClick = onClick) {
        val ink = if (isDestructive) MaterialTheme.colorScheme.error else Ink.text.now
        Text(text, color = if (isEnabled) ink else ink.copy(alpha = 0.4f), fontWeight = FontWeight.Medium)
    }

@Composable
private fun WorkspaceRow(entry: WorkspacesEntry, dispatch: Dispatch<WorkspacesAction>) = PressRow(
    Modifier.testTag("workspace:${entry.id ?: "phone"}").semantics {
        contentDescription = listOfNotNull(entry.name, entry.detail).joinToString()
        selected = entry.selected
    },
    onClick = { dispatch(WorkspacesAction.PickWorkspace(entry.id)) },
) {
    Box(Modifier.size(32.dp).background(Ink.pressed.now, RoundedCornerShape(WebTheme.Radius.lg)).clearAndSetSemantics {}, Alignment.Center) {
        if (entry.id == null) Icon(painterResource(R.drawable.smartphone), null, Modifier.size(20.dp), Ink.secondary.now)
        else Text(entry.name.trim().take(1).uppercase(), color = Ink.secondary.now, fontWeight = FontWeight.SemiBold)
    }
    Spacer(Modifier.width(12.dp))
    Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
        Text(entry.name)
        entry.detail?.let { Quiet(it) }
    }
    if (entry.selected) Icon(painterResource(R.drawable.check), null)
}

// What a person can send to someone who helps when sync does not work.
@Composable
fun DiagnosticsSheet(lines: List<String>) {
    val shell = LocalShell.current
    val context = LocalContext.current
    val app = "Lydie ${context.packageManager.getPackageInfo(context.packageName, 0).versionName}, Android ${Build.VERSION.RELEASE}"
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp), Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Diagnostics", Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            TextButton(onClick = { shell.copy((listOf(app) + lines).joinToString("\n"), "Copied") }) { Text("Copy") }
        }
        Quiet("What went wrong with sync, the newest first. It says nothing of what your pages contain.")
        lines.forEachIndexed { at, line -> Text(line, Modifier.testTag("diagnostic:$at"), fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall) }
    }
}
