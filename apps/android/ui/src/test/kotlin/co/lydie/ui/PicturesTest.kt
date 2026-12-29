package co.lydie.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.Gravity
import android.view.WindowManager
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performTouchInput
import androidx.core.graphics.withTranslation
import co.lydie.ui.parts.LydieTheme
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.collection.CollectionScreen
import co.lydie.ui.screens.home.HomeScreen
import co.lydie.ui.screens.inbox.InboxScreen
import co.lydie.ui.screens.page.PageBarMenu
import co.lydie.ui.screens.page.PageScreen
import co.lydie.ui.screens.search.SearchScreen
import co.lydie.ui.screens.trash.TrashScreen
import co.lydie.ui.shell.Root
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenSource
import co.lydie.ui.shell.Shell
import java.io.File
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.ParameterizedRobolectricTestRunner.Parameters
import org.robolectric.annotation.Config

// The screens as Android draws them, to look at: `-Plydie.pictures=<folder>`. Nothing is compared.
@RunWith(ParameterizedRobolectricTestRunner::class)
@Config(qualifiers = "w412dp-h915dp-420dpi")
class PicturesTest(private val look: String) {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val folder = System.getProperty("lydie.pictures")?.let(::File)

    private fun picture(name: String, script: JsonObject, screen: @Composable () -> Unit, sheet: Route? = null, steps: Int = 0, before: (Hand) -> Unit = {}) {
        assumeTrue("no folder for pictures", folder != null)
        val replay = Replay(script)
        // As in the app, where a sheet is what it is and no placeholder.
        val shell = Shell(object : ScreenSource by replay { override val isRecording = false })
        sheet?.let(shell::present)
        val hand = Hand(rule)
        rule.setContent { LydieTheme(isDark = look == "dark") { Surface { Root(shell) { screen() } } } }
        rule.waitForIdle()
        try {
            hand.await {
                replay.start()
                replay.ask(-1, null)
                script["steps"]?.jsonArray?.take(steps)?.forEach { replay.act(it.jsonObject) }
            }
            rule.mainClock.advanceTimeBy(1_000)
            before(hand)
            rule.mainClock.advanceTimeBy(1_000)
            rule.waitForIdle()
            keep("$name-$look")
        } finally {
            hand.await { replay.stop() }
        }
    }

    // Every window over the one below. The system darkens what a question stands on, which is in no window's own drawing.
    private fun keep(name: String) {
        val windows = WindowInspector.getGlobalWindowViews()
        val whole = rule.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap().copy(Bitmap.Config.ARGB_8888, true)
        val canvas = Canvas(whole)
        for (window in windows.drop(1)) {
            val at = IntArray(2).also(window::getLocationOnScreen)
            val layout = window.layoutParams as? WindowManager.LayoutParams
            if (layout != null && layout.flags and WindowManager.LayoutParams.FLAG_DIM_BEHIND != 0) canvas.drawColor(Color.argb((layout.dimAmount * 255).toInt(), 0, 0, 0))
            // Nothing here places a window that asks for the middle.
            val isCentred = layout?.gravity == Gravity.CENTER
            val (x, y) = if (isCentred) (whole.width - window.width) / 2 to (whole.height - window.height) / 2 else at[0] to at[1]
            canvas.withTranslation(x.toFloat(), y.toFloat()) { window.draw(this) }
        }
        folder!!.mkdirs()
        File(folder, "$name.png").outputStream().use { whole.compress(Bitmap.CompressFormat.PNG, 100, it) }
        if (windows.size > 1) return
        val blank = Hand(rule).tree().all.filter { it.label.isNotEmpty() && !it.frame.isEmpty && it.frame.bottom <= whole.height && isBlank(whole, it.frame) }.map { it.label }
        assertEquals("$name: in the tree and not drawn", emptyList<String>(), blank)
    }

    private fun isBlank(picture: Bitmap, frame: Rect): Boolean {
        val pixels = IntArray(frame.width.toInt() * frame.height.toInt())
        picture.getPixels(pixels, 0, frame.width.toInt(), frame.left.toInt(), frame.top.toInt(), frame.width.toInt(), frame.height.toInt())
        return pixels.distinct().size < 2
    }

