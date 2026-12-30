package co.lydie.ui

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import co.lydie.core.core
import co.lydie.core.newFolder
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.share.CaptureItem
import co.lydie.ui.share.CaptureQueue
import co.lydie.ui.share.PHONE
import co.lydie.ui.share.ShareForm
import co.lydie.ui.share.SharedContent
import co.lydie.ui.share.Sharing
import co.lydie.ui.share.contentOf
import co.lydie.ui.share.read
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.Setup
import co.lydie.ui.shell.Workspace
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule as JUnitRule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

// What other apps share, from their intent to a page.
@RunWith(RobolectricTestRunner::class)
class ShareTest {
    @get:JUnitRule val rule = createAndroidComposeRule<ComponentActivity>()
    private val hand by lazy { Hand(rule) }
    private val root = newFolder()
    private val shared = File(root, "Shared").apply { mkdirs() }
    private val resolver: ContentResolver get() = rule.activity.contentResolver

    @After fun remove() {
        root.deleteRecursively()
    }

    private fun queued(): List<File> = File(shared, "capture/queue").listFiles().orEmpty().toList()
    private fun item(folder: File) = ScreenJson.decodeFromString(CaptureItem.serializer(), File(folder, "item.json").readText())
    private fun send(type: String, vararg files: String) = Intent(if (files.size > 1) Intent.ACTION_SEND_MULTIPLE else Intent.ACTION_SEND).setType(type).apply {
        if (files.size > 1) putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(files.map(Uri::parse))) else files.forEach { putExtra(Intent.EXTRA_STREAM, Uri.parse(it)) }
    }
    private fun has(address: String, bytes: ByteArray) = shadowOf(resolver).registerInputStreamSupplier(Uri.parse(address)) { ByteArrayInputStream(bytes) }

    @Test
    fun `an address is one, a text keeps the address in it, and the first line is the title`() {
        assertEquals(SharedContent("Ferries", url = "https://ferries.example/a?b=1"), contentOf(" https://ferries.example/a?b=1 ", "Ferries"))
        assertEquals(SharedContent("", url = "http://a.example"), contentOf("http://a.example", null))
        assertEquals(SharedContent("Look: https://a.example", text = "Look: https://a.example"), contentOf("Look: https://a.example", null))
        assertEquals(SharedContent("One", text = "One\nTwo"), contentOf("One\nTwo", ""))
        assertEquals(81, contentOf("x".repeat(200), null).title.length)
        assertTrue(contentOf(null, null).isEmpty)
    }

    @Test
    fun `files are copied, and what is too large or this app's own is refused`() {
        has("content://photos.example/1", byteArrayOf(1, 2, 3))
        has("content://photos.example/2", byteArrayOf(4))
        has("content://co.lydie.app.files/secrets", byteArrayOf(9))
        val queue = CaptureQueue(shared)
        val both = read(send("image/png", "content://photos.example/1", "content://photos.example/2"), resolver, queue)
        assertEquals(listOf("1.png", "2.png"), both.files.map { it.name })
        assertEquals(listOf(3L, 1L), both.files.map { queue.fileOf(it).length() })
        assertEquals("1", both.title)

        val own = File(root, "Library/account.db").apply {
            parentFile!!.mkdirs()
            writeText("private")
        }
        for (address in listOf("file://${own.path}", "content://co.lydie.app.files/secrets", "content://0@co.lydie.app.files/secrets")) {
            val refused = read(send("text/plain", address), resolver, CaptureQueue(shared))
            assertEquals(address, emptyList<Any>() to "A file could not be read.", refused.files to refused.failure)
        }

        shadowOf(resolver).registerInputStreamSupplier(Uri.parse("content://films.example/1")) {
            object : InputStream() {
                override fun read() = 0
                override fun read(buffer: ByteArray, at: Int, count: Int) = count
            }
        }
        assertEquals("“1.mp4” is over 50 MB.", read(send("video/mp4", "content://films.example/1"), resolver, CaptureQueue(shared)).failure)
        assertEquals("Lydie cannot take this.", read(Intent(Intent.ACTION_SEND), resolver, CaptureQueue(shared)).failure)
        queue.discard()
        assertTrue("nothing that was not saved is in the queue", queued().all { it.name.startsWith(".new-") && !File(it, "item.json").exists() })
    }

    @Test
    fun `the sheet offers where the core said, takes a note, and leaves the item whole`() {
        File(shared, "capture").mkdirs()
        File(shared, "capture/destinations.json").writeText(
            """{"current":{"kind":"hosted","workspaceId":"w","userId":"u","name":"Acme"},"destinations":[{"kind":"local"},{"kind":"hosted","workspaceId":"w","userId":"u","name":"Acme"}]}""",
        )
        val sharing = Sharing(shared) { contentOf("https://ferries.example", "Ferries") }
        assertEquals(listOf("Acme", "Notes on this phone"), sharing.destinations.map { it.label })
        var isSaved = false
        rule.setContent {
            LydieTheme(isDark = false) { ShareForm(sharing, {}) { isSaved = sharing.save() } }
            LaunchedEffect(Unit) { sharing.load() }
        }
        hand.waitFor("its content") { hand.tree().byId["title"]?.value == "Ferries" }
        assertEquals("ferries.example", hand.tree().byId["shared"]?.label)
        assertTrue(hand.type("For June", "note") && hand.tap("place:1") && hand.tap("save"))
        assertTrue(isSaved)
        val left = item(queued().single())
        assertEquals(listOf("Ferries", "For June", "https://ferries.example", null, PHONE), listOf(left.title, left.note, left.url, left.text, left.destination))
        assertEquals("the place is the first next time", PHONE, CaptureQueue(shared).destinations().first())
    }

    @Test
    fun `it is a page once Lydie is in front again`() {
        val app = AppModel(core("bench", root), Setup(null, null, "0.1.0", "Android", isDevelopment = true), ::readerEngine)
        try {
            rule.setContent { Lydie(app) }
            hand.waitFor("Home") { app.workspace?.kind == Workspace.Kind.Open && hand.has("trash") }
            app.enterBackground()
            val picture = ByteArrayOutputStream().also { Bitmap.createBitmap(40, 20, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
            has("content://photos.example/quay.png", picture)
            val queue = CaptureQueue(shared)
            queue.commit("The quay", "Pier 4", read(send("image/png", "content://photos.example/quay.png"), resolver, queue), PHONE)
            app.enterForeground()
            val row = SemanticsMatcher("its page") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("page:") == true && named("The quay").matches(it) }
            hand.waitFor("the page") { hand.has(row) }
            hand.waitFor("an empty queue") { queued().isEmpty() }
            assertTrue(hand.tap(row))
            hand.waitFor("its text") { hand.tree().all.any { "Pier 4" in it.label } }
            hand.waitFor("its photo") { app.shell.pictures.size((app.shell.path.last().route as Route.Page).id, "quay.png") != null || hand.tree().all.any { it.label.contains("quay") } }
            assertFalse("something went wrong", hand.wrong.isNotEmpty())
        } finally {
            hand.await { app.core.stop() }
        }
    }
}
