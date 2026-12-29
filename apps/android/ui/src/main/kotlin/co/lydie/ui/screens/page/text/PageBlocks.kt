package co.lydie.ui.screens.page.text

import androidx.compose.foundation.Image
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import co.lydie.design.Ink
import co.lydie.design.WebTheme
import co.lydie.design.optionColors
import co.lydie.plume.Block
import co.lydie.ui.R
import co.lydie.ui.parts.Chevron
import co.lydie.ui.parts.now
import co.lydie.ui.shell.LocalShell
import kotlinx.serialization.json.JsonObject

// What a tap in the text can ask for.
interface TextActions {
    val page: String
    fun follow(type: String, attrs: JsonObject)
    fun fold(key: String, event: String)
    fun comment(thread: String)
}

private val STEP = 24.dp
private val FILL = 12.dp
private val ROOM = 10.dp
val PAGE_SIDE = 20.dp

// `wide`: what the page has for its text. A table scrolls sideways by its own state, the same for each of its rows.
@Composable
fun PartView(part: Part, wide: Dp, scroll: (table: String) -> ScrollState, actions: TextActions) = Box(Modifier.fillMaxWidth().padding(horizontal = PAGE_SIDE)) {
    when (part) {
        is Part.Line -> LineView(part, inCell = false, actions)
        is Part.Rows -> Framed(part.frame, 0, actions) { RowsView(part, wide - part.frame.wraps.map { it.room }.fold(0.dp, Dp::plus), scroll(part.table), actions) }
    }
}

private val Wrap.room get() = (if (fill != null) FILL * 2 else 0.dp) + (if (hasBar) STEP else 0.dp) + STEP * indent

@Composable
private fun LineView(line: Part.Line, inCell: Boolean, actions: TextActions, align: String? = null) = Framed(line.frame, 0, actions) {
    val block = line.block
    val above = if (block.type == "heading" && !inCell) 10.dp else 0.dp
    val below = if (inCell) 0.dp else if (line.frame.wraps.isEmpty()) 8.dp else 3.dp
    Column(Modifier.fillMaxWidth().padding(top = above, bottom = below)) { BlockView(block, inCell, align, actions) }
}

// What a block stands in, one inside the other.
@Composable
private fun Framed(frame: Frame, at: Int, actions: TextActions, content: @Composable () -> Unit) {
    val wrap = frame.wraps.getOrNull(at) ?: return content()
    val (begins, ends) = (at >= frame.lead) to (at >= frame.ends)
    val inner = @Composable { Framed(frame, at + 1, actions, content) }
    when {
        wrap.fill != null -> Filled(wrap, begins, ends, actions, inner)
        // In the room that its list keeps on the left.
        wrap.marker != null && begins -> Box(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.testTag("item:${wrap.key}")) {
            MarkerView(wrap.marker, Modifier.offset(x = -STEP).width(STEP - 5.dp))
            inner()
        }
        else -> {
            val bar = Ink.outline.now
            val rule = if (!wrap.hasBar) Modifier else Modifier.drawBehind { drawRect(bar, Offset(4.dp.toPx(), 0f), Size(3.dp.toPx(), size.height)) }
            Box(rule.fillMaxWidth().padding(start = (if (wrap.hasBar) STEP else 0.dp) + STEP * wrap.indent)) { inner() }
        }
    }
}

@Composable
private fun MarkerView(marker: Marker, modifier: Modifier) = when (marker) {
    Marker.Bullet -> Text("•", modifier.clearAndSetSemantics {}, Ink.secondary.now, fontSize = 16.sp, lineHeight = 24.sp, textAlign = TextAlign.End)
    is Marker.Number -> Text("${marker.value}.", modifier, Ink.secondary.now, fontSize = 16.sp, lineHeight = 24.sp, textAlign = TextAlign.End, maxLines = 1, softWrap = false, overflow = TextOverflow.Visible)
    // Shown and not to be ticked here.
    is Marker.Box -> Box(
        modifier.heightIn(min = 24.dp).clearAndSetSemantics {
            role = Role.Checkbox
            stateDescription = if (marker.isChecked) "checked" else "not checked"
        },
        Alignment.CenterEnd,
    ) {
        val shape = RoundedCornerShape(WebTheme.Radius.sm)
        val ground = if (marker.isChecked) Modifier.background(Ink.text.now, shape) else Modifier.border(1.5.dp, Ink.secondary.now, shape)
        Box(Modifier.size(17.dp).then(ground), Alignment.Center) { if (marker.isChecked) Icon(painterResource(R.drawable.check), null, Modifier.size(14.dp), Ink.surface.now) }
    }
}

private val tones = mapOf("info" to "blue", "success" to "green", "warning" to "orange", "danger" to "red")

