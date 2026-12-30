package co.lydie.ui.logic

import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters

// What a chart's drawing takes besides its figures, as the iPhone's ChartMarks.swift.

data class ChartMark(val label: String, val text: String, val value: Double)

// Which of a line's points to draw where there are more than can be told apart: of each stretch its lowest and highest, so a peak
// is never left out. `most` is at least 4.
fun thinned(values: List<Double>, most: Int): List<Int> {
    if (values.size <= most) return values.indices.toList()
    val stretches = ((most - 2) / 2).coerceAtLeast(1)
    val stretch = (values.size - 2 + stretches - 1) / stretches
    return buildList {
        add(0)
        for (start in 1 until values.size - 1 step stretch) {
            val places = start until (start + stretch).coerceAtMost(values.size - 1)
            val (low, high) = places.minBy { values[it] } to places.maxBy { values[it] }
            add(minOf(low, high))
            if (low != high) add(maxOf(low, high))
        }
        add(values.size - 1)
    }
}

// More than these are told as one.
const val SPOKEN = 12

// A drawing in words. A long one is told by its ends and its extremes.
fun spokenMarks(marks: List<ChartMark>): String {
    fun say(mark: ChartMark) = "${mark.label}: ${mark.text}"
    if (marks.size <= SPOKEN) return marks.joinToString(transform = ::say)
    return listOf(
        "${marks.size} points", "first ${say(marks.first())}", "lowest ${say(marks.minBy { it.value })}", "highest ${say(marks.maxBy { it.value })}", "last ${say(marks.last())}",
    ).joinToString()
}

// Between which values a drawing stands: columns from nothing, and a line too when it is asked to.
fun extent(values: List<Double>, fromZero: Boolean): ClosedFloatingPointRange<Double> {
    val (low, high) = (values.minOrNull() ?: 0.0) to (values.maxOrNull() ?: 0.0)
    val (from, to) = if (fromZero) minOf(low, 0.0) to maxOf(high, 0.0) else low to high
    if (from < to) return from..to
    // All the same: something has to be the height.
    return (if (fromZero) from else from - 1)..(to + 1)
}

// The parts of a ring: where each begins and how far it goes, in degrees from the top. Less than nothing has no part.
fun ring(values: List<Double>): List<Pair<Float, Float>> {
    val whole = values.sumOf { it.coerceAtLeast(0.0) }
    var at = 0.0
    return values.map { value ->
        val turn = if (whole > 0) value.coerceAtLeast(0.0) / whole * 360 else 0.0
        (at.toFloat() to turn.toFloat()).also { at += turn }
    }
}

// The squares of a heatmap, weeks from Monday on, the last one that of `today`. State has only the days with a value. Null: not
// yet come.
fun heatWeeks(days: Map<String, Double>, today: String, weeks: Int): List<List<Double?>> {
    val last = runCatching { LocalDate.parse(today) }.getOrNull() ?: return emptyList()
    val monday = last.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).minusWeeks(weeks - 1L)
    return List(weeks) { week ->
        List(7) { day -> monday.plusDays(week * 7L + day).let { if (it > last) null else days["$it"] ?: 0.0 } }
    }
}