    @Test fun home() = picture("home", script("home", PAGES), { HomeScreen() })
    @Test fun `a row's menu`() = picture("home-menu", script("home", PAGES), { HomeScreen() }) { hand ->
        hand.find("page:${id(1)}").performTouchInput { longClick() }
    }
    @Test fun trash() = picture("trash", script("trash", PAGES, DELETED), { TrashScreen() })
    @Test fun `emptying the trash`() = picture("trash-question", script("trash", PAGES, DELETED), { TrashScreen() }) { it.tapNamed("Empty trash") }
    @Test fun `sign-in`() = picture("sign-in", signIn, { Box(Modifier.fillMaxSize()) }, sheet = Route.SignIn)
    @Test fun workspaces() = picture("workspaces", accounts, { Box(Modifier.fillMaxSize()) }, sheet = Route.Workspaces)
    @Test fun search() = picture("search", script("search", PAGES), { SearchScreen() }) { it.type("r", "search field") }
    @Test fun `a page`() = picture("page", script("pageHead", PAGES, open = id(3)), { PageScreen(id(3), isNew = false) })
    @Test fun `a page with properties`() = picture("page-properties", page("pageHead"), { PageScreen(TASK, isNew = false) })
    @Test fun `a page's menu`() = picture("page-menu", page("pageMenu"), { Page("", bar = { Text("In Flat") }, actions = { PageBarMenu(TASK) }) {} }) { it.tap("page menu") }
    @Test fun properties() = picture("properties", page("pageProperties"), { Box(Modifier.fillMaxSize()) }, sheet = Route.PageProperties(TASK))
    @Test fun inbox() = picture("inbox", recording("inbox-news"), { InboxScreen() }, steps = 2)
    @Test fun `moving a page`() = picture("move", script("movePage", PAGES, open = id(2)), { Box(Modifier.fillMaxSize()) }, sheet = Route.MovePage(id(2)))
    @Test fun `picking an option`() = picture("edit-option", edit(-79), { Box(Modifier.fillMaxSize()) }, sheet = Route.EditProperty(TASK, id(-79)))
    @Test fun `picking a day`() = picture("edit-day", edit(-78), { Box(Modifier.fillMaxSize()) }, sheet = Route.EditProperty(TASK, id(-78)))
    @Test fun `a table`() = picture("table", tasks("table"), { Page("", bar = { Text("Flat") }) { Box(Modifier.padding(top = it.calculateTopPadding())) { CollectionScreen(id(-90)) } } })
    @Test fun `a list in groups`() = picture("list", tasks("list"), { Page("", bar = { Text("Flat") }) { Box(Modifier.padding(top = it.calculateTopPadding())) { CollectionScreen(id(-90)) } } })
    @Test @Config(fontScale = 2f) fun `the largest text`() = picture("home-large-text", script("home", PAGES), { HomeScreen() })
    @Test @Config(fontScale = 2f) fun `the largest text in the trash`() = picture("trash-large-text", script("trash", PAGES, DELETED), { TrashScreen() })

