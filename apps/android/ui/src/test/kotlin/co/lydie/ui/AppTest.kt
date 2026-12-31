@file:OptIn(ExperimentalTestApi::class, InternalComposeTracingApi::class)

package co.lydie.ui

import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performFirstLinkClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import co.lydie.core.MemorySecrets
import co.lydie.core.core
import co.lydie.core.newFolder
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.Setup
import co.lydie.ui.shell.Workspace
import co.lydie.screens.ScreenJson
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

// The app itself: the core that ships, over a database of its own, and every screen reached as a person does.
@RunWith(RobolectricTestRunner::class)
class AppTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val hand by lazy { Hand(rule) }

    private var shown by mutableStateOf<AppModel?>(null)

    private fun withApp(apiUrl: String? = null, root: File = newFolder(), secrets: MemorySecrets = MemorySecrets(), script: String = "core", run: (AppModel) -> Unit) {
        val app = AppModel(core(script, root, secrets), Setup(apiUrl, null, "0.1.0", "Android", isDevelopment = true), ::readerEngine)
        val isFirst = shown == null
        try {
            shown = app
            if (isFirst) rule.setContent { shown?.let { key(it) { Lydie(it) } } }
            hand.waitFor("Home") { app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
            run(app)
            assertEquals(emptyList<String>(), hand.wrong)
        } finally {
            hand.await { app.core.stop() }
        }
    }

    private fun row(title: String) = SemanticsMatcher("the row $title") { node ->
        hasTestTagThatStartsWith("page:").matches(node) && named(title).matches(node)
    }
    private fun hasTestTagThatStartsWith(prefix: String) =
        SemanticsMatcher("$prefix…") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true }

    private fun newPage() {
        assertTrue(hand.tapNamed("New page"))
        assertTrue("the new page opens", hand.appears("title"))
        hand.goBack()
        assertTrue(hand.appears(row("Untitled")))
    }
    private fun choose(action: String, title: String) {
        hand.find(row(title)).performTouchInput { longClick() }
        assertTrue("the menu offers $action", hand.appears("menu:$action"))
        assertTrue(hand.tap("menu:$action"))
    }
    private fun rename(title: String, to: String) {
        choose("Rename", title)
        assertTrue(hand.appears("name"))
        hand.find("name").performTextReplacement(to)
        assertTrue(hand.tap("confirm"))
        assertTrue("it is called $to", hand.appears(row(to)))
    }

    @Test
    fun `a page is made, named from its row, put in the trash, brought back, and deleted`() = withApp {
        newPage()
        rename("Untitled", "Packing")
        choose("Move to trash", "Packing")
        assertTrue("the toast has an Undo", hand.appears(named("Undo")))
        assertFalse(hand.has(row("Packing")))
        assertTrue(hand.tapNamed("Undo"))
        assertTrue("it is back", hand.appears(row("Packing")))

        choose("Move to trash", "Packing")
        assertTrue(hand.tap("trash"))
        val entry = SemanticsMatcher("its entry") { node -> hasTestTagThatStartsWith("entry:").matches(node) }
        assertTrue("the trash has it", hand.appears(entry))
        assertTrue(hand.tapNamed("Restore Packing"))
        hand.waitFor("an empty trash") { !hand.has(entry) }
        hand.goBack()
        assertTrue(hand.appears(row("Packing")))
    }

    @Test
    fun `a page put in the trash from its own menu goes back to where it was opened`() = withApp { app ->
        fun chooseHere(action: String) {
            assertTrue(hand.tap("page menu"))
            assertTrue("the page's menu offers $action", hand.appears("menu:$action"))
            assertTrue(hand.tap("menu:$action"))
        }
        newPage()
        rename("Untitled", "Trip")
        val home = app.shell.path.toList()
        assertTrue(hand.tap(row("Trip")))
        assertTrue(hand.appears("title"))
        val trip = app.shell.path.toList()

        chooseHere("New page inside")
        hand.waitFor("the page inside") { app.shell.path.size == trip.size + 1 }
        chooseHere("Move to trash")
        hand.waitFor("the page around it") { app.shell.path.toList() == trip }
        assertTrue("the toast names it", hand.appears(named("Moved “Untitled” to trash")))

        chooseHere("Move to trash")
        hand.waitFor("Home") { app.shell.path.toList() == home && hand.has("trash") }
        assertFalse(hand.has(row("Trip")))
        assertTrue("the toast names it", hand.appears(named("Moved “Trip” to trash")))
        assertTrue(hand.tapNamed("Undo"))
        assertTrue("it is back", hand.appears(row("Trip")))
    }

    @Test
    fun `an Undo works after its list was left`() = withApp {
        newPage()
        rename("Untitled", "Trip")
        newPage()
        choose("Move to trash", "Untitled")
        assertTrue(hand.appears(named("Undo")))
        assertTrue(hand.tap(row("Trip")))
        assertTrue(hand.appears("title"))
        assertTrue("the toast is still there", hand.tapNamed("Undo"))
        hand.goBack()
        assertTrue(hand.appears(row("Untitled")))
    }

    @Test
    fun `a page is named and found, a finger that goes sideways makes it a favorite and puts it in the trash`() = withApp {
        assertTrue(hand.tapNamed("New page"))
        assertTrue(hand.appears("title") && hand.type("Ferries", "title") && hand.end("title"))
        hand.goBack()
        assertTrue("Home has its name", hand.appears(row("Ferries")))
        assertTrue(hand.tapNamed("Search") && hand.appears("search field") && hand.type("ferr", "search field"))
        val hit = SemanticsMatcher("the hit") { node -> hasTestTagThatStartsWith("hit:").matches(node) }
        assertTrue("it is found", hand.appears(hit))
        assertTrue(hand.tap(hit) && hand.appears("title"))
        assertEquals("Ferries", hand.tree().byId["title"]?.value)
        hand.goBack()
        assertTrue("the search is as it was", hand.appears(hit))
        hand.goBack()

        hand.find(row("Ferries")).performTouchInput { swipeRight() }
        assertTrue("a favorite", hand.appears("section:favorites"))
        hand.find(row("Ferries")).performTouchInput { swipeLeft() }
        assertTrue("the toast has an Undo", hand.appears(named("Undo")))
        hand.waitFor("the row to go") { !hand.has(row("Ferries")) }
        assertTrue(hand.tapNamed("Undo"))
        assertTrue("it is back", hand.appears(row("Ferries")))
    }

    @Test
    fun `a person signs in with a password, picks the workspace, and finds it at the next start`() = withAccounts { address ->
        val (root, secrets) = newFolder() to MemorySecrets()
        try {
            withApp(address, root, secrets) { app ->
                openSignIn()
                assertTrue(hand.type("ann@example.com", "email") && hand.type("correct horse 7391", "password"))
                val told = hand.told() + hand.tree().all.map { it.label + it.value }
                assertTrue("a service is told that it is a password", told.any { it.endsWith("(password)") })
                assertFalse("the password can be read", told.any { "horse" in it })
                assertTrue(hand.tap("signIn"))
                enter(app, "ann@example.com")
            }
            withApp(address, root, secrets) { app ->
                hand.waitFor("the account's workspace at the start") { app.workspace?.hosted == true && hand.has(named("Inbox")) }
                assertTrue(hand.tapNamed("Workspaces") && hand.appears("signOut") && hand.tap("signOut"))
                if (hand.appears("confirm")) hand.tap("confirm")
                hand.waitFor("the notes on this phone") { app.workspace?.hosted == false && app.workspace?.kind == Workspace.Kind.Open }
            }
        } finally {
            root.deleteRecursively()
        }
    }

    @Test
    fun `Google signs in through a browser over the app, and closing it signs nobody in`() = withAccounts { address ->
        withApp(address) { app ->
            openSignIn()
            fun browser(): String {
                assertTrue(hand.tap("google"))
                var asked: Intent? = null
                hand.waitFor("the browser") { shadowOf(rule.activity).nextStartedActivity?.also { asked = it } != null }
                assertTrue("a tab over the app", asked!!.extras!!.containsKey("android.support.customtabs.extra.SESSION"))
                return asked!!.dataString!!
            }
            assertTrue(browser().startsWith("$address/v1/auth/social/google?"))
            rule.runOnUiThread { app.webSignIn.resumed() }
            hand.waitFor("the buttons again") { hand.tree().byId["google"]?.isEnabled == true }
            assertEquals("closing it is no error", null, hand.tree().byId["error"]?.label)

            val begun = browser()
            val back = hand.await {
                val connection = (URL(begun).openConnection() as HttpURLConnection).apply { instanceFollowRedirects = false }
                connection.getHeaderField("location")
            }
            rule.runOnUiThread {
                app.webSignIn.returned("lydie://somewhere/else?login=stolen")
                app.webSignIn.returned(back)
                app.webSignIn.resumed()
            }
            enter(app, "gwen@example.com")
        }
    }

    // The page is the server's, with an image and a line under it.
    private fun withSharedPage(address: String, run: (page: String) -> Unit) = withApp(address, script = "bench") { app ->
        openSignIn()
        assertTrue(hand.type("ann@example.com", "email") && hand.type("correct horse 7391", "password") && hand.tap("signIn"))
        enter(app, "ann@example.com")
        val made = hand.await { app.core.call("firstHosted", """{"title":"Shared"}""") }
        val page = ScreenJson.parseToJsonElement(made).jsonObject.getValue("page").jsonPrimitive.content
        hand.waitFor("the account's Home") { app.workspace?.hosted == true && hand.has("trash") }
        rule.runOnUiThread { app.shell.open(page) }
        run(page)
    }
    private fun asks(address: String) = hand.await { URL(address).readText() }

    @Test
    fun `a shared page is read, what someone else writes comes in, and nothing goes out`() = withAccounts { address ->
        withSharedPage(address) { page ->
            fun line() = hand.tree().all.map { it.label }.filter { "Under the image" in it }
            hand.waitFor("the text") { line() == listOf("Under the image") }
            assertTrue("it says that it is only to be read", hand.has("read only"))
            assertTrue("the image has its place", hand.tree().all.any { it.label == "Beach" })
            val counts = Counts()
            Composer.setTracer(counts)
            val before = try {
                asks("$address/test/write?page=$page&text=A").also { hand.waitFor("the letter") { line() == listOf("AUnder the image") } }
            } finally {
                Composer.setTracer(NoCounts)
            }
            assertEquals("a letter draws its block", 1, counts.take()["PartView"])
            asks("$address/test/write?page=$page&text=B")
            hand.waitFor("the next") { line() == listOf("BAUnder the image") }
            hand.goBack()
            hand.waitFor("Home") { hand.has("trash") }
            val writers = ScreenJson.parseToJsonElement(asks("$address/test/write?page=$page&text=C")).jsonArray
            val first = ScreenJson.parseToJsonElement(before).jsonArray
            assertEquals("only the other has written since", first.size + 2, writers.size)
            assertTrue("what was there is as it was", writers.containsAll(first))
        }
    }

    @Test
    fun `a page's comments are written and read, and marked where their passage is`() = withAccounts { address ->
        withSharedPage(address) { page ->
            hand.waitFor("the text") { hand.tree().all.any { it.label == "Under the image" } }
            hand.waitFor("a way to comment") { hand.has("comments") }
            assertTrue(hand.tap("comments") && hand.appears("field:new") && hand.type("Which image?", "field:new") && hand.appears("send:new") && hand.tap("send:new"))
            hand.waitFor("what was written") { hand.tree().all.any { it.id.startsWith("message:") && it.label.endsWith("Which image?") } }
            rule.runOnUiThread { shown!!.shell.closeSheets() }
            hand.waitFor("the count") { hand.tree().byId["comments"]?.label == "1 comment" }

            val made = hand.await { shown!!.core.call("commentOn", """{"page":"$page","here":"the image","gone":"a boat"}""") }
            val here = ScreenJson.parseToJsonElement(made).jsonObject.getValue("here").jsonPrimitive.content
            hand.waitFor("three") { hand.tree().byId["comments"]?.label == "3 comments" }
            val line = SemanticsMatcher("the line") { node -> node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == "Under the image" && it.hasLinkAnnotations(0, it.length) } == true }
            hand.waitFor("the passage to be marked") { rule.onAllNodes(line, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
            rule.onNode(line, useUnmergedTree = true).performFirstLinkClick()
            assertTrue("its thread opens", hand.appears("message:$here"))
            hand.waitFor("the one that is about nothing in the page") { hand.tree().all.any { "a boat, No longer in the page" in it.label } }
        }
    }

    @Test
    fun `a page whose text has not arrived shows none, and does not say that it is empty`() = withAccounts { address ->
        asks("$address/test/away")
        withSharedPage(address) {
            assertTrue(hand.appears("title"))
            hand.waitFor("why") { hand.has("text loading") || hand.has("line") }
            rule.mainClock.advanceTimeBy(5_000)
            val seen = hand.tree().all.map { it.id }
            assertFalse("a text is shown", seen.any { it.startsWith("block:") || it == "read only" })
        }
    }

    private fun openSignIn() {
        assertTrue("Home leads to the workspaces", hand.tapNamed("Workspaces"))
        assertTrue(hand.appears("signIn") && hand.tap("signIn"))
        assertTrue(hand.appears("email"))
    }
    private fun enter(app: AppModel, email: String) {
        hand.waitFor("the sheet to close") { !hand.has("email") }
        val theirs = SemanticsMatcher("the workspace of $email") { node ->
            hasTestTagThatStartsWith("workspace:").matches(node) && node.config.getOrNull(SemanticsProperties.ContentDescription)?.any { email in it } == true
        }
        hand.waitFor("the workspace of $email") { hand.has(theirs) }
        assertTrue(hand.tap(theirs))
        hand.waitFor("Home of $email") { app.workspace?.hosted == true && app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
        assertTrue("an account has an inbox", hand.has(named("Inbox")))
    }
}

// The server of packages/host/test, on this computer, for as long as `run` takes.
private fun withAccounts(run: (String) -> Unit) {
    val file = File(System.getProperty("lydie.repository"), "apps/android/ui/src/test/js/accounts.ts")
    val server = ProcessBuilder("bun", file.path).directory(file.parentFile).redirectError(ProcessBuilder.Redirect.INHERIT).start()
    try {
        run(server.inputStream.bufferedReader().readLine() ?: error("The server did not start"))
    } finally {
        server.destroy()
        server.waitFor()
    }
}
