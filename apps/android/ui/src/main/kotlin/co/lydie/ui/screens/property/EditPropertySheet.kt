package co.lydie.ui.screens.property

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.screens.EditPropertyAction
import co.lydie.screens.EditPropertyEditor
import co.lydie.screens.EditPropertyEffect
import co.lydie.screens.EditPropertyEnd
import co.lydie.screens.EditPropertyState
import co.lydie.screens.EditPropertyTime
import co.lydie.screens.LydiePropertyType
import co.lydie.screens.LydieSheetPhase
import co.lydie.screens.LydieToastStyle
import co.lydie.ui.R
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PickRow
import co.lydie.ui.parts.PressRow
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.SearchRow
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.screens.page.keyboard
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Dispatch
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonElement

val EditProperty = Contract("editProperty", EditPropertyState.serializer(), EditPropertyAction.serializer(), EditPropertyEffect.serializer())

// One property of a page. `open`: the page and the property.
@Composable
fun EditPropertySheet(open: JsonElement) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    // Goes up with each value that was refused: a field shows again what is stored.
    var refused by remember { mutableIntStateOf(0) }
    ScreenView(
        EditProperty,
        open,
        perform = { effect, _ ->
            when (effect) {
                EditPropertyEffect.Close -> shell.dismiss(place)
                is EditPropertyEffect.Toast -> {
                    if (effect.style == LydieToastStyle.Error) refused++
                    shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                }
                EditPropertyEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().imePadding(), Arrangement.spacedBy(8.dp)) {
            if (state.title.isNotEmpty()) SheetTitle(state.title)
            when (val editor = state.editor) {
                is EditPropertyEditor.Choices -> Choices(editor, dispatch)
                is EditPropertyEditor.Date -> Dates(editor, dispatch)
                is EditPropertyEditor.Text -> Letters(state.title, editor, refused, dispatch)
                is EditPropertyEditor.None -> Message(editor.note)
                EditPropertyEditor.Unknown -> Message("Editing this needs a newer version of Lydie")
                null -> if (state.phase == LydieSheetPhase.Loading) Box(Modifier.fillMaxWidth().padding(40.dp), Alignment.Center) { Waiting() } else state.message?.let { Message(it) }
            }
        }
    }
}

@Composable
private fun Choices(editor: EditPropertyEditor.Choices, dispatch: Dispatch<EditPropertyAction>) {
    SearchRow("", editor.placeholder) { dispatch(EditPropertyAction.Search(it)) }
    LazyColumn(Modifier.testTag("list"), contentPadding = PaddingValues(bottom = 24.dp)) {
        for (choice in editor.choices) {
            choice.heading?.let { heading ->
                item("heading:${choice.id}") { Quiet(heading, Modifier.padding(start = RowSize.inset + RowSize.pad, top = 14.dp, bottom = 2.dp).semantics { heading() }) }
            }
            item("choice:${choice.id}") {
                PickRow("choice:${choice.id}", choice.label, color = choice.color, isSelected = choice.selected) { dispatch(EditPropertyAction.PickChoice(choice.id)) }
            }
        }
        editor.create?.let { create -> item("create") { PickRow("create", create, R.drawable.add) { dispatch(EditPropertyAction.CreateChoice) } } }
        editor.note?.let { note -> item("note") { Message(note) } }
        editor.other?.let { other -> item("other") { PickRow("other", other, R.drawable.more_horiz) { dispatch(EditPropertyAction.ToggleOther) } } }
    }
}

