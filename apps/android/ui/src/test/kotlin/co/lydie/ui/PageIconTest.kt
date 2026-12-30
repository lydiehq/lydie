package co.lydie.ui

import co.lydie.ui.parts.PageIcon
import co.lydie.ui.parts.pageIcon
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PageIconTest {
    @Test
    fun `an icon is words, a drawing in its colour, or nothing`() {
        assertEquals(PageIcon.Written("🦓"), pageIcon(" 🦓 ", 20))
        assertEquals(PageIcon.Written("a:b"), pageIcon("a:b", 20))
        assertEquals(PageIcon.Drawing(0xE000, "gray"), pageIcon("doodle:spiral", 20))
        // The finer glyph of the same doodle, for a page's head.
        assertEquals(PageIcon.Drawing(0xE001, "blue"), pageIcon("doodle:spiral:blue", 40))
        assertEquals("red", (pageIcon("mingcute:folder:red", 20) as PageIcon.Drawing).color)
        assertEquals("gray", (pageIcon("mingcute:folder:mauve", 20) as PageIcon.Drawing).color)
        assertNull(pageIcon("doodle:unheard-of", 20))
        assertNull(pageIcon("  ", 20))
    }
}
