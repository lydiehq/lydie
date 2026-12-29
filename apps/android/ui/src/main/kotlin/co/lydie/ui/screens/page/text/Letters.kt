package co.lydie.ui.screens.page.text

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import co.lydie.design.Ink
import co.lydie.design.optionColors
import co.lydie.plume.Block
import co.lydie.plume.InlineAtom
import co.lydie.ui.parts.now
import kotlinx.serialization.json.JsonObject

const val LINE_BREAK = '\u2028'

// The iPhone's steps between sizes (PlumeKit's Style.swift), from Android's 16 for text.
private val headings = listOf(26, 22, 19, 17, 16, 16)
private const val TEXT = 16
private const val SMALL = 15

fun Block.letters(inCell: Boolean): TextStyle {
    // Its first line as high as the others, so that a marker beside it stands level.
    fun of(size: Int, high: Double) = TextStyle(
        fontSize = size.sp, lineHeight = (size * high).sp, lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
    )
    return when {
        code -> of(14, 1.45).copy(fontFamily = FontFamily.Monospace)
        type == "heading" -> of(headings[level - 1], 1.25).copy(fontWeight = FontWeight.Bold)
        inCell -> of(SMALL, 1.35)
        else -> of(TEXT, 1.5)
    }
}
val Block.level get() = (attrs["level"].number?.toInt() ?: 1).coerceIn(1, headings.size)

data class Colors(val quiet: Color, val behind: Color, val link: Color, val highlight: Color, val comment: Color)

val colors: Colors
    @Composable @ReadOnlyComposable
    get() = Colors(Ink.secondary.now, Ink.pressed.now, optionColors.getValue("blue").letters.now, optionColors.getValue("yellow").fill.now, optionColors.getValue("orange").fill.now)

fun InlineAtom.isImage() = (view as? JsonObject)?.get("kind").text == "image"

// What an object in a line of text is read as: the words it is drawn with.
fun InlineAtom.words() = (view as? JsonObject)?.get("text").text ?: label

// The text between two places of a block, with its marks. A link is one, whatever marks are inside it.
fun Block.written(from: Int, to: Int, colors: Colors, comment: (thread: String) -> Unit = {}, follow: (type: String, attrs: JsonObject) -> Unit): AnnotatedString = buildAnnotatedString {
    val cuts = sortedSetOf(from, to)
    for (run in runs) cuts += listOf(run.from, run.to)
    for (atom in atoms) cuts += listOf(atom.at, atom.at + 1)
    val commented = decorations.filter { it.group == "comments" && it.to > it.from }
    for (each in commented) cuts += listOf(each.from, each.to)
    val links = mutableListOf<Link>()
    val passages = mutableListOf<Triple<Int, Int, String>>()
    for ((start, end) in cuts.filter { it in from..to }.zipWithNext()) {
        val marks = runs.firstOrNull { start >= it.from && start < it.to }?.marks.orEmpty()
        val atom = atoms.firstOrNull { it.at == start }
        val begins = length
        withStyle(styleOf(marks.map { it.type }, atom, colors)) { append(atom?.words() ?: text.substring(start, end).replace(LINE_BREAK, '\n')) }
        val target = if (atom?.type == "wikiLink") atom.type to atom.attrs else marks.firstOrNull { it.type == "link" }?.let { it.type to (it.attrs ?: JsonObject(emptyMap())) }
        // A tap on a link follows it, also where it was commented on.
        if (target == null) commented.firstOrNull { start >= it.from && start < it.to }?.let { passages += Triple(begins, length, it.id) }
        if (commented.any { start >= it.from && start < it.to }) addStyle(SpanStyle(background = colors.comment), begins, length)
        if (target == null) continue
        val last = links.lastOrNull()
        if (atom == null && last?.end == begins && last.target == target) links[links.lastIndex] = last.copy(end = length) else links += Link(begins, length, target)
    }
    val styles = TextLinkStyles(SpanStyle(colors.link, textDecoration = TextDecoration.Underline))
    for ((start, end, thread) in passages) addLink(LinkAnnotation.Clickable("comment", TextLinkStyles(SpanStyle())) { comment(thread) }, start, end)
    for ((start, end, target) in links) addLink(LinkAnnotation.Clickable(target.first, styles) { follow(target.first, target.second) }, start, end)
}

private data class Link(val start: Int, val end: Int, val target: Pair<String, JsonObject>)

private fun styleOf(marks: List<String>, atom: InlineAtom?, colors: Colors): SpanStyle {
    val isMono = "code" in marks || (atom?.view as? JsonObject)?.get("style").text == "mono"
    return SpanStyle(
        color = if (atom?.type == "footnoteReference") colors.quiet else Color.Unspecified,
        fontSize = if (atom?.type == "footnoteReference") 0.75.em else if (isMono) 0.9.em else TextUnit.Unspecified,
        fontWeight = if ("bold" in marks) FontWeight.Bold else null,
        fontStyle = if ("italic" in marks) FontStyle.Italic else null,
        fontFamily = if (isMono) FontFamily.Monospace else null,
        baselineShift = if (atom?.type == "footnoteReference") BaselineShift.Superscript else null,
        background = if ("highlight" in marks) colors.highlight else if (isMono) colors.behind else Color.Unspecified,
        textDecoration = if ("strike" in marks) TextDecoration.LineThrough else null,
    )
}
