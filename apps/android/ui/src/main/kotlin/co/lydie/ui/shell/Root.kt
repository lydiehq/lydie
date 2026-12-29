package co.lydie.ui.shell

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import co.lydie.screens.LydieHapticStyle
import co.lydie.ui.parts.Page
import co.lydie.ui.parts.ToastHost

// The stack of pages, and over it the sheets and the questions of the shell. `first` is what stands in Home's place in a
// recording, where nothing answers another screen.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Root(shell: Shell, first: (@Composable () -> Unit)? = null) {
    val view = LocalView.current
    DisposableEffect(shell, view) {
        val device = PhoneDevice(view)
        shell.device = device
        onDispose { if (shell.device === device) shell.device = null }
    }
    val page = (shell.path.last().route as? Route.Page)?.id
    LaunchedEffect(shell, page) { shell.source.shown(page) }

    @Composable
    fun Drawn(place: Shell.Place) = CompositionLocalProvider(LocalPlace provides place) {
        // Before what it draws, so that it is the last to go.
        DisposableEffect(shell, place) {
            shell.comes(place)
            onDispose { shell.goes(place) }
        }
        if (place.route == Route.Home && first != null) first() else if (!shell.source.isRecording) View(place.route)
        else if (place in shell.sheets) Unbuilt(place.route.place) else Page("") { Unbuilt(place.route.place, Modifier.padding(it)) }
    }

    CompositionLocalProvider(LocalShell provides shell) {
        NavDisplay(
            backStack = shell.path,
            onBack = shell::goBack,
            entryDecorators = listOf(rememberSaveableStateHolderNavEntryDecorator()),
        ) { place -> NavEntry(place, contentKey = place.id) { Drawn(place) } }
        for (sheet in shell.sheets) key(sheet.id) {
            ModalBottomSheet(onDismissRequest = { shell.dismiss(sheet) }) {
                Box(Modifier.fillMaxWidth()) {
                    Drawn(sheet)
                    CompositionLocalProvider(LocalPlace provides sheet) { ToastHost(Modifier.align(Alignment.BottomCenter)) }
                }
            }
        }
        shell.question?.let { Ask(it) }
        shell.notice?.let { Tell(it, shell::closeNotice) }
        shell.nameQuestion?.let { key(it) { AskName(it, shell) } }
    }
}

@Composable
private fun Ask(question: Shell.Question) = AlertDialog(
    onDismissRequest = { question.answer(false) },
    title = { Text(question.message) },
    text = question.detail?.let { { Text(it) } },
    dismissButton = { TextButton(onClick = { question.answer(false) }) { Text("Cancel") } },
    confirmButton = {
        TextButton(onClick = { question.answer(true) }, Modifier.testTag("confirm")) {
            Text(question.confirm, color = if (question.isDestructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
    },
)

@Composable
private fun Tell(notice: Shell.Notice, onClose: () -> Unit) = AlertDialog(
    onClose, title = { Text(notice.message) }, text = { Text(notice.detail) },
    confirmButton = { TextButton(onClose, Modifier.testTag("close notice")) { Text("OK") } },
)

@Composable
private fun AskName(question: Shell.NameQuestion, shell: Shell) {
    val field = remember { TextFieldState(question.title, TextRange(0, question.title.length)) }
    val focus = remember { FocusRequester() }
    fun rename() = shell.name(field.text.toString())
    AlertDialog(
        onDismissRequest = { shell.name(null) },
        title = { Text("Rename") },
        text = {
            OutlinedTextField(
                field, Modifier.fillMaxWidth().focusRequester(focus).testTag("name"), placeholder = { Text("Untitled") },
                lineLimits = TextFieldLineLimits.SingleLine, onKeyboardAction = { rename() },
            )
            LaunchedEffect(Unit) { focus.requestFocus() }
        },
        dismissButton = { TextButton(onClick = { shell.name(null) }) { Text("Cancel") } },
        confirmButton = { TextButton(onClick = ::rename, Modifier.testTag("confirm")) { Text("Rename") } },
    )
}

private class PhoneDevice(private val view: View) : Shell.Device {
    private val context get() = view.context

    override fun copy(text: String) = context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Lydie", text))

    override fun feel(style: LydieHapticStyle) {
        view.performHapticFeedback(
            when (style) {
                LydieHapticStyle.Selection, LydieHapticStyle.Unknown -> HapticFeedbackConstants.CLOCK_TICK
                LydieHapticStyle.Light -> HapticFeedbackConstants.VIRTUAL_KEY
                LydieHapticStyle.Success -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
            },
        )
    }

    override fun open(address: String) = start(Intent(Intent.ACTION_VIEW, Uri.parse(address)))

    // What makes a browser show it as a Custom Tab (developer.android.com, "Custom Tabs"): the key of a session, without one.
    override fun openTab(address: String) =
        start(Intent(Intent.ACTION_VIEW, Uri.parse(address)).putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) }))

    override fun openSettings() = start(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))

    override fun share(text: String) {
        start(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
    }

    private fun start(intent: Intent) = try {
        context.startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    }
}
