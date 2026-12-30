package co.lydie.ui.parts

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.design.PageIcons
import co.lydie.design.pageIconColors
import co.lydie.ui.R

// What a page's `icon` says. The forms are the web's: any short text, usually an emoji; `doodle:star`,
// `doodle:star:blue`; `mingcute:pizza`, `mingcute:pizza:blue`.
sealed interface PageIcon {
    data class Written(val text: String) : PageIcon

    // A glyph of page_icons.otf, and its colour by name.
    data class Drawing(val glyph: Int, val color: String) : PageIcon
}

private val glyphs = buildMap {
    var code = PageIcons.FIRST_CODE
    for (name in PageIcons.DOODLES.split(" ")) {
        put("doodle:$name", code)
        code += PageIcons.DOODLE_SIZES
    }
    for (name in PageIcons.MINGCUTE.split(" ")) put("mingcute:$name", code++)
}

// Above this a doodle is drawn with its finer glyph, which is the next one: between the sizes the font has.
private const val LARGE_FROM = 30
private val named = Regex("[a-z0-9-]+")

// Null without an icon, and for a drawing this version does not have.
fun pageIcon(icon: String?, size: Int): PageIcon? {
    val text = icon.orEmpty().trim()
    if (text.isEmpty()) return null
    val parts = text.lowercase().split(":")
    val isDoodle = text.startsWith("doodle:")
    val name = parts.getOrElse(1) { "" }
    if (!isDoodle && (parts[0] != "mingcute" || !named.matches(name) || parts.size > 3)) return PageIcon.Written(text)
    val glyph = glyphs["${parts[0]}:$name"] ?: return null
    return PageIcon.Drawing(if (isDoodle && size > LARGE_FROM) glyph + 1 else glyph, parts.getOrNull(2)?.takeIf { it in pageIconColors } ?: "gray")
}

private val font = FontFamily(Font(R.font.page_icons))

// How wide a mark is, which grows with the text beside it.
@Composable
fun markWidth(size: Int = 20) = size.dp * LocalDensity.current.fontScale.coerceAtMost(2f) + 4.dp

// A page's icon, else a symbol for what the page is.
@Composable
fun PageMark(icon: String?, isCollection: Boolean, size: Int = 20) {
    val density = LocalDensity.current
    val width = markWidth(size)
    val side = width - 4.dp
    Box(Modifier.size(width).clearAndSetSemantics {}, Alignment.Center) {
        when (val drawn = pageIcon(icon, size)) {
            is PageIcon.Written -> Text(drawn.text, fontSize = with(density) { (side - 3.dp).toSp() }, maxLines = 1, softWrap = false)
            is PageIcon.Drawing -> {
                val inSp = with(density) { side.toSp() }
                Text(String(Character.toChars(drawn.glyph)), color = pageIconColors.getValue(drawn.color).now, fontSize = inSp, lineHeight = inSp, fontFamily = font)
            }
            null -> Icon(painterResource(if (isCollection) R.drawable.grid_view else R.drawable.description), null, Modifier.size(side), Ink.secondary.now)
        }
    }
}
