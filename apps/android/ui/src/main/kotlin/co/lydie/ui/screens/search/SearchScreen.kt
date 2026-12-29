package co.lydie.ui.screens.search

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.LydiePageHit
import co.lydie.screens.LydieRowMenu
import co.lydie.screens.PageMenuItem
import co.lydie.screens.SearchAction
import co.lydie.screens.SearchEffect
import co.lydie.screens.SearchState
import co.lydie.ui.R
import co.lydie.ui.parts.Page
import co.lydie.ui.parts.PageMark
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.Swipes
import co.lydie.ui.parts.markWidth
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.PageMenu
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import co.lydie.ui.shell.menuActions
import kotlinx.coroutines.flow.drop
import kotlinx.serialization.json.JsonPrimitive

val Search = Contract("search", SearchState.serializer(), SearchAction.serializer(), SearchEffect.serializer())

// The pages to go back to, then what is found.
@Composable
fun SearchScreen() {
    val shell = LocalShell.current
    ScreenView(
        Search,
        JsonPrimitive(""),
        perform = { effect, _ ->
            when (effect) {
                is SearchEffect.OpenPage -> shell.open(effect.page, effect.isNew)
                is SearchEffect.PreparePage -> Unit
                is SearchEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                is SearchEffect.Haptic -> shell.feel(effect.style)
                SearchEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        val field = rememberTextFieldState(state.text)
        LaunchedEffect(field) { snapshotFlow { field.text.toString() }.drop(1).collect { dispatch(SearchAction.Search(it)) } }
        Page("Search", bar = { Field(field) }) { Found(state, dispatch, it) }
    }
}

@Composable
private fun Field(field: TextFieldState) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    // Not again on the way back from a page that was found.
    var isNew by rememberSaveable { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        if (isNew) focus.requestFocus()
        isNew = false
    }
    BasicTextField(
        field, Modifier.fillMaxWidth().focusRequester(focus).testTag("search field").semantics { contentDescription = "Search" },
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = Ink.text.now), cursorBrush = SolidColor(Ink.text.now),
        lineLimits = TextFieldLineLimits.SingleLine, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), onKeyboardAction = { keyboard?.hide() },
        decorator = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (field.text.isEmpty()) Text("Search", color = Ink.secondary.now, style = MaterialTheme.typography.bodyLarge)
                inner()
                if (field.text.isNotEmpty()) IconButton(onClick = { field.clearText() }, Modifier.align(Alignment.CenterEnd)) {
                    Icon(painterResource(R.drawable.close), "Clear")
                }
            }
        },
    )
}

@Composable
private fun Found(state: SearchState, dispatch: Dispatch<SearchAction>, padding: PaddingValues) {
    val menus = remember(state.menus) { state.menus.associateBy(LydieRowMenu::id) }
    LazyColumn(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).imePadding().testTag("list"), contentPadding = PaddingValues(bottom = 24.dp)) {
        state.heading?.let { heading ->
            item("heading") {
                Text(
                    heading, Modifier.padding(horizontal = RowSize.inset + RowSize.pad, vertical = 8.dp).testTag("heading").semantics { heading() },
                    Ink.secondary.now, style = MaterialTheme.typography.titleSmall,
                )
            }
        }
        items(state.hits, key = { "hit:${it.id}" }) { HitRow(it, menus[it.menu]?.actions.orEmpty(), dispatch) }
        state.message?.let { message -> item("message") { Quiet(message, Modifier.fillMaxWidth().padding(32.dp).testTag("message"), TextAlign.Center) } }
        state.retry?.let { retry -> item("retry") { Box(Modifier.fillMaxWidth(), Alignment.Center) { TextButton(onClick = { dispatch(SearchAction.Retry) }) { Text(retry) } } } }
        state.create?.let { create ->
            item("create") {
                PressRow(onClick = { dispatch(SearchAction.CreatePage) }) {
                    Icon(painterResource(R.drawable.add), null, Modifier.size(markWidth()))
                    Spacer(Modifier.width(RowSize.gap))
                    Text(create)
                }
            }
        }
    }
}

@Composable
private fun HitRow(hit: LydiePageHit, actions: List<PageMenuItem>, dispatch: Dispatch<SearchAction>) {
    val shell = LocalShell.current
    var isOpen by remember { mutableStateOf(false) }
    val spoken = remember(hit.id, actions) { menuActions(hit.id, actions, shell) }
    Box {
        Swipes(hit.id, actions) {
            PressRow(
                Modifier.testTag("hit:${hit.id}").semantics {
                    contentDescription = listOfNotNull(hit.title, hit.where).joinToString()
                    customActions = spoken
                },
                onPress = { dispatch(SearchAction.PressPage(hit.id)) },
                onHold = { isOpen = true },
                onClick = { dispatch(SearchAction.OpenPage(hit.id)) },
            ) {
                PageMark(hit.icon, hit.collection)
                Spacer(Modifier.width(RowSize.gap))
                Column(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    Text(hit.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (hit.snippet.isNotEmpty()) Text(
                        buildAnnotatedString {
                            for (part in hit.snippet) if (part.marked) withStyle(SpanStyle(Ink.text.now, fontWeight = FontWeight.SemiBold)) { append(part.text) } else append(part.text)
                        },
                        color = Ink.secondary.now, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                    )
                    hit.where?.let { Text(it, color = Ink.tertiary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall) }
                }
            }
        }
        PageMenu(hit.id, actions, isOpen) { isOpen = false }
    }
}
