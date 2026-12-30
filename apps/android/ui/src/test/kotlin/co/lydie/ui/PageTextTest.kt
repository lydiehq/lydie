@file:OptIn(InternalComposeTracingApi::class)

package co.lydie.ui

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import co.lydie.core.Hermes
import co.lydie.core.core
import co.lydie.core.newFolder
import co.lydie.plume.Block
import co.lydie.plume.PlumeJson
import co.lydie.plume.ScriptHost
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.screens.page.text.Part
import co.lydie.ui.screens.page.text.PartView
import co.lydie.ui.screens.page.text.TextActions
import co.lydie.ui.screens.page.text.partsOf
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Connection
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.ScreenSource
import co.lydie.ui.shell.Setup
import co.lydie.ui.shell.Shell
import co.lydie.ui.shell.Workspace
import java.io.File
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

fun readerEngine(isHosted: Boolean) = ScriptHost(
    Hermes(), File(System.getProperty("lydie.bytecode"), if (isHosted) "editor-hosted.hbc" else "editor-local.hbc").readBytes(), if (isHosted) "PlumeHosted" else "Plume",
)

private object NoCore : ScreenSource {
    override fun connect(name: String, open: JsonElement, receive: (String) -> Unit) = Connection({}, {})
}

private object NoActions : TextActions {
    override val page = "page"
    override fun follow(type: String, attrs: JsonObject) = Unit
    override fun fold(key: String, event: String) = Unit
    override fun comment(thread: String) = Unit
}

