package co.lydie.ui.screens.comments

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.clickable
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.CommentsAction
import co.lydie.screens.CommentsEffect
import co.lydie.screens.CommentsField
import co.lydie.screens.CommentsState
import co.lydie.screens.CommentsThread
import co.lydie.screens.LydieSheetPhase
import co.lydie.screens.LydieToastStyle
import co.lydie.ui.R
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonElement

val Comments = Contract("comments", CommentsState.serializer(), CommentsAction.serializer(), CommentsEffect.serializer())

// The comments of a page, over it. `open`: the page, and the thread it opens with.
@Composable
fun CommentsSheet(open: JsonElement) {
    val shell = LocalShell.current
    ScreenView(
        Comments,
        open,
        perform = { effect, dispatch ->
            when (effect) {
                is CommentsEffect.Deleted -> shell.say(
                    Shell.Said(LydieToastStyle.Info, effect.message, lasts = effect.durationMs, key = effect.key, button = effect.undo) {
                        dispatch(CommentsAction.UndoDelete(effect.comment))
                    },
                )
                is CommentsEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                CommentsEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().imePadding(), Arrangement.spacedBy(8.dp)) {
            SheetTitle("Comments")
            Threads(state, dispatch)
        }
    }
}

@Composable
private fun Threads(state: CommentsState, dispatch: Dispatch<CommentsAction>) {
    val list = rememberLazyListState()
    val threads = state.threads + state.resolved?.threads.orEmpty()
    // One that was just written, or whose passage was pressed.
    val opened = threads.firstOrNull { it.open }?.id
    val keys = buildList {
        if (state.compose != null) add("new")
        addAll(state.threads.map { it.id })
        if (state.message != null) add("message")
        if (state.resolved != null) add("resolved")
        addAll(state.resolved?.threads.orEmpty().map { it.id })
    }
    LaunchedEffect(opened) {
        val at = keys.indexOf(opened ?: return@LaunchedEffect)
        if (at >= 0 && list.layoutInfo.visibleItemsInfo.none { it.key == opened }) list.animateScrollToItem(at)
    }
    LazyColumn(Modifier.fillMaxWidth().testTag("list"), list, PaddingValues(start = 16.dp, end = 16.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        state.compose?.let { compose ->
            item("new") {
                Card {
                    state.passage?.let { Passage(it, false, Modifier.testTag("passage")) }
                    // A passage is only there when "Comment" was pressed on it.
                    Field(compose, null, isFocused = state.passage != null, dispatch)
                }
            }
        }
        for (thread in state.threads) item(thread.id) { Thread(thread, dispatch) }
        state.message?.let { item("message") { Message(it) } }
        if (state.phase == LydieSheetPhase.Loading) item("loading") { Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { Waiting() } }
        state.resolved?.let { resolved ->
            item("resolved") {
                TextButton(
                    { dispatch(CommentsAction.ToggleResolved) },
                    Modifier.testTag("resolved").semantics { stateDescription = if (resolved.shown) "expanded" else "collapsed" }, enabled = resolved.canToggle,
                ) { Text(resolved.label) }
            }
            for (thread in resolved.threads) item(thread.id) { Thread(thread, dispatch) }
        }
    }
}

@Composable
private fun Card(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(RowSize.radius)).background(Ink.pressed.now).then(modifier).padding(12.dp), Arrangement.spacedBy(10.dp), content = content,
)

// Of the page's text, what a thread is about.
@Composable
private fun Passage(text: String, isGone: Boolean, modifier: Modifier = Modifier) {
    val line = Ink.outline.now
    Column(modifier.semantics(mergeDescendants = true) {}.drawBehind { drawRect(line, size = Size(2.dp.toPx(), size.height)) }.padding(start = 10.dp)) {
        Text(text, color = Ink.secondary.now, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        if (isGone) Quiet("No longer in the page")
    }
}

// Closed, its first message, which opens it; open, every message and what can be done.
@Composable
private fun Thread(thread: CommentsThread, dispatch: Dispatch<CommentsAction>) {
    if (!thread.open) {
        val said = listOfNotNull(thread.passage, "No longer in the page".takeIf { thread.passageGone }, thread.by, thread.`when`, thread.text, thread.replyCount).joinToString()
        return Card(
            Modifier.testTag("thread:${thread.id}").semantics { contentDescription = said }.clickable(role = Role.Button) { dispatch(CommentsAction.OpenThread(thread.id)) },
        ) {
            Column(Modifier.clearAndSetSemantics {}, Arrangement.spacedBy(8.dp)) {
                thread.passage?.let { Passage(it, thread.passageGone) }
                Words(thread.by, thread.`when`, thread.text, 3)
                thread.replyCount?.let { Quiet(it) }
            }
        }
    }
    Card {
        thread.passage?.let { Passage(it, thread.passageGone, Modifier.testTag("passage:${thread.id}")) }
        MessageRow(thread.id, thread.by, thread.`when`, thread.text, thread.canEdit, thread.edit, thread.canDelete, dispatch)
        for (reply in thread.replies) MessageRow(reply.id, reply.by, reply.`when`, reply.text, reply.canEdit, reply.edit, reply.canDelete, dispatch)
        thread.reply?.let { Field(it, thread.id, isFocused = false, dispatch) }
        if (thread.resolve != null || thread.canDelete) Row {
            thread.resolve?.let { TextButton({ dispatch(CommentsAction.ResolveThread(thread.id)) }, Modifier.testTag("resolve:${thread.id}")) { Text(it) } }
            if (thread.canDelete) TextButton({ dispatch(CommentsAction.DeleteComment(thread.id)) }, Modifier.testTag("delete:${thread.id}")) { Text("Delete", color = Ink.danger.now) }
        }
    }
}

@Composable
private fun MessageRow(id: String, by: String, at: String, text: String, canEdit: Boolean, edit: CommentsField?, canDelete: Boolean, dispatch: Dispatch<CommentsAction>) {
    if (edit != null) return Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Said(by, at)
        Field(
            edit, "edit:$id", isFocused = true, onType = { dispatch(CommentsAction.TypeEdit(id, it)) }, onSend = { dispatch(CommentsAction.SaveEdit(id)) },
            onCancel = { dispatch(CommentsAction.CancelEdit(id)) },
        )
    }
    val shell = LocalShell.current
    var isOpen by remember { mutableStateOf(false) }
    fun copy() = shell.copy(text, "Copied")
    fun change() = dispatch(CommentsAction.EditComment(id))
    fun delete() = dispatch(CommentsAction.DeleteComment(id))
    Box {
        Box(
            Modifier.fillMaxWidth().testTag("message:$id").clearAndSetSemantics {
                contentDescription = "$by, $at, $text"
                customActions = listOfNotNull(
                    CustomAccessibilityAction("Copy") {
                        copy()
                        true
                    },
                    CustomAccessibilityAction("Edit") {
                        change()
                        true
                    }.takeIf { canEdit },
                    CustomAccessibilityAction("Delete") {
                        delete()
                        true
                    }.takeIf { canDelete },
                )
            }.combinedClickable(onLongClickLabel = "Show menu", onLongClick = { isOpen = true }, interactionSource = null, indication = null) {},
        ) { Words(by, at, text) }
        DropdownMenu(isOpen, { isOpen = false }) {
            @Composable
            fun Item(name: String, icon: Int, does: () -> Unit) = DropdownMenuItem(
                { Text(name) },
                {
                    isOpen = false
                    does()
                },
                Modifier.testTag("menu:$name"), { Icon(painterResource(icon), null) },
            )
            Item("Copy", R.drawable.content_copy, ::copy)
            if (canEdit) Item("Edit", R.drawable.edit, ::change)
            if (canDelete) Item("Delete", R.drawable.delete, ::delete)
        }
    }
}

@Composable
private fun Words(by: String, at: String, text: String, lines: Int = Int.MAX_VALUE) = Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
    Said(by, at)
    Text(text, maxLines = lines, overflow = TextOverflow.Ellipsis)
}

