package co.lydie.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performTextReplacement
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.shell.Connection
import co.lydie.ui.shell.Root
import co.lydie.ui.shell.ScreenSource
import co.lydie.ui.shell.Shell
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// What is typed is written as its field goes, and the screen must still be open then.
@RunWith(RobolectricTestRunner::class)
class LeavingTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val hand by lazy { Hand(rule) }

    // A core that says one State of a page, and writes down what it is told until it is closed.
    private class OnePage : ScreenSource {
        val told = CopyOnWriteArrayList<String>()
        override fun connect(name: String, open: JsonElement, receive: (String) -> Unit): Connection {
            if (name != "pageHead") return Connection({}, {})
            receive("""{"type":"state","screen":"pageHead","version":1,"rev":0,"state":$PAGE}""")
            return Connection(send = { told += it }, close = { told += "closed" })
        }
    }

    @Test
    fun `a property that is being typed is written when its page is left`() {
        val source = OnePage()
        val shell = Shell(source)
        rule.setContent { LydieTheme(isDark = false) { Root(shell) {} } }
        rule.runOnUiThread { shell.open("p") }
        assertTrue(hand.appears("property:cost"))
        hand.find("property:cost").performTextReplacement("48")
        hand.goBack()
        hand.waitFor("the page to close") { "closed" in source.told }
        assertEquals(listOf("""{"type":"dispatch","action":{"type":"writeProperty","property":"cost","text":"48"}}""", "closed"), source.told)
    }

    private companion object {
        const val PAGE = """{"phase":"ready","content":"text","canEdit":true,"canAddInside":false,"title":"Paint","titleText":"Paint","placeholder":"Untitled",
            "properties":[{"id":"cost","name":"Cost","type":"number","values":[],"edit":"type","text":"","checked":false,"enabled":true,"busy":false,"link":false}]}"""
    }
}
