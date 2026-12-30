package co.lydie.ui.screens.collection

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import co.lydie.design.Ink
import co.lydie.design.WebTheme
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionChart
import co.lydie.screens.CollectionMark
import co.lydie.screens.LydieColor
import co.lydie.ui.logic.ChartMark
import co.lydie.ui.logic.SPOKEN
import co.lydie.ui.logic.extent
import co.lydie.ui.logic.heatWeeks
import co.lydie.ui.logic.ring
import co.lydie.ui.logic.spokenMarks
import co.lydie.ui.logic.thinned
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.parts.option

@Composable
internal fun CollectionChart(held: CollectionBody.Chart, above: @Composable () -> Unit) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 96.dp)) {
    above()
    Box(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 12.dp)) {
        val (message, chart) = held.message to held.chart
        if (message != null) Message(message) else if (chart != null) Drawing(chart)
        else Box(Modifier.fillMaxWidth().height(if (held.isNumber) 80.dp else HIGH), Alignment.Center) { Waiting() }
    }
}

private val HIGH = 240.dp

@Composable
private fun Drawing(chart: CollectionChart) = when (chart) {
    is CollectionChart.Hint -> Message(chart.text)
    is CollectionChart.Number -> Number(chart)
    is CollectionChart.Bars -> Bars(chart.marks)
    is CollectionChart.Columns -> Plot(chart.marks, fromZero = true) { range ->
        val room = size.width / chart.marks.size
        // Few marks are no wider than a column looks.
        val gap = maxOf((room * 0.2f).coerceAtMost(12.dp.toPx()), room - 72.dp.toPx())
        chart.marks.forEachIndexed { at, mark ->
            val (top, foot) = range.y(maxOf(mark.value, 0.0), size.height) to range.y(minOf(mark.value, 0.0), size.height)
            drawRoundRect(mark.color.option.mark, Offset(at * room + gap / 2, top), Size(room - gap, foot - top), CornerRadius(WebTheme.Radius.sm.toPx().coerceAtMost((room - gap) / 2)))
        }
    }
    is CollectionChart.Line -> {
        // More points than half the width cannot be told apart.
        val points = remember(chart.marks) { thinned(chart.marks.map { it.value }, 180) }
        Plot(chart.marks, chart.fromZero) { range ->
            val room = size.width / chart.marks.size
            val path = Path()
            points.forEachIndexed { at, index ->
                val (x, y) = (index + 0.5f) * room to range.y(chart.marks[index].value, size.height)
                if (at == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            val ink = chart.color.option.mark
            drawPath(path, ink, style = Stroke(2.5.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            if (points.size <= SPOKEN) for (index in points) drawCircle(ink, 4.dp.toPx(), Offset((index + 0.5f) * room, range.y(chart.marks[index].value, size.height)))
        }
    }
    is CollectionChart.Donut -> Donut(chart)
    is CollectionChart.Heatmap -> Heatmap(chart)
    CollectionChart.Unknown -> Message("This chart needs a newer version of Lydie")
}

private fun ClosedFloatingPointRange<Double>.y(value: Double, height: Float) = (height * (1 - (value - start) / (endInclusive - start))).toFloat()

private fun Modifier.said(mark: CollectionMark) = clearAndSetSemantics {
    testTag = "mark:${mark.label}"
    contentDescription = mark.label
    stateDescription = mark.text
}
private fun Modifier.said(marks: List<CollectionMark>) = clearAndSetSemantics { contentDescription = spokenMarks(marks.map { ChartMark(it.label, it.text, it.value) }) }

// Marks beside each other, on a line at nothing. A few have their names and values; of many the first and the last name.
@Composable
private fun Plot(marks: List<CollectionMark>, fromZero: Boolean, draw: DrawScope.(ClosedFloatingPointRange<Double>) -> Unit) {
    val range = remember(marks, fromZero) { extent(marks.map { it.value }, fromZero) }
    val line = Ink.outline.now
    val isFew = marks.size <= 6
    Column(Modifier.fillMaxWidth().then(if (marks.size > SPOKEN) Modifier.said(marks) else Modifier), Arrangement.spacedBy(6.dp)) {
        if (isFew) Row(Modifier.clearAndSetSemantics {}) { for (mark in marks) Label(mark.text, Modifier.weight(1f), isStrong = true) }
        else marks.maxByOrNull { it.value }?.let { Quiet("Highest ${it.text}", Modifier.clearAndSetSemantics {}) }
        Box(
            Modifier.fillMaxWidth().height(HIGH).drawBehind {
                draw(range)
                val y = range.y(0.0, size.height)
                if (y in 0f..size.height) drawLine(line, Offset(0f, y), Offset(size.width, y), 1.dp.toPx())
            },
        ) { if (marks.size <= SPOKEN) Row(Modifier.fillMaxSize()) { for (mark in marks) Box(Modifier.weight(1f).fillMaxHeight().said(mark)) } }
        Row(Modifier.fillMaxWidth().clearAndSetSemantics {}, Arrangement.SpaceBetween) {
            if (isFew) for (mark in marks) Label(mark.label, Modifier.weight(1f))
            else for (mark in listOf(marks.first(), marks.last())) Quiet(mark.label)
        }
    }
}

@Composable
private fun Label(text: String, modifier: Modifier, isStrong: Boolean = false) = Box(modifier.padding(horizontal = 2.dp), Alignment.Center) {
    Text(
        text, color = if (isStrong) Ink.text.now else Ink.secondary.now, fontWeight = if (isStrong) FontWeight.SemiBold else null, maxLines = 1, overflow = TextOverflow.Ellipsis,
        style = MaterialTheme.typography.bodySmall,
    )
}

@Composable
private fun Number(number: CollectionChart.Number) = Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, Arrangement.spacedBy(8.dp)) {
    Quiet(number.caption)
    BasicText(
        number.text, maxLines = 1, autoSize = TextAutoSize.StepBased(24.sp, 64.sp),
        style = MaterialTheme.typography.displayLarge.copy(color = Ink.text.now, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"),
    )
    number.goal?.let { goal ->
        LinearProgressIndicator({ goal.share.toFloat() }, Modifier.fillMaxWidth().height(8.dp).clip(CircleShape), LydieColor.Green.option.mark, Ink.pressed.now)
        Quiet("${Math.round(goal.share * 100)}% of ${goal.text}")
    }
}

// The name above its bar, so both have the whole width at any text size.
@Composable
private fun Bars(marks: List<CollectionMark>) {
    val most = marks.maxOfOrNull { it.value }?.takeIf { it > 0 } ?: 1.0
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp)) {
        for (mark in marks) Column(Modifier.said(mark), Arrangement.spacedBy(5.dp)) {
            Row {
                Text(mark.label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                Text(mark.text, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
            }
            Box(Modifier.fillMaxWidth().height(14.dp).background(Ink.pressed.now, CircleShape)) {
                if (mark.value > 0) Box(Modifier.fillMaxWidth((mark.value / most).toFloat().coerceIn(0.015f, 1f)).fillMaxHeight().background(mark.color.option.mark, CircleShape))
            }
        }
    }
}

@Composable
private fun Donut(donut: CollectionChart.Donut) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(16.dp), Alignment.CenterHorizontally) {
    val parts = remember(donut.marks) { ring(donut.marks.map { it.value }) }
    Box(contentAlignment = Alignment.Center) {
        Canvas(Modifier.size(HIGH)) {
            val thick = size.width * 0.19f
            for ((mark, part) in donut.marks.zip(parts)) drawArc(
                mark.color.option.mark, part.first - 90, part.second.coerceAtLeast(0f), useCenter = false,
                Offset(thick / 2, thick / 2), Size(size.width - thick, size.height - thick), style = Stroke(thick),
            )
        }
        Text(donut.total, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.headlineMedium)
    }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
        for (mark in donut.marks) Row(Modifier.said(mark), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            Box(Modifier.size(10.dp).background(mark.color.option.mark, CircleShape))
            Text(mark.label, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
            Text(mark.text, fontWeight = FontWeight.SemiBold, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun Heatmap(heat: CollectionChart.Heatmap) {
    val weeks = remember(heat) { heatWeeks(heat.days.associate { it.id to it.value }, heat.today, heat.weeks) }
    val most = heat.days.maxOfOrNull { it.value }?.coerceAtLeast(1.0) ?: 1.0
    val (none, ink) = Ink.pressed.now to heat.color.option.mark
    // From its end: today is there.
    Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState(), reverseScrolling = true).clearAndSetSemantics {
        testTag = "heatmap"
        contentDescription = "${heat.days.size} days with ${heat.unit}"
    }) {
        Canvas(Modifier.size(16.dp * weeks.size, 16.dp * 7)) {
            val (step, side) = 16.dp.toPx() to 13.dp.toPx()
            weeks.forEachIndexed { x, week ->
                week.forEachIndexed { y, value ->
                    val color: Color = if (value == null) return@forEachIndexed else if (value > 0) ink.copy(alpha = (0.3 + 0.7 * value / most).toFloat()) else none
                    drawRoundRect(color, Offset(x * step, y * step), Size(side, side), CornerRadius(WebTheme.Radius.xs.toPx()))
                }
            }
        }
    }
}