// A callout, or a toggle, which is one without a title.
@Composable
private fun Filled(wrap: Wrap, begins: Boolean, ends: Boolean, actions: TextActions, content: @Composable () -> Unit) {
    val tone = tones[wrap.fill]?.let(optionColors::getValue)
    val (top, bottom) = (if (begins) 10.dp else 0.dp) to (if (ends) 10.dp else 0.dp)
    Column(
        Modifier.padding(top = if (begins) 4.dp else 0.dp, bottom = if (ends) 6.dp else 0.dp).fillMaxWidth()
            .background(tone?.fill?.now ?: Ink.pressed.now, RoundedCornerShape(top, top, bottom, bottom)).padding(horizontal = FILL).padding(top = if (begins) ROOM else 0.dp, bottom = if (ends) ROOM else 0.dp),
    ) {
        val fold = if (wrap.isOpen == null) Modifier else Modifier.clickable(role = Role.Button) { actions.fold(wrap.key, "toggle") }.semantics {
            stateDescription = if (wrap.isOpen) "expanded" else "collapsed"
        }
        if (begins && wrap.title != null) Row(fold.fillMaxWidth().padding(bottom = 4.dp).testTag("title:${wrap.key}"), verticalAlignment = Alignment.CenterVertically) {
            Text(wrap.title, Modifier.weight(1f), tone?.letters?.now ?: Ink.secondary.now, fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold)
            if (wrap.isOpen != null) Chevron(wrap.isOpen, 20.dp)
        }
        if (wrap.isOpen == null || wrap.title != null) return@Column content()
        Box {
            Box(Modifier.padding(end = STEP)) { content() }
            if (begins) Box(Modifier.matchParentSize().wrapContentSize(Alignment.TopEnd, unbounded = true)) {
                Box(Modifier.offset(x = FILL, y = -ROOM).size(44.dp).then(fold).semantics { contentDescription = "Toggle" }.testTag("fold:${wrap.key}"), Alignment.Center) { Chevron(wrap.isOpen, 20.dp) }
            }
        }
    }
}

@Composable
private fun BlockView(block: Block, inCell: Boolean, align: String?, actions: TextActions) {
    if (block.kind == Block.Kind.Atom) return ObjectView(block, actions)
    // An image in a line of text stands between what is before and after it.
    val cuts = remember(block) { block.atoms.filter { it.isImage() } }
    var from = 0
    for (image in cuts) {
        if (image.at > from) Letters(block, from, image.at, inCell, align, actions)
        val view = image.view as JsonObject
        PictureView("${block.key}@${image.at}", view["src"].text.orEmpty(), view["alt"].text ?: image.label, actions)
        from = image.at + 1
    }
    if (from < block.text.length || cuts.isEmpty()) Letters(block, from, block.text.length, inCell, align, actions)
}

@Composable
private fun Letters(block: Block, from: Int, to: Int, inCell: Boolean, align: String?, actions: TextActions) {
    val (style, colors) = block.letters(inCell) to colors
    val asked by rememberUpdatedState(actions)
    val text = remember(block, from, to, colors) { block.written(from, to, colors, { asked.comment(it) }) { type, attrs -> asked.follow(type, attrs) } }
    val ground = if (!block.code) Modifier else Modifier.padding(vertical = 4.dp).clip(RoundedCornerShape(WebTheme.Radius.lg)).background(Ink.pressed.now).padding(12.dp)
    // Each block by itself: what a lazy list has let go of would be missing from a copy that ran over it.
    SelectionContainer(Modifier.fillMaxWidth().then(ground)) {
        Text(
            text,
            Modifier.fillMaxWidth().testTag(if (from == 0) "block:${block.key}" else "block:${block.key}@$from").semantics {
                if (block.type == "heading") heading()
                if (inCell && text.isEmpty()) contentDescription = "Empty"
            },
            Ink.text.now, style = style,
            textAlign = when (align) {
                "center" -> TextAlign.Center
                "right" -> TextAlign.End
                else -> null
            },
        )
    }
}

// A block that is no text. One that this version cannot draw says what it is.
@Composable
private fun ObjectView(block: Block, actions: TextActions) {
    val view = block.view as? JsonObject
    val (kind, label) = view?.get("kind").text to (block.label ?: view?.get("text").text ?: block.type)
    val tag = Modifier.testTag("block:${block.key}")
    when {
        kind == "rule" -> HorizontalDivider(tag.padding(vertical = 10.dp).semantics { contentDescription = label })
        kind == "image" -> PictureView(block.key, view!!["src"].text.orEmpty(), view["alt"].text ?: label, actions)
        kind == "button" -> Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button) { actions.fold(block.key, view!!["event"].text.orEmpty()) }.heightIn(min = 32.dp).then(tag).semantics { contentDescription = label },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Chevron(false, 18.dp)
            Text(view!!["label"].text ?: label, Modifier.padding(start = 6.dp).clearAndSetSemantics {}, Ink.secondary.now, fontSize = 15.sp)
        }
        kind == "text" -> SelectionContainer {
            Text(view!!["text"].text.orEmpty(), tag, Ink.secondary.now, fontSize = 14.sp, lineHeight = 20.sp, fontFamily = if (view["style"].text == "mono") FontFamily.Monospace else null)
        }
        else -> {
            val isPage = block.type == "embed"
            val shape = RoundedCornerShape(WebTheme.Radius.xl)
            Row(
                Modifier.fillMaxWidth().clip(shape).border(1.dp, Ink.border.now, shape).then(if (isPage) Modifier.clickable(role = Role.Button) { actions.follow(block.type, block.attrs) } else Modifier)
                    .then(tag).semantics { contentDescription = label }.heightIn(min = 44.dp).padding(horizontal = 12.dp),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                Icon(painterResource(if (isPage) R.drawable.description else R.drawable.construction), null, Modifier.size(18.dp), Ink.secondary.now)
                Text((view?.get("fallback") as? JsonObject)?.get("text").text ?: label, Modifier.clearAndSetSemantics {}, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 15.sp)
            }
        }
    }
}