    companion object {
        @JvmStatic @Parameters(name = "{0}") fun looks() = listOf(arrayOf("light"), arrayOf("dark"))

        private class Made(val number: Int, val title: String, val icon: String?, val parent: Int? = null, val isFavorite: Boolean = false, val cover: String? = null)

        private val PAGES = listOf(
            Made(1, "Trip to Norway", "⛰️"), Made(2, "Packing list", null, 1), Made(3, "Ferries and huts", "mingcute:map:blue", 1, cover = "gradient:ocean"),
            Made(4, "Reading", "doodle:book:orange", isFavorite = true), Made(5, "Recipes", "🍋", isFavorite = true),
            Made(6, "Sourdough", null, 5), Made(7, "Garden", "doodle:leaf:green"), Made(8, "Ideas for the flat", "doodle:bulb:yellow"),
            Made(9, "Letters", "doodle:mail:pink"), Made(10, "Running", null),
            Made(11, "Old budget", "💸"), Made(12, "Draft of a talk", null), Made(13, "Birthday 2025", "🎂"),
        )
        private val DELETED = listOf(11, 12, 13)
        private const val WORKSPACE = "00000000-0000-7000-8000-000000000001"
        private fun id(number: Int) = "00000000-0000-7000-8000-" + (100 + number).toString().padStart(12, '0')

        private fun script(screen: String, pages: List<Made>, deleted: List<Int> = emptyList(), open: String = "") = buildJsonObject {
            put("screen", screen)
            put("open", open)
            putJsonObject("context") {
                put("me", JsonNull)
                put("hosted", false)
                put("webUrl", JsonNull)
                put("canSwitch", true)
                put("unread", JsonNull)
                put("sync", JsonNull)
                put("today", "2027-01-05")
                putJsonObject("names") { put("local", "Me") }
            }
            putJsonArray("seed") {
                for (page in pages) if (page.number in deleted || page.number <= 10) addJsonObject {
                    put("operation", "doc.create")
                    putJsonObject("input") {
                        put("workspaceId", WORKSPACE)
                        put("id", id(page.number))
                        put("title", page.title)
                        put("parentId", page.parent?.let(::id))
                        putJsonObject("properties") {
                            page.icon?.let { put("icon", it) }
                            page.cover?.let { put("cover", it) }
                        }
                    }
                }
                for (page in pages) if (page.isFavorite) addJsonObject {
                    put("operation", "favorite.add")
                    putJsonObject("input") { put("documentId", id(page.number)) }
                }
                for (number in deleted) addJsonObject {
                    put("operation", "doc.delete")
                    putJsonObject("input") { put("id", id(number)) }
                }
            }
        }
        private const val TASK = "00000000-0000-7000-8000-000000000040"

        // A row of a database, which has properties.
        private fun page(screen: String) = ScreenJson.parseToJsonElement(
            """
            {"screen": "$screen", "open": "$TASK",
             "context": {"me": null, "hosted": false, "webUrl": null, "today": "2027-01-05", "names": {"local": "Me"}},
             "seed": [
              {"operation": "database.create", "input": {"workspaceId": "$WORKSPACE", "id": "${id(-90)}", "title": "Flat", "titlePropertyId": "${id(-80)}"}},
              {"operation": "database.addProperty", "input": {"databaseId": "${id(-90)}", "id": "${id(-79)}", "name": "Status", "type": "status",
               "config": {"options": [{"name": "Done", "color": "green", "group": "complete"}, {"name": "This week", "color": "blue", "group": "todo"}]}}},
              {"operation": "database.addProperty", "input": {"databaseId": "${id(-90)}", "id": "${id(-78)}", "name": "Due", "type": "date", "config": {}}},
              {"operation": "database.addProperty", "input": {"databaseId": "${id(-90)}", "id": "${id(-77)}", "name": "Cost", "type": "number", "config": {}}},
              {"operation": "database.addProperty", "input": {"databaseId": "${id(-90)}", "id": "${id(-76)}", "name": "Shop", "type": "url", "config": {}}},
              {"operation": "database.addProperty", "input": {"databaseId": "${id(-90)}", "id": "${id(-75)}", "name": "Paid", "type": "checkbox", "config": {}}},
              {"operation": "database.createRow", "input": {"databaseId": "${id(-90)}", "id": "$TASK", "title": "Paint the kitchen",
               "values": {"${id(-79)}": "This week", "${id(-78)}": "2027-01-09", "${id(-77)}": 48, "${id(-76)}": "https://paint.example"}}}
             ]}
            """,
        ).jsonObject
        private fun edit(property: Int) = JsonObject(
            page("editProperty") + ("open" to JsonPrimitive("""{"page":"$TASK","property":"${id(property)}"}""")),
        )

        // The same database with a week's work in it.
        private fun tasks(view: String): JsonObject {
            val whole = page("collection")
            val rows = listOf(
                listOf("Paint the hall", "This week", "2027-01-11", "31"), listOf("Order a new sink", "This week", "2027-01-12", "240"),
                listOf("Measure the windows", "Done", "2027-01-02", "0"), listOf("Fix the door", "Done", "2027-01-03", "12"), listOf("Shelves for the study", "This week", "2027-01-14", "85"),
            ).mapIndexed { at, (title, status, due, cost) ->
                ScreenJson.parseToJsonElement(
                    """{"operation": "database.createRow", "input": {"databaseId": "${id(-90)}", "id": "${id(300 + at)}", "title": "$title",
                       "values": {"${id(-79)}": "$status", "${id(-78)}": "$due", "${id(-77)}": $cost, "${id(-75)}": ${status == "Done"}}}}""",
                )
            }
            val made = whole.getValue("seed").jsonArray.mapIndexed { at, step ->
                if (at > 0) return@mapIndexed step
                val input = step.jsonObject.getValue("input").jsonObject + mapOf("viewId" to JsonPrimitive(id(-70)), "viewType" to JsonPrimitive(view))
                JsonObject(step.jsonObject + ("input" to JsonObject(input)))
            }
            val grouped = """{"operation": "database.updateView", "input": {"id": "${id(-70)}", "config": {"groupBy": {"propertyId": "${id(-79)}"}}}}"""
            val seed = made + rows + if (view == "list") listOf(ScreenJson.parseToJsonElement(grouped)) else emptyList()
            val context = JsonObject(whole.getValue("context").jsonObject + ("canEdit" to JsonPrimitive(true)))
            return JsonObject(whole + mapOf("open" to JsonPrimitive(id(-90)), "seed" to JsonArray(seed), "context" to context))
        }
        private val accounts = ScreenJson.parseToJsonElement(
            """
            {"screen": "workspaces", "open": "", "seed": [],
             "context": {"account": {"status": "signed-in", "id": "u1", "email": "ada@example.com"}, "open": null, "sync": null, "outdated": false,
              "refused": [], "kept": [], "waiting": 0, "diagnostics": []}}
            """,
        ).jsonObject
        private val signIn = buildJsonObject {
            put("screen", "signIn")
            put("open", "")
            putJsonObject("context") {
                put("me", JsonNull)
                put("email", "")
                put("outdated", false)
            }
            put("seed", buildJsonArray {})
        }
    }
}
