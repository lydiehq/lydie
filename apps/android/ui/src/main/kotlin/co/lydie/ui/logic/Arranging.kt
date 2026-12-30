package co.lydie.ui.logic

import kotlin.math.roundToInt

// Putting rows of one height in another order with a finger. `moved`: how far the row at `from` was taken, in heights of a row.
// `least`: the first place it can have, below what stands still.
fun placeOf(from: Int, moved: Float, least: Int, count: Int): Int = (from + moved.roundToInt()).coerceIn(least, count - 1)

fun <T> List<T>.moved(from: Int, to: Int): List<T> = toMutableList().apply { add(to, removeAt(from)) }

// Before which row that is; null: it is the last.
fun <T> List<T>.beforeWhich(from: Int, to: Int): T? = moved(from, to).getOrNull(to + 1)
