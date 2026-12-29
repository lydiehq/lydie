package co.lydie.ui.parts

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.ui.R
import kotlinx.coroutines.flow.drop

// The letters of a search. `isFocused`: it takes the keyboard as it comes, and not again on the way back to it.
@Composable
fun SearchBox(field: TextFieldState, hint: String, isFocused: Boolean = false) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    var isNew by rememberSaveable { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        if (isNew && isFocused) focus.requestFocus()
        isNew = false
    }
    BasicTextField(
        field, Modifier.fillMaxWidth().focusRequester(focus).testTag("search field").semantics { contentDescription = hint },
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = Ink.text.now), cursorBrush = SolidColor(Ink.text.now),
        lineLimits = TextFieldLineLimits.SingleLine, keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search),
        onKeyboardAction = { keyboard?.hide() },
        decorator = { inner ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) {
                    if (field.text.isEmpty()) Text(hint, color = Ink.secondary.now, style = MaterialTheme.typography.bodyLarge)
                    inner()
                }
                if (field.text.isNotEmpty()) RowButton("Clear", { field.clearText() }) { Icon(painterResource(R.drawable.close), null, Modifier.size(20.dp)) }
            }
        },
    )
}

// A search at the top of a sheet or a list. `text`: what State says is searched for.
@Composable
fun SearchRow(text: String, hint: String, modifier: Modifier = Modifier, isFocused: Boolean = false, onSearch: (String) -> Unit) {
    val field = rememberTextFieldState(text)
    val says by rememberUpdatedState(onSearch)
    LaunchedEffect(field) { snapshotFlow { field.text.toString() }.drop(1).collect { says(it) } }
    Row(
        modifier.fillMaxWidth().padding(horizontal = RowSize.inset + RowSize.pad - 4.dp).clip(CircleShape).background(Ink.pressed.now)
            .heightIn(min = RowSize.height).padding(start = RowSize.pad),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.search), null, Modifier.padding(end = RowSize.gap).size(20.dp))
        SearchBox(field, hint, isFocused)
    }
}
