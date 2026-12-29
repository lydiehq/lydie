@file:OptIn(ExperimentalTestApi::class)

package co.lydie.ui

import androidx.activity.ComponentActivity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import co.lydie.core.MemorySecrets
import co.lydie.core.core
import co.lydie.core.newFolder
import co.lydie.screens.WorkspacesAction
import co.lydie.screens.WorkspacesEffect
import co.lydie.screens.WorkspacesState
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.Opened
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.Setup
import co.lydie.ui.shell.Workspace
import java.io.File
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

// The app itself: the core that ships, over a database of its own, and every screen reached as a person does.
@RunWith(RobolectricTestRunner::class)
class AppTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val hand by lazy { Hand(rule) }

    private fun withApp(apiUrl: String? = null, run: (AppModel) -> Unit) {
        val root = newFolder()
        val app = AppModel(core("core", root, MemorySecrets()), Setup(apiUrl, null, "0.1.0", "Android", isDevelopment = true))
        try {
            rule.setContent { Lydie(app) }
            hand.waitFor("Home") { app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
            run(app)
            assertEquals(emptyList<String>(), hand.wrong)
        } finally {
            hand.await { app.core.stop() }
            root.deleteRecursively()
        }
    }

    private fun row(title: String) = SemanticsMatcher("the row $title") { node ->
        hasTestTagThatStartsWith("page:").matches(node) && named(title).matches(node)
    }
    private fun hasTestTagThatStartsWith(prefix: String) =
        SemanticsMatcher("$prefix…") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true }

    private fun newPage() {
        assertTrue(hand.tapNamed("New page"))
        assertTrue("the new page opens", hand.appears("unbuilt:This page"))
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
    fun `an Undo works after its list was left`() = withApp {
        newPage()
        rename("Untitled", "Trip")
        newPage()
        choose("Move to trash", "Untitled")
        assertTrue(hand.appears(named("Undo")))
        assertTrue(hand.tap(row("Trip")))
        assertTrue(hand.appears("unbuilt:This page"))
        assertTrue("the toast is still there", hand.tapNamed("Undo"))
        hand.goBack()
        assertTrue(hand.appears(row("Untitled")))
    }

    @Test
    fun `signing in leads to Home of the account's workspace`() = withAccounts { address ->
        withApp(address) { app ->
            assertTrue("Home leads to the workspaces", hand.tapNamed("Workspaces"))
            // That screen is not built: what its button and its rows would say is said here.
            rule.runOnUiThread { app.shell.present(Route.SignIn) }
            assertTrue(hand.appears("email"))
            assertTrue(hand.type("ann@example.com", "email") && hand.type("correct horse 7391", "password"))
            val told = hand.told() + hand.tree().all.map { it.label + it.value }
            assertTrue("a service is told that it is a password", told.any { it.endsWith("(password)") })
            assertFalse("the password can be read", told.any { "horse" in it })
            assertTrue(hand.tap("signIn"))
            hand.waitFor("the sheet to close") { !hand.has("email") }

            val workspaces = rule.runOnUiThread { Opened(Workspaces, app, JsonNull) }
            hand.waitFor("the account's workspace") { workspaces.state?.workspaces.orEmpty().any { it.id != null } }
            workspaces.dispatch(WorkspacesAction.PickWorkspace(workspaces.state!!.workspaces.first { it.id != null }.id))
            hand.waitFor("Home of the account") { app.workspace?.hosted == true && app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
            assertTrue("an account has an inbox", hand.has(named("Inbox")))
        }
    }

    private companion object {
        val Workspaces = Contract("workspaces", WorkspacesState.serializer(), WorkspacesAction.serializer(), WorkspacesEffect.serializer())
    }
}

// The server of packages/host/test, on this computer, for as long as `run` takes.
private fun withAccounts(run: (String) -> Unit) {
    val file = File(System.getProperty("lydie.repository"), "packages/host/test/account-server.ts")
    val serve = "const { serveAccounts } = await import(${JsonPrimitive(file.path)}); console.log((await serveAccounts()).address)"
    val server = ProcessBuilder("bun", "-e", serve).directory(file.parentFile).redirectError(ProcessBuilder.Redirect.INHERIT).start()
    try {
        run(server.inputStream.bufferedReader().readLine() ?: error("The server did not start"))
    } finally {
        server.destroy()
        server.waitFor()
    }
}
