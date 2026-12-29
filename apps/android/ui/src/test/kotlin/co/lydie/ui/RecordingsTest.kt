package co.lydie.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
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
    fun `plays as recorded`() {
        val reading = readings.getValue(name.substringBefore("-"))(recording(name).getValue("open").jsonPrimitive.content)
        if (name !in unformatted) return play(name, reading, rule)
        val wrong = assertThrows(AssertionError::class.java) { play(name, reading, rule) }.message.orEmpty()
        assertEquals("", wrong.lines().filter { ".000000" !in it }.joinToString("\n"))
    }

    companion object {
        // Hermes for Linux writes 3 as 3.000000 (HostSuiteTest).
        private val unformatted = if (System.getProperty("os.name") == "Linux") setOf("collection-chart") else emptySet()

        // By the contract's name, with what the recording opens it with: a page's id.
        private val readings = listOf(TrashReading, HomeReading, SignInReading, RowActionsReading, WorkspacesReading, SearchReading, InboxReading)
            .associate { reading -> reading.contract.name to { _: String -> reading } } +
            mapOf("movePage" to ::MovePageReading, "moveCard" to ::MoveCardReading, "editProperty" to ::EditPropertyReading, "collection" to ::CollectionReading) +
            mapOf("comments" to ::CommentsReading, "collectionViews" to ::CollectionViewsReading, "viewOptions" to ::ViewOptionsReading) +
            mapOf("captures" to ::CapturesReading, "deleteAccount" to ::DeleteAccountReading) +
            mapOf("pageHead" to ::PageHeadReading, "pageProperties" to ::PagePropertiesReading, "pageMenu" to ::PageMenuReading)

        @JvmStatic
        @Parameters(name = "{0}")
        fun names() = recordingsOf(*readings.keys.toTypedArray()).filter { it.startsWith(System.getProperty("lydie.only").orEmpty()) }.map { arrayOf(it) }
    }
}
