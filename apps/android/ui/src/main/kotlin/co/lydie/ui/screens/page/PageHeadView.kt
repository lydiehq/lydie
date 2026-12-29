package co.lydie.ui.screens.page

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.PageHeadAction
import co.lydie.screens.PageHeadContent
import co.lydie.screens.PageHeadState
import co.lydie.ui.R
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Dispatch

// The cover, the icon, the title and the first properties of a page.
@Composable
fun PageHeadView(page: String, isNew: Boolean, state: PageHeadState, dispatch: Dispatch<PageHeadAction>) = Column(Modifier.fillMaxWidth()) {
    state.cover?.let { PageCover(page, it) }
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 12.dp), Arrangement.spacedBy(8.dp)) {
        state.icon?.let { icon ->
            Box(Modifier.testTag("icon").semantics { contentDescription = "Icon" }) { PageMark(icon, state.content == PageHeadContent.Collection, 40) }
        }
        val style = MaterialTheme.typography.headlineMedium.copy(color = Ink.text.now, fontSize = 30.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold)
        if (state.canEdit) TitleField(isNew, state, dispatch, style) else SelectionContainer { Text(state.title, Modifier.testTag("title"), style = style) }
        Column {
            for (line in state.properties) PropertyLineRow(
                line,
                press = { dispatch(PageHeadAction.PressProperty(line.id)) },
                write = { dispatch(PageHeadAction.WriteProperty(line.id, it)) },
                open = { dispatch(PageHeadAction.OpenAddress(line.id)) },
            )
        }
    }
    state.more?.let { more ->
        PressRow(Modifier.testTag("more properties"), onClick = { dispatch(PageHeadAction.ShowProperties) }) {
            Icon(painterResource(R.drawable.expand_more), null, Modifier.size(20.dp), Ink.tertiary.now)
            Spacer(Modifier.width(7.dp))
            Quiet(more)
        }
    }
}

@Composable
private fun TitleField(isNew: Boolean, state: PageHeadState, dispatch: Dispatch<PageHeadAction>, style: TextStyle) {
    var field by remember { mutableStateOf(TextFieldValue(state.titleText, TextRange(state.titleText.length))) }
    // What was typed and has not come back in a State yet: that one would undo what was typed since.
    val sent = remember { mutableListOf<String>() }
    var isFocused by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val focuses = LocalFocusManager.current

    LaunchedEffect(Unit) { if (isNew) focus.requestFocus() }
    LaunchedEffect(state.titleText) {
        val at = sent.indexOf(state.titleText)
        if (at >= 0) repeat(at + 1) { sent.removeAt(0) } else {
            sent.clear()
            if (field.text != state.titleText) field = TextFieldValue(state.titleText, TextRange(state.titleText.length))
        }
    }
    // Leaving the app must not lose the last letters.
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { if (isFocused) dispatch(PageHeadAction.LeaveTitle) }

    BasicTextField(
        field,
        onValueChange = { next ->
            // Enter ends the title.
            if ('\n' in next.text && next.text.replace("\n", "") == field.text) return@BasicTextField focuses.clearFocus()
            val text = next.text.replace('\n', ' ').take(255)
            val changed = text != field.text
            field = if (text == next.text) next else next.copy(text, TextRange(next.selection.end.coerceAtMost(text.length)))
            if (changed) {
                sent += text
                dispatch(PageHeadAction.TypeTitle(text))
            }
        },
        Modifier.fillMaxWidth().focusRequester(focus).testTag("title").semantics { contentDescription = "Title" }.onFocusChanged {
            if (isFocused && !it.isFocused) dispatch(PageHeadAction.LeaveTitle)
            isFocused = it.isFocused
        },
        textStyle = style, cursorBrush = SolidColor(Ink.text.now),
        keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences, imeAction = ImeAction.Next), keyboardActions = KeyboardActions { focuses.clearFocus() },
        decorationBox = { inner ->
            if (field.text.isEmpty()) Text(state.placeholder, style = style, color = Ink.tertiary.now)
            inner()
        },
    )
}