// Who, and when.
@Composable
private fun Said(by: String, at: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
        Text(by, Modifier.weight(1f, fill = false), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        Text(at, color = Ink.secondary.now, maxLines = 1, style = MaterialTheme.typography.bodySmall)
    }
}

// `thread`: null for a comment of its own.
@Composable
private fun Field(field: CommentsField, thread: String?, isFocused: Boolean, dispatch: Dispatch<CommentsAction>) =
    Field(field, thread ?: "new", isFocused, onType = { dispatch(CommentsAction.TypeComment(thread, it)) }, onSend = { dispatch(CommentsAction.SendComment(thread)) })

// Where a comment is written, or changed. The core keeps the text, and empties it once it is saved.
@Composable
private fun Field(field: CommentsField, id: String, isFocused: Boolean, onType: (String) -> Unit, onSend: () -> Unit, onCancel: (() -> Unit)? = null) {
    val focus = remember { FocusRequester() }
    // The keyboard is ahead of what the core has heard.
    var text by remember { mutableStateOf(field.text) }
    // What was sent, while the text still begins with it: more can be typed before the answer.
    var sent by remember { mutableStateOf<String?>(null) }
    fun type(next: String) {
        text = next
        onType(next)
    }
    LaunchedEffect(field.text) {
        val gone = sent
        if (field.text.isNotEmpty() || gone == null) return@LaunchedEffect
        sent = null
        text = text.removePrefix(gone)
        if (text.isNotEmpty()) type(text)
    }
    LaunchedEffect(Unit) { if (isFocused) focus.requestFocus() }
    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            text,
            onValueChange = { next ->
                if (next == text) return@OutlinedTextField
                if (sent?.let(next::startsWith) == false) sent = null
                type(next)
            },
            Modifier.fillMaxWidth().focusRequester(focus).testTag("field:$id").semantics { contentDescription = field.label },
            placeholder = { Text(field.label, Modifier.clearAndSetSemantics {}) }, maxLines = 8, keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            onCancel?.let { TextButton(it, Modifier.testTag("cancel:$id"), enabled = !field.busy) { Text("Cancel") } }
            if (field.canSend || field.busy) Button(
                {
                    sent = text
                    onSend()
                },
                Modifier.testTag("send:$id"), enabled = !field.busy,
            ) { Text(field.button) }
        }
    }
}
