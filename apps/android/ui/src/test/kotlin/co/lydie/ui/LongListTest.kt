@file:OptIn(InternalComposeTracingApi::class)

package co.lydie.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionState
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.collection.CollectionScreen
import co.lydie.ui.shell.Root
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// A long collection: what is composed for each thing the core says, counted by the marks the compiler leaves for
// tracing, and how long a step takes here. The counts are those of a phone; the times are not.
@RunWith(RobolectricTestRunner::class)
class LongListTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()

    private class Counts : CompositionTracer {
        val all = HashMap<String, Int>()
        override fun isTraceInProgress() = true
        override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
            if (info.startsWith("co.lydie.")) all.merge(info.substringBefore(" ").substringAfterLast("."), 1, Int::plus)
        }
        override fun traceEventEnd() = Unit
        fun take() = all.toSortedMap().toMap().also { all.clear() }
    }

    @Test fun `a list`() = measure("list")
    @Test fun `a table`() = measure("table")

    private fun measure(type: String) {
        val rows = System.getProperty("lydie.rows")?.toInt() ?: 1_000
        val replay = Replay(script(type, rows))
        val shell = Shell(replay)
        val hand = Hand(rule)
        val counts = Counts()
        rule.setContent { LydieTheme(isDark = false) { Root(shell) { Page("") { CollectionScreen(COLLECTION) } } } }
        rule.waitForIdle()
        try {
            hand.await(240_000) { replay.start() }
            fun state() = ScreenJson.decodeFromJsonElement(CollectionState.serializer(), hand.await { replay.now() })
            fun told(state: CollectionState) = when (val body = state.body) {
                is CollectionBody.List -> body.rows.size to body.total
                is CollectionBody.Table -> body.rows.size to body.total
                else -> error("not $type")
            }
            hand.waitFor("the rows") { hand.tree().all.count { it.id.startsWith("row:") } > 5 }
            val shown = hand.tree().all.count { it.id.startsWith("row:") }
            println("LONG $type: ${told(state()).second} pages, $shown on screen, ${told(state()).first} in State")
            Composer.setTracer(counts)
            fun step(what: String, does: () -> Unit): Map<String, Int> {
                rule.waitForIdle()
                counts.take()
                val from = System.nanoTime()
                does()
                hand.await { replay.now() }
                rule.waitForIdle()
                val ms = (System.nanoTime() - from) / 1e6
                return counts.take().also { println("LONG $type, $what: ${"%.0f".format(ms)} ms with the core, composed $it") }
            }
            val row = if (type == "list") "ListRow" else "TableRow"
            val first = hand.tree().all.first { it.id.startsWith("row:") }.id.removePrefix("row:")
            val change = """{"do":"change","operation":"database.setValues","input":{"databaseId":"$COLLECTION","rowIds":["$first"],"set":{"$PAID":true}}}"""
            val ticked = step("a box is ticked elsewhere") { hand.await { replay.act(ScreenJson.parseToJsonElement(change).jsonObject) } }
            step("a flick") { hand.find("list").performTouchInput { swipeUp() } }
            step("to the middle") { hand.find("list").performScrollToIndex(rows / 2) }
            step("to the end") { hand.find("list").performScrollToIndex(rows - 1) }
            assertTrue("one tick composed $ticked", (ticked[row] ?: 0) in 1..2)
        } finally {
            Composer.setTracer(None)
            hand.await { replay.stop() }
        }
    }

    private object None : CompositionTracer {
        override fun isTraceInProgress() = false
        override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) = Unit
        override fun traceEventEnd() = Unit
    }

    private companion object {
        const val COLLECTION = "00000000-0000-7000-8000-000000000010"
        const val PAID = "00000000-0000-7000-8000-000000000025"

        private fun script(type: String, rows: Int) = ScreenJson.parseToJsonElement(
            """
            {"screen": "collection", "open": "$COLLECTION", "context": {"me": "u1", "today": "2027-01-05", "names": {"u1": "Ada"}, "canEdit": true, "hosted": false},
             "seed": [
              {"operation": "database.create", "input": {"workspaceId": "00000000-0000-7000-8000-000000000001", "id": "$COLLECTION", "title": "Tasks",
               "titlePropertyId": "00000000-0000-7000-8000-000000000020", "viewId": "00000000-0000-7000-8000-000000000030", "viewType": "$type"}},
              {"operation": "database.addProperty", "input": {"databaseId": "$COLLECTION", "id": "$PAID", "name": "Paid", "type": "checkbox", "config": {}}},
              {"operation": "database.addProperty", "input": {"databaseId": "$COLLECTION", "id": "00000000-0000-7000-8000-000000000026", "name": "Points", "type": "number", "config": {}}},
              {"operation": "database.createRow", "input": {"databaseId": "$COLLECTION", "id": "00000000-0000-7000-8001-00000000{nnnn}", "title": "Row {nnnn}",
               "values": {"00000000-0000-7000-8000-000000000026": 3}}, "repeat": $rows}
             ]}
            """,
        ).jsonObject
    }
}
