package co.lydie.ui.shell

import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import co.lydie.core.Core
import co.lydie.plume.PlumeHost
import co.lydie.screens.LydieToastStyle
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.parts.asJpeg
import java.io.File
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

// As `Setup` in apps/ios/js/phone/app.ts. Without an address nothing leaves the phone.
@Serializable
data class Setup(val apiUrl: String?, val webUrl: String?, val version: String, val system: String, val isDevelopment: Boolean)

@Serializable
data class Workspace(
    val kind: Kind,
    // Goes up with each workspace that opens: the screens of the one before are over.
    val opened: Int,
    val hosted: Boolean,
    val message: String? = null,
) {
    @Serializable
    enum class Kind {
        @SerialName("opening") Opening,
        @SerialName("open") Open,
        @SerialName("failed") Failed,
    }
}

// What happened without a press (`News` in apps/ios/js/phone/app.ts).
@Serializable
private data class News(
    val type: String,
    val style: LydieToastStyle = LydieToastStyle.Unknown,
    val message: String = "",
    val detail: String? = null,
    val show: String? = null,
    val page: String? = null,
)

// The core of the app: which workspace is open, and its screens. It lives as long as the process.
class AppModel(val core: Core, setup: Setup, engine: (isHosted: Boolean) -> PlumeHost) : ScreenSource {
    var workspace by mutableStateOf<Workspace?>(null)
        private set
    val shell = Shell(this)
    val webSignIn = WebSignIn()
    private val texts = PageTexts(core, engine)
    private val main = Handler(Looper.getMainLooper())
    private var screens = 0
    private var isAway = false

    init {
        // OkHttp keeps nothing here: Network has no cache.
        core.provide("network.forget") {
            shell.pictures.clear()
            "null"
        }
        // There are none here yet.
        core.provide("widgets.reload") { "null" }
        core.provide("image.jpeg") { json ->
            val asked = ScreenJson.parseToJsonElement(json).jsonObject
            asJpeg(File(asked.getValue("path").jsonPrimitive.content), File(asked.getValue("to").jsonPrimitive.content))
            "null"
        }
        core.provide("auth.web") { json ->
            val address = ScreenJson.parseToJsonElement(json).jsonObject.getValue("url").jsonPrimitive.content
            val back = webSignIn.run(address) { shell.device?.openTab(it) == true }
            buildJsonObject {
                put("type", if (back == null) "cancel" else "success")
                put("url", back)
            }.toString()
        }
        core.listen("workspace") { json ->
            val next = ScreenJson.decodeFromString(Workspace.serializer(), json)
            main.post { take(next) }
        }
        core.listen("news") { json ->
            val news = ScreenJson.decodeFromString(News.serializer(), json)
            main.post { hear(news) }
        }
        core.listen("kept") {
            main.post { shell.say(Shell.Said(LydieToastStyle.Error, "A page is gone", "What you wrote on it was not sent. It is kept on this phone, under Workspaces.")) }
        }
        core.send("start", ScreenJson.encodeToString(Setup.serializer(), setup))
    }

    private fun take(next: Workspace) {
        if (next.opened != workspace?.opened) shell.startOver()
        workspace = next
    }

    private fun hear(news: News) = when (news.type) {
        "toast" -> {
            val sheet = when (news.show) {
                "workspaces" -> Route.Workspaces
                "captures" -> Route.Captures
                else -> null
            }
            shell.say(Shell.Said(news.style, news.message, news.detail, button = sheet?.let { "Show" }) { sheet?.let(shell::present) })
        }
        "open" -> news.page?.let { shell.open(it) } ?: Unit
        else -> Unit
    }

    fun tryAgain() = core.send("tryAgain", "null")
    fun openLocalWorkspace() = core.send("openLocalWorkspace", "null")

    // Everything typed is stored before the system may end the app.
    fun enterBackground() {
        isAway = true
        core.send("background", "null")
    }
    fun enterForeground() {
        if (isAway) core.send("foreground", "null")
        isAway = false
    }

    // The core counts a visit, and fetches ahead what is inside.
    override fun shown(page: String?) = core.send("shown", buildJsonObject { put("page", page) }.toString())

    override fun openText(page: String) = texts.open(page, isHosted = workspace?.hosted == true)

    override suspend fun image(page: String, src: String, fresh: Boolean): String? {
        val asked = buildJsonObject {
            put("documentId", page)
            put("src", src)
            put("fresh", fresh)
        }
        val answer = runCatching { core.call("resolveImage", asked.toString()) }.getOrNull() ?: return null
        return ScreenJson.parseToJsonElement(answer).jsonObject["url"]?.jsonPrimitive?.contentOrNull
    }

    override fun connect(name: String, open: JsonElement, receive: (String) -> Unit): Connection {
        val number = ++screens
        core.listen("screen $number", receive)
        core.send(
            "openScreen",
            buildJsonObject {
                put("screen", number)
                put("name", name)
                put("open", open)
            }.toString(),
        )
        return Connection(
            send = { core.send("tell", """{"screen":$number,"message":${JsonPrimitive(it)}}""") },
            close = {
                core.send("closeScreen", """{"screen":$number}""")
                core.listen("screen $number", null)
            },
        )
    }
}

@Composable
fun Lydie(app: AppModel) = LydieTheme {
    Surface(Modifier.fillMaxSize()) {
        val workspace = app.workspace
        when (workspace?.kind) {
            Workspace.Kind.Open -> key(workspace.opened) { Root(app.shell) }
            Workspace.Kind.Failed -> Column(
                Modifier.fillMaxSize().padding(32.dp), Arrangement.spacedBy(12.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
            ) {
                Text("Could not open your notes", style = MaterialTheme.typography.titleLarge)
                workspace.message?.let { Text(it, textAlign = TextAlign.Center) }
                Button(onClick = app::tryAgain) { Text("Try again") }
                if (workspace.hosted) TextButton(onClick = app::openLocalWorkspace) { Text("Open the notes on this phone") }
            }
            Workspace.Kind.Opening, null -> Unit
        }
    }
}

// Where this app is updated.
internal fun Shell.openStore() = open("market://details?id=co.lydie.app", failed = "Could not open the store")
