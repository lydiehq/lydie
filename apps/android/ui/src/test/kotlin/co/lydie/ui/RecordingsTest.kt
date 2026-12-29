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
        private val readings = listOf(TrashReading, HomeReading, SignInReading, RowActionsReading, WorkspacesReading, SearchReading)
            .associate { reading -> reading.contract.name to { _: String -> reading } } +
            mapOf("pageHead" to ::PageHeadReading, "pageProperties" to ::PagePropertiesReading, "pageMenu" to ::PageMenuReading)

        @JvmStatic
        @Parameters(name = "{0}")
        fun names() = recordingsOf(*readings.keys.toTypedArray()).filter { it.startsWith(System.getProperty("lydie.only").orEmpty()) }.map { arrayOf(it) }
    }
}