// Its place is as large as the image when that is known by now, and stays as it is while it is on screen: nothing below it moves
// as it comes.
@Composable
private fun PictureView(key: String, src: String, alt: String, actions: TextActions) {
    val pictures = LocalShell.current.pictures
    val size = remember(src) { pictures.size(actions.page, src)?.takeIf { it.width > 0 && it.height > 0 } }
    val wide = with(LocalDensity.current) { 480.dp.roundToPx() }
    val picture by produceState(pictures.kept(actions.page, src), actions.page, src) { value = value ?: pictures.load(actions.page, src, wide) }
    val room = Modifier.fillMaxWidth().padding(vertical = 4.dp)
    Box(
        (if (size == null) room.aspectRatio(3 / 2f) else room.wrapContentSize(Alignment.CenterStart).widthIn(max = size.width.dp).aspectRatio(size.width / size.height.toFloat()))
            .clip(RoundedCornerShape(WebTheme.Radius.lg)).background(if (picture == null) Ink.pressed.now else Color.Transparent).testTag("block:$key").semantics {
                role = Role.Image
                contentDescription = alt.ifEmpty { "Image" }
            },
        Alignment.Center,
    ) {
        val shown = picture
        if (shown != null) Image(
            shown.asImageBitmap(), null,
            Modifier.align(Alignment.TopStart).aspectRatio(shown.width / shown.height.toFloat(), matchHeightConstraintsFirst = shown.width < shown.height * 3 / 2).clip(RoundedCornerShape(WebTheme.Radius.lg)),
        )
        else Text(alt.ifEmpty { "Image" }, Modifier.padding(12.dp).clearAndSetSemantics {}, Ink.secondary.now, fontSize = 13.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

private val NARROWEST = 96.dp

@Composable
private fun RowsView(rows: Part.Rows, wide: Dp, scroll: ScrollState, actions: TextActions) {
    val line = Ink.border.now
    // Columns with a width keep it; the rest share what is left, never narrower than a word.
    val free = rows.widths.count { it == null }
    val share = if (free == 0) 0.dp else ((wide - rows.widths.fold(0f) { sum, each -> sum + (each ?: 0f) }.dp) / free).coerceAtLeast(NARROWEST)
    val header = Ink.sunken.now
    Layout(
        {
            for (cell in rows.cells) Column(
                Modifier.background(if (cell.isHeader) header else Color.Transparent).drawBehind {
                    val thin = 1.dp.toPx()
                    drawRect(line, Offset(size.width - thin, 0f), Size(thin, size.height))
                    drawRect(line, Offset(0f, size.height - thin), Size(size.width, thin))
                    if (cell.column == 0) drawRect(line, size = Size(thin, size.height))
                    if (rows.isFirst && cell.row == 0) drawRect(line, size = Size(size.width, thin))
                }.padding(8.dp, 6.dp),
                Arrangement.spacedBy(4.dp),
            ) { for (each in cell.lines) LineView(each, inCell = true, actions, cell.align) }
        },
        Modifier.horizontalScroll(scroll).testTag("table:${rows.table}"),
    ) { measurables, _ ->
        val lefts = rows.widths.runningFold(0) { at, width -> at + (width?.dp ?: share).roundToPx() }
        fun width(cell: Cell) = lefts[(cell.column + cell.columns).coerceAtMost(lefts.lastIndex)] - lefts[cell.column]
        // As high as the highest that ends in its row.
        val heights = IntArray(rows.cells.maxOf { it.row + it.rows })
        for ((cell, measurable) in rows.cells.zip(measurables).sortedBy { it.first.row + it.first.rows }) {
            val last = cell.row + cell.rows - 1
            val above = (cell.row until last).sumOf { heights[it] }
            heights[last] = maxOf(heights[last], measurable.minIntrinsicHeight(width(cell)) - above)
        }
        val tops = heights.runningFold(0, Int::plus)
        val placed = rows.cells.zip(measurables).map { (cell, measurable) ->
            cell to measurable.measure(Constraints.fixed(width(cell), tops[cell.row + cell.rows] - tops[cell.row]))
        }
        layout(lefts.last(), tops.last()) { for ((cell, each) in placed) each.place(lefts[cell.column], tops[cell.row]) }
    }
}