@RunWith(RobolectricTestRunner::class)
class PageTextTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val hand by lazy { Hand(rule) }

    // Everything drawn, by the block it is of, from the tree in which nothing is merged.
    private fun drawn(): Map<String, List<SemanticsNode>> = rule.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().flatMap { root ->
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        walk(root)
    }.filter { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("block:") == true }
        .groupBy { it.config[SemanticsProperties.TestTag].removePrefix("block:").substringBefore("@") }

    private fun SemanticsNode.says() = config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString() ?: config.getOrNull(SemanticsProperties.Text)?.joinToString { it.text }.orEmpty()

    // Written without the code under test: what the block's text is with its objects as words, in pieces where an image is.
    private fun expected(block: Block): List<String> {
        val view = block.view as? JsonObject
        fun JsonObject.said(name: String) = this[name]?.jsonPrimitive?.contentOrNull
        if (block.kind == Block.Kind.Atom) return listOf(if (view?.said("kind") == "text") view.said("text")!! else view?.said("alt")?.ifEmpty { "Image" } ?: block.label!!)
        val pieces = mutableListOf(StringBuilder())
        block.text.forEachIndexed { at, letter ->
            val atom = block.atoms.firstOrNull { it.at == at }?.let { it.view.jsonObject to it.label }
            when {
                atom == null -> pieces.last().append(if (letter == '\u2028') '\n' else letter)
                atom.first.said("kind") == "image" -> {
                    pieces += StringBuilder(atom.first.said("alt") ?: atom.second)
                    pieces += StringBuilder()
                }
                else -> pieces.last().append(atom.first.said("text") ?: atom.second)
            }
        }
        val isInCell = block.containers.any { "cell" in it.style }
        return if (pieces.size == 1) pieces.map { if (it.isEmpty() && isInCell) "Empty" else "$it" } else pieces.map { "$it" }.filter { it.isNotEmpty() }
    }

    @Test
    fun `every recording's last document reads as its blocks do`() {
        var blocks by mutableStateOf(emptyList<Block>())
        var name by mutableStateOf("")
        val shell = Shell(NoCore)
        rule.setContent {
            LydieTheme(isDark = false) {
                CompositionLocalProvider(LocalShell provides shell) {
                    key(name) { Column(Modifier.verticalScroll(rememberScrollState())) { for (part in partsOf(blocks)) key(part.key) { PartView(part, 360.dp, { ScrollState(0) }, NoActions) } } }
                }
            }
        }
        val files = listOf("plume", "plume-lydie").flatMap { File(System.getProperty("lydie.repository"), "packages/$it/conformance").listFiles { file -> file.extension == "json" }!!.sorted() }
        assertTrue(files.size > 380)
        val wrong = mutableListOf<String>()
        var compared = 0
        for (file in files) {
            val last = lastOf(read(file))
            blocks = last
            name = file.name
            rule.waitForIdle()
            val seen = drawn()
            fun want(isSo: Boolean, what: () -> String) {
                compared++
                if (!isSo) wrong += "${file.name.take(70)}: ${what()}"
            }
            want(seen.keys == last.map { it.key }.toSet()) { "blocks: want ${last.map { it.key }} have ${seen.keys}" }
            for (block in last) {
                val nodes = seen[block.key].orEmpty()
                want(nodes.map { it.says() } == expected(block)) { "${block.key}: want ${expected(block)} have ${nodes.map { it.says() }}" }
                want(nodes.any { SemanticsProperties.Heading in it.config } == (block.type == "heading")) { "${block.key}: a heading" }
            }
            // What a screen reader is told together: a marker with the line it stands at.
            val merged = hand.tree()
            for (block in last) for (container in block.containers.drop(block.lead)) {
                val marker = container.style["marker"] as? JsonObject ?: continue
                val item = merged.byId["item:${container.key}"]
                when (marker.getValue("kind").jsonPrimitive.content) {
                    "number" -> want(item?.label?.startsWith("${marker["value"]}.") == true) { "the number ${marker["value"]}: ${item?.label}" }
                    "checkbox" -> want(item?.value == if (marker["checked"].toString() == "true") "checked" else "not checked") { "a box: ${item?.value}" }
                }
            }
        }
        println("READER ${files.size} recordings' last documents, $compared things compared")
        assertEquals("", wrong.take(20).joinToString("\n"))
    }

    private fun read(file: File) = ScreenJson.parseToJsonElement(file.readText()).jsonObject
    // Later steps name a block that is as it was by its key alone.
    private fun lastOf(recording: JsonObject): List<Block> {
        var known = emptyMap<String, JsonObject>()
        for (expect in listOf(recording.getValue("start")) + recording.getValue("steps").jsonArray.map { it.jsonObject.getValue("expect") }) {
            known = expect.jsonObject.getValue("blocks").jsonArray.map { it as? JsonObject ?: known.getValue(it.jsonPrimitive.content) }.associateBy { it.getValue("key").jsonPrimitive.content }
        }
        return known.values.map { PlumeJson.decodeFromJsonElement(Block.serializer(), it) }
    }

    private fun withApp(run: (AppModel, File) -> Unit) {
        val root = newFolder()
        val app = AppModel(core("bench", root), Setup(null, null, "0.1.0", "Android", isDevelopment = true), ::readerEngine)
        try {
            rule.setContent { Lydie(app) }
            hand.waitFor("Home") { app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
            run(app, root)
            assertEquals(emptyList<String>(), hand.wrong)
        } finally {
            hand.await { app.core.stop() }
            root.deleteRecursively()
        }
    }
    private fun AppModel.ask(name: String, more: Map<String, String> = emptyMap()) = hand.await(240_000) {
        core.call(name, buildJsonObject { more.forEach { (key, value) -> put(key, value) } }.toString())
    }
    private fun AppModel.newPage(markdown: String): String {
        val page = ScreenJson.parseToJsonElement(ask("pageToType")).jsonObject.getValue("page").jsonPrimitive.content
        ask("writeElsewhere", mapOf("page" to page, "markdown" to markdown))
        return page
    }
    private fun texts() = drawn().values.flatten().sortedBy { it.positionInRoot.y }.map { it.says() }

    @Test
    fun `a page on this phone is read, its links lead on, its folds open, and it stays as it is`() = withApp { app, root ->
        val photo = File(root, "tmp/photo.png").apply {
            parentFile!!.mkdirs()
            outputStream().use { Bitmap.createBitmap(300, 100, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) } }
        val photos = ScreenJson.parseToJsonElement(hand.await { app.core.call("photoPage", """{"photo":"${photo.path}","count":3}""") }).jsonPrimitive.content
        val markdown = "# Plan\n\nSee [[Photos]] **first**\n\n> [!note]- More\n> Hidden line\n\n- [x] Done\n"
        val page = app.newPage(markdown)
        rule.runOnUiThread { app.shell.open(page) }
        hand.waitFor("the text") { texts() == listOf("Plan", "See Photos first", "1 hidden block", "Done") }
        assertTrue("it says that it is only to be read", hand.has("read only"))

        val key = drawn().entries.first { (_, nodes) -> nodes.first().says() == "1 hidden block" }.key
        assertTrue(hand.tap("block:$key"))
        hand.waitFor("what was folded") { "Hidden line" in texts() }
        app.ask("writeElsewhere", mapOf("page" to page, "markdown" to markdown.replace("Done", "Done twice")))
        hand.waitFor("a change from elsewhere") { "Done twice" in texts() }

        val link = drawn().entries.first { (_, nodes) -> nodes.first().says() == "See Photos first" }.key
        rule.onNode(hasTestTag("block:$link"), useUnmergedTree = true).performFirstLinkClick()
        hand.waitFor("the page it leads to") { app.shell.path.size == 3 }
        assertTrue("the photos", hand.appears("read only"))
        hand.waitFor("their sizes") { (0..2).all { app.shell.pictures.size(photos, sources(app, photos)[it]) != null } }
        rule.runOnUiThread { app.shell.goHome() }
        rule.waitForIdle()

        val stored = ScreenJson.parseToJsonElement(app.ask("readBody", mapOf("page" to page))).jsonObject.getValue("markdown").jsonPrimitive.content
        assertEquals("nothing was written", markdown.replace("Done", "Done twice"), stored)
    }
    private fun sources(app: AppModel, page: String): List<String> {
        val markdown = ScreenJson.parseToJsonElement(app.ask("readBody", mapOf("page" to page))).jsonObject.getValue("markdown").jsonPrimitive.content
        return markdown.trim().split("\n\n").map { it.substringAfter("](").substringAfter("![[").removeSuffix(")").removeSuffix("]]").substringBefore("|") }
    }

    // Of ten blocks one is a heading and three are a list's, as in the measurements of the engine (plume/js/pages.ts).
    @Test
    fun `a page of 5,000 blocks draws what is on screen`() = withApp { app, _ ->
        val words = "The quick brown fox jumps over the lazy dog and runs into the deep forest."
        val markdown = (0 until 500).joinToString("\n\n") { ten ->
            "## Part $ten\n\n" + (0 until 6).joinToString("\n\n") { "$ten.$it $words **important** $words" } + "\n\n" + (1..3).joinToString("\n") { "- $it $words" }
        } + "\n"
        val page = app.newPage(markdown)
        val counts = Counts()
        Composer.setTracer(counts)
        try {
            fun step(what: String, does: () -> Unit) {
                rule.waitForIdle()
                counts.take()
                val from = System.nanoTime()
                does()
                rule.waitForIdle()
                val drew = counts.take()
                println("LONG text, $what: ${(System.nanoTime() - from) / 1_000_000} ms, blocks composed ${drew["PartView"] ?: 0}, on screen ${drawn().size}; ${drew.filterValues { it > 3 }}")
                assertTrue("$what composed ${drew["PartView"]} blocks", (drew["PartView"] ?: 0) <= 250)
            }
            step("it opens") {
                rule.runOnUiThread { app.shell.open(page) }
                hand.waitFor("all of it", 60_000) { app.shell.text(app.shell.path.last(), page)!!.parts.size == 5_000 }
            }
            step("a flick") { hand.find("list").performTouchInput { swipeUp() } }
            step("to the middle") { hand.find("list").performScrollToIndex(2_500) }
            val shown = texts()
            step("a block changes above") {
                app.ask("writeElsewhere", mapOf("page" to page, "markdown" to markdown.replaceFirst("quick", "slow")))
                hand.waitFor("it", 60_000) { (app.shell.text(app.shell.path.last(), page)!!.parts[1] as Part.Line).block.text.startsWith("0.0 The slow") }
            }
            assertEquals("the place in it is lost", shown, texts())
            step("to the end") { hand.find("list").performScrollToIndex(5_001) }
            assertTrue("its last line", texts().last().startsWith("3 The quick"))
        } finally {
            Composer.setTracer(NoCounts)
        }
    }
}
