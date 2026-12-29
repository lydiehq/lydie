package co.lydie.ui.screens.page

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.design.WebTheme
import co.lydie.design.optionColors
import co.lydie.screens.CollectionValue
import co.lydie.screens.LydiePropertyEdit
import co.lydie.screens.LydiePropertyLine
import co.lydie.screens.LydiePropertyType
import co.lydie.screens.PagePropertiesAction
import co.lydie.screens.PagePropertiesEffect
import co.lydie.screens.PagePropertiesState
import co.lydie.ui.R
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.now
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonPrimitive

val PageProperties = Contract("pageProperties", PagePropertiesState.serializer(), PagePropertiesAction.serializer(), PagePropertiesEffect.serializer())

// Every property of a page: those above its text are only the first of them.
@Composable
fun PagePropertiesSheet(id: String) {
    val shell = LocalShell.current
    ScreenView(
        PageProperties,
        JsonPrimitive(id),
        perform = { effect, _ ->
            when (effect) {
                is PagePropertiesEffect.EditProperty -> shell.present(Route.EditProperty(effect.page, effect.property))
                is PagePropertiesEffect.OpenAddress -> shell.open(effect.address, effect.failed)
                is PagePropertiesEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                PagePropertiesEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 24.dp)) {
            Text("Properties", Modifier.padding(bottom = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleLarge)
            state.message?.let { Quiet(it, Modifier.fillMaxWidth().padding(vertical = 40.dp).testTag("message"), TextAlign.Center) }
            for (line in state.properties) PropertyLineRow(
                line,
                press = { dispatch(PagePropertiesAction.PressProperty(line.id)) },
                write = { dispatch(PagePropertiesAction.WriteProperty(line.id, it)) },
                open = { dispatch(PagePropertiesAction.OpenAddress(line.id)) },
            )
        }
    }
}

@Composable
fun PropertyLineRow(line: LydiePropertyLine, press: () -> Unit, write: (String) -> Unit, open: () -> Unit) {
    val names = (128.dp * LocalDensity.current.fontScale).coerceAtMost(180.dp)
    Row(Modifier.fillMaxWidth().heightIn(min = RowSize.height), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Row(Modifier.width(names).clearAndSetSemantics {}, Arrangement.spacedBy(7.dp), Alignment.CenterVertically) {
            Icon(painterResource(line.type.icon), null, Modifier.size(20.dp), Ink.tertiary.now)
            Text(line.name, color = Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
        }
        Box(Modifier.weight(1f), Alignment.CenterStart) { Value(line, press, write) }
        if (line.link) RowButton("Open ${line.name}", open, Modifier.testTag("open:${line.id}")) {
            Icon(painterResource(R.drawable.arrow_outward), null, Modifier.size(20.dp), Ink.secondary.now)
        }
    }
}

@Composable
private fun Value(line: LydiePropertyLine, press: () -> Unit, write: (String) -> Unit) {
    val words = line.values.joinToString { it.text }
    val said = "${line.name}: ${words.ifEmpty { "Empty" }}"
    val id = Modifier.testTag("property:${line.id}")
    when (line.edit) {
        LydiePropertyEdit.Toggle -> Box(
            Modifier.fillMaxWidth().heightIn(min = RowSize.height).then(id).semantics { contentDescription = line.name }
                .toggleable(line.checked, line.enabled, Role.Checkbox) { press() },
            Alignment.CenterStart,
        ) { Checkbox(line.checked, null, enabled = line.enabled) }
        LydiePropertyEdit.Run -> FilledTonalButton(
            onClick = press,
            id.semantics { if (line.busy) stateDescription = "running" },
            enabled = line.enabled && !line.busy,
        ) {
            if (line.busy) CircularProgressIndicator(Modifier.padding(end = 8.dp).size(16.dp), strokeWidth = 2.dp)
            Text(line.button ?: line.name)
        }
        LydiePropertyEdit.Type -> PropertyField(line, words, write)
        LydiePropertyEdit.Open -> Box(
            Modifier.fillMaxWidth().heightIn(min = RowSize.height).then(id).saidAs(said).clickable(role = Role.Button, onClick = press),
            Alignment.CenterStart,
        ) { Shown(line.values) }
        LydiePropertyEdit.None, LydiePropertyEdit.Unknown -> Box(id.saidAs(said)) { Shown(line.values) }
    }
}

// Said as one thing, not chip by chip.
private fun Modifier.saidAs(said: String) = semantics(mergeDescendants = true) { contentDescription = said }

@Composable
private fun Shown(values: List<CollectionValue>) {
    if (values.isEmpty()) return Text("Empty", Modifier.clearAndSetSemantics {}, Ink.tertiary.now, style = MaterialTheme.typography.bodyMedium)
    FlowRow(Modifier.padding(vertical = 6.dp).clearAndSetSemantics {}, Arrangement.spacedBy(6.dp), Arrangement.spacedBy(6.dp)) {
        for (value in values) {
            val option = value.color?.let { optionColors[it.name.lowercase()] ?: optionColors.getValue("default") }
            val isChip = option != null || value.page
            Text(
                value.text,
                Modifier.background(option?.fill?.now ?: if (value.page) Ink.pressed.now else Color.Transparent, RoundedCornerShape(WebTheme.Radius.sm))
                    .padding(horizontal = if (isChip) 7.dp else 0.dp, vertical = 1.dp),
                option?.letters?.now ?: Ink.text.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

// Text, numbers and addresses, edited where they stand. One line until then.
@Composable
private fun PropertyField(line: LydiePropertyLine, shown: String, write: (String) -> Unit) {
    var draft by remember { mutableStateOf<String?>(null) }
    val focuses = LocalFocusManager.current
    val isLong = line.type == LydiePropertyType.Text && draft != null
    val commit by rememberUpdatedState {
        draft?.let { if (it != line.text) write(it) }
        draft = null
    }
    LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) { commit() }
    DisposableEffect(Unit) { onDispose { commit() } }
    val style = MaterialTheme.typography.bodyMedium.copy(color = Ink.text.now)
    BasicTextField(
        draft ?: shown,
        onValueChange = { if (draft != null) draft = it },
        // A number starts as it is stored, not as it is written.
        Modifier.fillMaxWidth().testTag("property:${line.id}").semantics { contentDescription = line.name }.onFocusChanged {
            if (it.isFocused) draft = draft ?: line.text else commit()
        },
        textStyle = style, cursorBrush = SolidColor(Ink.text.now), singleLine = !isLong, maxLines = if (isLong) 8 else 1,
        keyboardOptions = KeyboardOptions(
            if (line.type == LydiePropertyType.Text) KeyboardCapitalization.Sentences else KeyboardCapitalization.None,
            autoCorrectEnabled = line.type == LydiePropertyType.Text, line.type.keyboard, ImeAction.Done,
        ),
        keyboardActions = KeyboardActions { focuses.clearFocus() },
        decorationBox = { inner ->
            Box(Modifier.heightIn(min = RowSize.height), Alignment.CenterStart) {
                if ((draft ?: shown).isEmpty()) Text("Empty", style = style, color = Ink.tertiary.now)
                inner()
            }
        },
    )
}

// Not a number pad: "-", "%" and "1e3" are numbers too.
private val LydiePropertyType.keyboard
    get() = when (this) {
        LydiePropertyType.Url -> KeyboardType.Uri
        LydiePropertyType.Email -> KeyboardType.Email
        LydiePropertyType.Phone -> KeyboardType.Phone
        else -> KeyboardType.Text
    }

private val LydiePropertyType.icon
    get() = when (this) {
        LydiePropertyType.Title -> R.drawable.title
        LydiePropertyType.Text, LydiePropertyType.Unknown -> R.drawable.notes
        LydiePropertyType.Number -> R.drawable.tag
        LydiePropertyType.Select -> R.drawable.arrow_drop_down_circle
        LydiePropertyType.MultiSelect -> R.drawable.checklist
        LydiePropertyType.Status -> R.drawable.progress_activity
        LydiePropertyType.Date -> R.drawable.calendar_today
        LydiePropertyType.Checkbox -> R.drawable.check_box
        LydiePropertyType.Url -> R.drawable.link
        LydiePropertyType.Email -> R.drawable.mail
        LydiePropertyType.Phone -> R.drawable.call
        LydiePropertyType.Person, LydiePropertyType.CreatedBy, LydiePropertyType.UpdatedBy -> R.drawable.person
        LydiePropertyType.Files -> R.drawable.attach_file
        LydiePropertyType.Relation -> R.drawable.arrow_outward
        LydiePropertyType.Rollup -> R.drawable.hub
        LydiePropertyType.Formula -> R.drawable.functions
        LydiePropertyType.UniqueId -> R.drawable.fingerprint
        LydiePropertyType.CreatedTime, LydiePropertyType.UpdatedTime -> R.drawable.schedule
        LydiePropertyType.Button -> R.drawable.smart_button
    }
