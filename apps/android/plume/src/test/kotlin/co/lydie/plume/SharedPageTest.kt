package co.lydie.plume

import co.lydie.core.Hermes
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

// What `PlumeEngine` adds to the host's answers for a shared page: who is told of what.
class SharedPageTest {
    private fun replica() = PlumeEngine(ScriptHost(Hermes(), script("shared"), "PlumeHosted"))
    private val config = JsonObject(mapOf("editable" to JsonPrimitive(true)))

    @Test
    fun `what is typed in one replica is told at once, and is in the other when the app has carried it`() {
        val (ann, ben) = replica() to replica()
        val sent = mutableListOf<String>()
        ann.onShared = { sent += it.yjs }
        val view = ViewWithoutText(ann, ann.openShared(config).first)
        val page = ViewWithoutText(ben, ben.openShared(config).first)
        for (letter in listOf("H", "i")) view.type(letter)
        assertTrue(sent.size >= 2)

        // The app asked for this: it has the answer, and nothing is told twice.
        ben.onShared = { error("told of what the app did itself") }
        val (update, output) = ben.applyUpdates(sent)
        page.apply(update)
        assertEquals("Hi", page.blocks.first().text)
        assertEquals(emptyList<String>(), output.yjs)

        ann.close()
        val before = view.blocks
        view.apply(ann.dispatch(buildJsonObject { put("type", "split") }))
        assertEquals("a page that is closed changes nothing", before, view.blocks)
        assertThrows(PlumeError::class.java) { ann.tick() }
    }

    @Test
    fun `an engine that throws ends nothing, and the page goes on`() {
        val engine = PlumeEngine(ScriptHost(Hermes(), script("standard")))
        val failures = mutableListOf<String>()
        engine.onFailure = failures::add
        val view = ViewWithoutText(engine, engine.open(null))
        view.type("a")
        val rev = engine.rev
        val answer = engine.transact("no JSON")
        assertEquals(false to rev, answer.handled to answer.rev)
        assertEquals(1, failures.size)
        view.type("b")
        assertEquals("ab", view.blocks.first().text)
        assertEquals(1, failures.size)
    }
}
