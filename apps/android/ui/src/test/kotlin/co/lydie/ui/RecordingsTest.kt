package co.lydie.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters

// Every recording of the contracts that have a screen here, on the real screen.
@RunWith(ParameterizedRobolectricTestRunner::class)
class RecordingsTest(private val name: String) {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun `plays as recorded`() = play(name, readings.getValue(name.substringBefore("-"))(recording(name).getValue("open").jsonPrimitive.content), rule)

    companion object {
        // By the contract's name, with what the recording opens it with: a page's id.
        private val readings = listOf(TrashReading, HomeReading, SignInReading, RowActionsReading, WorkspacesReading, SearchReading, InboxReading)
            .associate { reading -> reading.contract.name to { _: String -> reading } } +
            mapOf("movePage" to ::MovePageReading, "moveCard" to ::MoveCardReading, "editProperty" to ::EditPropertyReading, "collection" to ::CollectionReading) +
            mapOf("pageHead" to ::PageHeadReading, "pageProperties" to ::PagePropertiesReading, "pageMenu" to ::PageMenuReading)

        // Their views are boards, a calendar and charts, which have no screen here yet.
        val UNBUILT = listOf("board", "board-long", "board-sorted", "calendar", "chart").map { "collection-$it" }

        @JvmStatic
        @Parameters(name = "{0}")
        fun names(): List<Array<String>> {
            for (name in UNBUILT) check(Regex(""""kind":"(board|calendar|chart)"""").containsMatchIn("${recording(name)}")) { "$name can be played" }
            return (recordingsOf(*readings.keys.toTypedArray()) - UNBUILT.toSet()).filter { it.startsWith(System.getProperty("lydie.only").orEmpty()) }.map { arrayOf(it) }
        }
    }
}
