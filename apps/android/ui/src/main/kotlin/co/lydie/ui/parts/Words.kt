package co.lydie.ui.parts

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.OptionColor
import co.lydie.design.WebTheme
import co.lydie.design.optionColors
import co.lydie.screens.CollectionValue
import co.lydie.screens.LydieColor

val LydieColor.option: OptionColor get() = optionColors[name.lowercase()] ?: optionColors.getValue("default")

@Composable
fun Chip(text: String, color: LydieColor, style: TextStyle = LocalTextStyle.current) = Text(
    text, Modifier.background(color.option.fill.now, RoundedCornerShape(WebTheme.Radius.sm)).padding(horizontal = 7.dp, vertical = 1.dp),
    color.option.letters.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = style,
)

// Values beside each other: on one line, what does not fit cut off, or on as many as they need. Said by what they are in.
@Composable
fun Words(values: List<CollectionValue>, wraps: Boolean = false, isStrong: Boolean = false, style: TextStyle = MaterialTheme.typography.bodyMedium, room: Dp = 6.dp) {
    val quiet = Modifier.clearAndSetSemantics {}
    if (values.isEmpty()) {
        if (wraps) Text("Empty", quiet, Ink.tertiary.now, style = style)
        return
    }
    val each = @Composable {
        for (value in values) {
            val color = value.color
            if (color != null) Chip(value.text, color, style) else Text(
                value.text,
                Modifier.background(if (value.page) Ink.pressed.now else Color.Transparent, RoundedCornerShape(WebTheme.Radius.sm)).padding(horizontal = if (value.page) 7.dp else 0.dp, vertical = 1.dp),
                if (value.page || isStrong) Ink.text.now else Ink.secondary.now, maxLines = 1, overflow = TextOverflow.Ellipsis, style = style,
            )
        }
    }
    if (wraps) FlowRow(quiet.padding(vertical = room), Arrangement.spacedBy(6.dp), Arrangement.spacedBy(6.dp)) { each() }
    else Row(quiet.clipToBounds(), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) { each() }
}