@Composable
private fun Dates(editor: EditPropertyEditor.Date, dispatch: Dispatch<EditPropertyAction>) = Column(
    Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
) {
    val side = Modifier.padding(horizontal = RowSize.inset + RowSize.pad)
    editor.end?.let { end ->
        SingleChoiceSegmentedButtonRow(side.fillMaxWidth().padding(bottom = 8.dp)) {
            listOf(EditPropertyEnd.Start to "Start", EditPropertyEnd.End to "End").forEachIndexed { at, (each, label) ->
                SegmentedButton(end == each, { dispatch(EditPropertyAction.PickEnd(each)) }, SegmentedButtonDefaults.itemShape(at, 2), Modifier.testTag("end:$label")) { Text(label) }
            }
        }
    }
    DaysPicker(editor.from, editor.to, editor.today, side) { dispatch(EditPropertyAction.PickDay(it)) }
    for (time in editor.times) TimeRow(time, dispatch)
    editor.note?.let { Text(it, side.padding(vertical = 4.dp).testTag("note"), MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
    editor.ranged?.let { ranged ->
        Row(
            Modifier.fillMaxWidth().testTag("ranged").toggleable(ranged, role = Role.Switch) { dispatch(EditPropertyAction.SetRanged(it)) }.then(side).heightIn(min = RowSize.height),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("End date", Modifier.weight(1f))
            Switch(ranged, null)
        }
    }
    PickRow("today", "Today", R.drawable.calendar_today) { dispatch(EditPropertyAction.PickToday) }
    if (editor.canClear) PickRow("clear", "Clear", R.drawable.cancel) { dispatch(EditPropertyAction.Clear) }
}

// "14:30", written as the phone writes a time.
@Composable
private fun TimeRow(time: EditPropertyTime, dispatch: Dispatch<EditPropertyAction>) {
    val isLong = DateFormat.is24HourFormat(LocalContext.current)
    val set = runCatching { LocalTime.parse(time.text) }.getOrNull()
    var isOpen by remember { mutableStateOf(false) }
    val shown = set?.format(DateTimeFormatter.ofPattern(if (isLong) "HH:mm" else "h:mm a")) ?: "–"
    val name = if (time.end == EditPropertyEnd.End) "end" else "start"
    PressRow(
        Modifier.testTag("time:$name").semantics {
            contentDescription = time.label
            stateDescription = shown
        },
        isEnabled = time.enabled, onClick = { isOpen = true },
    ) {
        Text(time.label, Modifier.weight(1f), if (time.enabled) Ink.text.now else Ink.tertiary.now)
        Text(shown, color = Ink.secondary.now)
    }
    if (isOpen) TimeQuestion(set ?: LocalTime.of(9, 0), isLong, { isOpen = false }) { dispatch(EditPropertyAction.TypeTime(time.end, it.format(DateTimeFormatter.ofPattern("HH:mm")))) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TimeQuestion(from: LocalTime, isLong: Boolean, onClose: () -> Unit, onPick: (LocalTime) -> Unit) {
    val state = rememberTimePickerState(from.hour, from.minute, isLong)
    AlertDialog(
        onClose,
        text = { TimeInput(state) },
        dismissButton = { TextButton(onClose) { Text("Cancel") } },
        confirmButton = {
            TextButton(
                {
                    onClose()
                    onPick(LocalTime.of(state.hour, state.minute))
                },
                Modifier.testTag("confirm"),
            ) { Text("OK") }
        },
    )
}

// What is typed is written as the field is left, which closing the sheet and the app does too.
@Composable
private fun Letters(name: String, editor: EditPropertyEditor.Text, refused: Int, dispatch: Dispatch<EditPropertyAction>) {
    var text by remember { mutableStateOf(editor.text) }
    var isTyped by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    val focuses = LocalFocusManager.current
    val isLong = editor.type == LydiePropertyType.Text
    val write by rememberUpdatedState {
        if (isTyped) {
            isTyped = false
            dispatch(EditPropertyAction.WriteText(text))
        }
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
    LaunchedEffect(editor.text, refused) { if (!isTyped) text = editor.text }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { write() }
    DisposableEffect(Unit) { onDispose { write() } }
    OutlinedTextField(
        text,
        onValueChange = {
            if (it != text) {
                text = it
                isTyped = true
            }
        },
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 24.dp).focusRequester(focus).testTag("field").semantics { contentDescription = name }
            .onFocusChanged { if (!it.isFocused) write() },
        placeholder = { Text("Empty") }, singleLine = !isLong, maxLines = if (isLong) 12 else 1,
        keyboardOptions = KeyboardOptions(
            if (isLong) KeyboardCapitalization.Sentences else KeyboardCapitalization.None, autoCorrectEnabled = isLong, editor.type.keyboard,
            if (isLong) ImeAction.Default else ImeAction.Done,
        ),
        keyboardActions = KeyboardActions { focuses.clearFocus() },
    )
}
