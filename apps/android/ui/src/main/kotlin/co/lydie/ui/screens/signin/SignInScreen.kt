package co.lydie.ui.screens.signin

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.editableText
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import co.lydie.screens.LydieAccountProvider
import co.lydie.screens.SignInAction
import co.lydie.screens.SignInEffect
import co.lydie.screens.SignInPending
import co.lydie.screens.SignInState
import co.lydie.screens.SignInStep
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.openStore

val SignIn = Contract("signIn", SignInState.serializer(), SignInAction.serializer(), SignInEffect.serializer())

// What is typed stays in the fields here: it goes to the core in the one action that signs in with it. Remembered and not
// saved, since Android writes to its disk what is saved.
private class Typed {
    // Null until there is a State, which says what it starts with.
    var email: TextFieldState? = null
    val password = TextFieldState()
    val code = TextFieldState()
}

@Composable
fun SignInScreen() {
    val shell = LocalShell.current
    val place = LocalPlace.current
    val typed = remember { Typed() }
    ScreenView(
        SignIn,
        perform = { effect, _ ->
            when (effect) {
                SignInEffect.SignedIn -> shell.dismiss(place)
                SignInEffect.ClearCode -> typed.code.clearText()
                SignInEffect.OpenStore -> shell.openStore()
                SignInEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        // The password was right, or is asked for again.
        LaunchedEffect(state.step) { typed.password.clearText() }
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).imePadding().padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Text("Sign in to Lydie Cloud", Modifier.padding(bottom = 4.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            if (state.step == SignInStep.Password) Password(state, dispatch, typed) else Code(state, dispatch, typed.code)
        }
    }
}

@Composable
private fun Password(state: SignInState, dispatch: Dispatch<SignInAction>, typed: Typed) {
    val isBusy = state.pending != null
    val email = remember { typed.email ?: TextFieldState(state.email).also { typed.email = it } }
    val password = typed.password
    val next = remember { FocusRequester() }
    val canSignIn = !isBusy && email.text.isNotBlank() && password.text.isNotEmpty()
    fun signIn() = dispatch(SignInAction.SignIn(email.text.toString(), password.text.toString()))

    state.update?.let { update ->
        Text(update.text, Modifier.testTag("update"))
        TextButton(onClick = { dispatch(SignInAction.Update) }, Modifier.testTag("openStore")) { Text(update.button) }
    }
    for (provider in state.providers) {
        val (name, pending) = when (provider) {
            LydieAccountProvider.Apple -> "Apple" to SignInPending.Apple
            LydieAccountProvider.Google -> "Google" to SignInPending.Google
            LydieAccountProvider.Unknown -> continue
        }
        OutlinedButton(
            onClick = { dispatch(SignInAction.UseProvider(provider)) }, Modifier.wide(name.lowercase()), enabled = !isBusy,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onSurface), border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        ) {
            Label("Continue with $name", state.pending == pending)
        }
    }
    if (state.providers.isNotEmpty()) Quiet("Or with your email and password", Modifier.padding(top = 8.dp))
    OutlinedTextField(
        email, Modifier.fillMaxWidth().testTag("email").semantics { contentType = ContentType.Username + ContentType.EmailAddress },
        label = { Text("Email") }, lineLimits = TextFieldLineLimits.SingleLine, onKeyboardAction = { next.requestFocus() },
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Email, ImeAction.Next),
    )
    PasswordField(password, Modifier.focusRequester(next)) { if (canSignIn) signIn() }
    Failure(state.error)
    Button(onClick = ::signIn, Modifier.wide("signIn"), enabled = canSignIn) { Label("Sign in", state.pending == SignInPending.Form) }
}

@Composable
private fun Code(state: SignInState, dispatch: Dispatch<SignInAction>, code: TextFieldState) {
    val isBusy = state.pending != null
    val isNumber = state.step == SignInStep.Code
    val focus = remember { FocusRequester() }
    val canVerify = !isBusy && code.text.isNotBlank()
    fun verify() = dispatch(SignInAction.Verify(code.text.toString()))

    state.note?.let { Quiet(it, Modifier.testTag("note")) }
    OutlinedTextField(
        code, Modifier.fillMaxWidth().focusRequester(focus).testTag("code").semantics { if (isNumber) contentType = ContentType.SmsOtpCode },
        label = { Text("Code") }, lineLimits = TextFieldLineLimits.SingleLine, onKeyboardAction = { if (canVerify) verify() },
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, if (isNumber) KeyboardType.Number else KeyboardType.Ascii, ImeAction.Go),
    )
    LaunchedEffect(Unit) { focus.requestFocus() }
    Failure(state.error)
    Button(onClick = ::verify, Modifier.wide("verify"), enabled = canVerify) { Label("Continue", state.pending == SignInPending.Form) }
    state.other?.let { TextButton(onClick = { dispatch(SignInAction.UseOther) }, Modifier.wide("other"), enabled = !isBusy) { Text(it) } }
}

internal fun Modifier.wide(id: String) = fillMaxWidth().heightIn(min = 48.dp).testTag(id)

@Composable
internal fun PasswordField(password: TextFieldState, modifier: Modifier = Modifier, onGo: () -> Unit) = OutlinedSecureTextField(
    password, modifier.fillMaxWidth().testTag("password").semantics {
        contentType = ContentType.Password
        // Compose tells an accessibility service the letters themselves.
        editableText = AnnotatedString("•".repeat(password.text.length))
    },
    label = { Text("Password") }, onKeyboardAction = { onGo() },
    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
)

@Composable
internal fun Label(text: String, isPending: Boolean) {
    Text(text)
    if (isPending) {
        Spacer(Modifier.width(12.dp))
        CircularProgressIndicator(Modifier.size(18.dp), LocalContentColor.current, 2.dp)
    }
}

@Composable
private fun Quiet(text: String, modifier: Modifier) = Text(text, modifier, MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)

@Composable
internal fun Failure(error: String?) {
    if (error != null) Text(error, Modifier.testTag("error").semantics { liveRegion = LiveRegionMode.Polite }, MaterialTheme.colorScheme.error)
}
