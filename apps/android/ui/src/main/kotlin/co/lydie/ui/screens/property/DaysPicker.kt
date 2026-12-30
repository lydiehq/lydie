package co.lydie.ui.screens.property

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.RowSize
import co.lydie.ui.R
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.now
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

// A month of days. Material's own pickers keep what is picked themselves: they say nothing when a day is tapped again, and know one
// way only for a range to grow. Here there may be no day, or a range, and what a tap sets is the core's to say.
@Composable
fun DaysPicker(from: String?, to: String?, today: String, modifier: Modifier, onPick: (String) -> Unit) {
    fun day(text: String?) = text?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    val (first, last, now) = Triple(day(from), day(to) ?: day(from), day(today))
    var month by remember { mutableStateOf(YearMonth.from(first ?: now ?: LocalDate.now())) }
    // A day that was set elsewhere, as by "Today", may be in another month.
    LaunchedEffect(first) { first?.let { month = YearMonth.from(it) } }
    val locale = Locale.getDefault()
    val spoken = remember(locale) { DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEEMMMMd"), locale) }

    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                month.format(DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "MMMMyyyy"), locale)),
                Modifier.weight(1f).testTag("month").semantics { heading() }, style = MaterialTheme.typography.titleMedium,
            )
            RowButton("Month before", { month = month.minusMonths(1) }) { Icon(painterResource(R.drawable.chevron_left), null) }
            RowButton("Next month", { month = month.plusMonths(1) }) { Icon(painterResource(R.drawable.chevron_right), null) }
        }
        // As the collection's own calendar has it, a week begins on Monday.
        Row(Modifier.clearAndSetSemantics {}) {
            for (each in DayOfWeek.entries) Box(Modifier.weight(1f).height(28.dp), Alignment.Center) {
                Text(each.getDisplayName(TextStyle.NARROW, locale), color = Ink.secondary.now, style = MaterialTheme.typography.bodySmall)
            }
        }
        val start = month.atDay(1).minusDays((month.atDay(1).dayOfWeek.value - 1).toLong())
        // Always six weeks, so that nothing below moves from month to month.
        for (week in 0L until 6) Row(Modifier.fillMaxWidth(), Arrangement.Start) {
            for (at in 0L until 7) {
                val date = start.plusDays(week * 7 + at)
                Box(Modifier.weight(1f), Alignment.Center) {
                    if (YearMonth.from(date) == month) Day(date, first != null && date in first..last!!, date == now, spoken.format(date)) { onPick(date.toString()) }
                    else Box(Modifier.size(RowSize.height))
                }
            }
        }
    }
}

@Composable
private fun Day(date: LocalDate, isPicked: Boolean, isToday: Boolean, said: String, onPick: () -> Unit) = Box(
    Modifier.size(RowSize.height).clip(CircleShape).background(if (isPicked) Ink.text.now else Color.Transparent)
        .border(1.dp, if (isToday && !isPicked) Ink.outline.now else Color.Transparent, CircleShape)
        .testTag("day:$date").selectable(isPicked, role = Role.Button, onClick = onPick).semantics { contentDescription = said },
    Alignment.Center,
) {
    Text("${date.dayOfMonth}", Modifier.clearAndSetSemantics {}, if (isPicked) Ink.surface.now else Ink.text.now, fontWeight = if (isToday) FontWeight.Bold else FontWeight.Normal)
}
