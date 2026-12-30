package co.lydie.ui.screens.collection

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionCalendarMode
import co.lydie.screens.CollectionDay
import co.lydie.screens.CollectionPhase
import co.lydie.screens.LydieColor
import co.lydie.screens.LydieRowMenu
import co.lydie.ui.R
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.RowButton
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.parts.option
import co.lydie.ui.shell.Dispatch
import java.time.DayOfWeek
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.abs
import kotlinx.coroutines.launch

// Periods to either side of the one it opens with: fifty years of months.
private const val REACH = 600

// `goal`: the period the core asked to scroll to; it is `done` once that has begun.
@Composable
internal fun CollectionCalendar(
    calendar: CollectionBody.Calendar, canEdit: Boolean, menus: Map<String, LydieRowMenu>, list: LazyListState, goal: Int?, done: () -> Unit,
    dispatch: Dispatch<CollectionAction>, above: @Composable () -> Unit,
) {
    val pager = rememberPagerState(REACH + calendar.period) { REACH * 2 + 1 }
    val scope = rememberCoroutineScope()
    val now by rememberUpdatedState(calendar.period)
    fun go(period: Int) {
        if (abs(period) > REACH) return
        // One further slides; anything else would run past all that is between.
        scope.launch { if (abs(period + REACH - pager.settledPage) == 1) pager.animateScrollToPage(period + REACH) else pager.scrollToPage(period + REACH) }
    }
    LaunchedEffect(goal) {
        if (goal != null) go(goal)
        done()
    }
    LaunchedEffect(pager) { snapshotFlow { pager.settledPage - REACH }.collect { if (it != now) dispatch(CollectionAction.ShowPeriod(it)) } }

    LazyColumn(Modifier.fillMaxSize().testTag("list"), list, contentPadding = under) {
        item("above") { above() }
        if (calendar.days.isEmpty()) {
            calendar.message?.let { item("message") { Message(it) } }
            return@LazyColumn
        }
        item("period") {
            Column {
                Bar(calendar, ::go, dispatch)
                Periods(calendar, pager, dispatch)
                Selected(calendar, dispatch)
            }
        }
        items(calendar.rows, { it.id }, { "row" }) { row -> ListRow(remember(row) { mutableStateOf(row) }, calendar.check, calendar.hasValues, canEdit, menus, dispatch) }
        if (calendar.phase == CollectionPhase.Loading) item("loading") { Box(Modifier.fillMaxWidth().padding(24.dp), Alignment.Center) { Waiting() } }
        else if (calendar.rows.isEmpty()) calendar.message?.let { item("message") { Message(it) } }
    }
}

@Composable
private fun Bar(calendar: CollectionBody.Calendar, go: (Int) -> Unit, dispatch: Dispatch<CollectionAction>) = Row(Modifier.padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
    val unit = if (calendar.mode == CollectionCalendarMode.Week) "week" else "month"
    Text(calendar.title, Modifier.weight(1f).testTag("period").semantics { heading() }, style = MaterialTheme.typography.titleMedium)
    RowButton("Previous $unit", { go(calendar.period - 1) }) { Icon(painterResource(R.drawable.chevron_left), null) }
    TextButton({ dispatch(CollectionAction.PickDay(calendar.today)) }) { Text("Today") }
    RowButton("Next $unit", { go(calendar.period + 1) }) { Icon(painterResource(R.drawable.chevron_right), null) }
}

@Composable
private fun Periods(calendar: CollectionBody.Calendar, pager: PagerState, dispatch: Dispatch<CollectionAction>) {
    val perWeek = if (calendar.weekends) 7 else 5
    // More would leave a day no room beside the others.
    val high = 48.dp * LocalDensity.current.fontScale.coerceIn(1f, 1.4f)
    Row(Modifier.padding(horizontal = 12.dp).clearAndSetSemantics {}) {
        for (day in DayOfWeek.entries.take(perWeek)) Box(Modifier.weight(1f).padding(vertical = 4.dp), Alignment.Center) {
            Text(day.getDisplayName(TextStyle.SHORT, Locale.getDefault()), color = Ink.secondary.now, maxLines = 1, style = MaterialTheme.typography.bodySmall)
        }
    }
    // As high in each month, so that nothing below moves.
    HorizontalPager(pager, Modifier.fillMaxWidth().height(high * if (calendar.mode == CollectionCalendarMode.Week) 1 else 6).testTag("days"), verticalAlignment = Alignment.Top) { page ->
        // State has the days of the period on screen, not of the ones beside it.
        if (page - REACH == calendar.period) Column(Modifier.padding(horizontal = 12.dp)) {
            for (week in calendar.days.chunked(perWeek)) Row { for (day in week) Box(Modifier.weight(1f)) { Day(day, day.id == calendar.selected, high) { dispatch(CollectionAction.PickDay(day.id)) } } }
        } else Box(Modifier.fillMaxSize())
    }
}

@Composable
private fun Day(day: CollectionDay, isSelected: Boolean, high: Dp, onPick: () -> Unit) {
    val red = LydieColor.Red.option.mark
    val said = (listOf(day.label) + (if (day.today) listOf("today") else emptyList()) + if (day.count == 1) "1 page" else "${day.count} pages").joinToString()
    Column(
        Modifier.fillMaxWidth().height(high).testTag("day:${day.id}").selectable(isSelected, role = Role.Button, onClick = onPick).semantics { contentDescription = said },
        Arrangement.spacedBy(3.dp), Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(high - 16.dp).clip(CircleShape).background(if (!isSelected) Color.Transparent else if (day.today) red else Ink.text.now), Alignment.Center) {
            Text(
                day.id.takeLast(2).trimStart('0'), Modifier.clearAndSetSemantics {},
                if (isSelected) Ink.surface.now else if (day.today) red else if (day.outside) Ink.tertiary.now else Ink.text.now, fontWeight = if (day.today) FontWeight.Bold else null,
            )
        }
        Row(Modifier.height(6.dp).alpha(if (day.outside) 0.4f else 1f), Arrangement.spacedBy(3.dp)) { repeat(day.count.coerceAtMost(3)) { Box(Modifier.size(5.dp).background(LydieColor.Blue.option.mark, CircleShape)) } }
    }
}

@Composable
private fun Selected(calendar: CollectionBody.Calendar, dispatch: Dispatch<CollectionAction>) {
    HorizontalDivider(Modifier.padding(top = 8.dp), color = Ink.border.now)
    Row(Modifier.heightIn(min = 48.dp).padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(calendar.selectedLabel, Modifier.weight(1f).testTag("selected").semantics { heading() }, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
        if (calendar.canAdd) RowButton("New page on ${calendar.selectedLabel}", { dispatch(CollectionAction.NewPageOnDay) }) { Icon(painterResource(R.drawable.add), null, tint = Ink.secondary.now) }
    }
}
