package co.lydie.ui.screens.account

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import co.lydie.screens.DeleteAccountAction
import co.lydie.screens.DeleteAccountEffect
import co.lydie.screens.DeleteAccountPhase
import co.lydie.screens.DeleteAccountState
import co.lydie.ui.parts.Quiet
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.screens.signin.Failure
import co.lydie.ui.screens.signin.Label
import co.lydie.ui.screens.signin.PasswordField
import co.lydie.ui.screens.signin.wide
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.openStore

val DeleteAccount = Contract("deleteAccount", DeleteAccountState.serializer(), DeleteAccountAction.serializer(), DeleteAccountEffect.serializer())

@Composable
fun DeleteAccountSheet() {
    val shell = LocalShell.current
    ScreenView(
        DeleteAccount,
        perform = { effect, dispatch ->
            when (effect) {
                DeleteAccountEffect.GoHome -> shell.goHome()
                is DeleteAccountEffect.Deleted -> shell.notice(effect.message, effect.detail)
                DeleteAccountEffect.OpenStore -> shell.openStore()
                is DeleteAccountEffect.Confirm -> shell.ask(effect.message, effect.detail, effect.confirm, effect.destructive) { dispatch(DeleteAccountAction.Answer(effect.ask, it)) }
                DeleteAccountEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        // Nobody is signed in any more, whatever else State still has.
        if (state.notes.isNotEmpty()) Form(state, dispatch)
    }
}

// What is typed leaves these fields in the one action that deletes, and is remembered, not saved, as in SignInScreen.kt.
@Composable
private fun Form(state: DeleteAccountState, dispatch: Dispatch<DeleteAccountAction>) {
    val password = remember { TextFieldState() }
    val code = remember { TextFieldState() }
    val isReady = !state.pending && (!state.password || password.text.isNotEmpty()) && (state.code == null || code.text.isNotBlank())
    fun delete() {
        if (isReady) dispatch(DeleteAccountAction.DeleteAccount("${password.text}".takeIf { state.password }, "${code.text}".takeIf { state.code != null }))
    }
    Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), Arrangement.spacedBy(8.dp)) {
        SheetTitle("Delete account")
        Column(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(12.dp)) {
            state.notes.forEachIndexed { at, note -> Text(note, Modifier.testTag("note:$at"), style = MaterialTheme.typography.bodyMedium) }
            state.update?.let { update ->
                Text(update.text, Modifier.testTag("update"))
                TextButton({ dispatch(DeleteAccountAction.Update) }, Modifier.testTag("openStore")) { Text(update.button) }
            }
            if (state.phase == DeleteAccountPhase.Loading) CircularProgressIndicator(Modifier.testTag("loading").semantics { contentDescription = "Loading" })
            if (state.password) PasswordField(password, onGo = ::delete)
            state.code?.let { called ->
                Quiet(called, Modifier.testTag("called"))
                OutlinedTextField(
                    code, Modifier.fillMaxWidth().testTag("code").semantics { contentType = ContentType.SmsOtpCode }, label = { Text("Code") }, lineLimits = TextFieldLineLimits.SingleLine,
                    onKeyboardAction = { delete() },
                    // A backup code has letters.
                    keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Ascii, ImeAction.Done),
                )
            }
            state.message?.let { Quiet(it, Modifier.testTag("message")) }
            state.retry?.let { TextButton({ dispatch(DeleteAccountAction.Retry) }, Modifier.testTag("retry")) { Text(it) } }
            Failure(state.error)
            if (state.phase == DeleteAccountPhase.Ready) Button(
                ::delete, Modifier.wide("delete"), enabled = isReady,
                colors = ButtonDefaults.buttonColors(MaterialTheme.colorScheme.error, MaterialTheme.colorScheme.onError),
            ) { Label(state.button, state.pending) }
        }
    }
}
