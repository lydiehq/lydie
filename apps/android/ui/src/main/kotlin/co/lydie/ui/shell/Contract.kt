package co.lydie.ui.shell

import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import co.lydie.screens.CoreMessage
import co.lydie.screens.PatchDoesNotFit
import co.lydie.screens.ScreenJson
import co.lydie.screens.ShellMessage
import co.lydie.screens.apply
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

// One screen of the contracts: its name in the core, and its generated types.
class Contract<State : Any, Action : Any, Effect : Any>(
    val name: String,
    val state: KSerializer<State>,
    val action: KSerializer<Action>,
    val effect: KSerializer<Effect>,
)

// Says what a person did.
fun interface Dispatch<in Action> {
    operator fun invoke(action: Action)
}

// Where screens come from: the core of the app, or a recording.
interface ScreenSource {
    val isRecording: Boolean get() = false

    // `receive` is called on any thread with each message of the core, its State first.
    fun connect(name: String, open: JsonElement, receive: (String) -> Unit): Connection

    // For who has to know when a screen has drawn what it was told.
    fun opened(name: String, settle: suspend () -> Unit) {}

    // The page on screen, or null for a screen that is none.
    fun shown(page: String?) {}

    // Where an image of a page loads from; null: not now, or it is gone.
    // `fresh`: the last address did not load.
    suspend fun image(page: String, src: String, fresh: Boolean = false): String? = null

    // The text of a page, until it is closed. Null: a recording has only the head.
    fun openText(page: String): PageText? = null
}

class Connection(val send: (String) -> Unit, val close: () -> Unit)

// A screen that is open, until `close`.
class Opened<State : Any, Action : Any, Effect : Any>(private val contract: Contract<State, Action, Effect>, source: ScreenSource, open: JsonElement) : AutoCloseable {
    var state by mutableStateOf<State?>(null)
        private set

    // The core says something this app cannot read, also when asked again.
    var hasFailed by mutableStateOf(false)
        private set

    val dispatch = Dispatch<Action> { action -> tell(ShellMessage.Dispatch(ScreenJson.encodeToJsonElement(contract.action, action))) }

    // The last one set performs them; what came before it waits.
    var perform: ((Effect) -> Unit)? = null
        set(value) {
            field = value
            if (value != null) waiting.toList().also { waiting.clear() }.forEach(value)
        }
    private val waiting = mutableListOf<Effect>()
    private val main = Handler(Looper.getMainLooper())
    private val reader = ScreenReader(contract, resync = { tell(ShellMessage.Resync) }) { news -> main.post { take(news) } }
    private val connection: Connection = source.connect(contract.name, open, reader::receive)

    init {
        reader.start()
        source.opened(contract.name) {
            reader.settle()
            val isTaken = CompletableDeferred<Unit>()
            main.post { isTaken.complete(Unit) }
            isTaken.await()
        }
    }

    override fun close() {
        connection.close()
        reader.close()
    }

    private fun tell(message: ShellMessage): Unit = connection.send(ScreenJson.encodeToString(ShellMessage.serializer(), message))

    private fun take(news: Told<State, Effect>) = when (news) {
        is Told.Now -> state = news.state
        is Told.Do -> perform?.invoke(news.effect) ?: waiting.add(news.effect).let {}
        Told.Failed -> hasFailed = true
    }
}

private sealed interface Told<out State, out Effect> {
    class Now<State>(val state: State) : Told<State, Nothing>
    class Do<Effect>(val effect: Effect) : Told<Nothing, Effect>
    data object Failed : Told<Nothing, Nothing>
}

// Reads what the core says of one screen, in order and neither on its thread nor on the main one, which is given a State
// that is ready. A patch that does not fit asks for the whole State, once: one that cannot be read either would be asked
// for without end.
private class ScreenReader<State : Any, Effect : Any>(
    private val contract: Contract<State, *, Effect>,
    private val resync: () -> Unit,
    private val deliver: (Told<State, Effect>) -> Unit,
) {
    private val work = Channel<() -> Unit>(Channel.UNLIMITED)
    private var tree: JsonElement = JsonNull
    private var rev = 0
    private var isBehind = false
    private var hasAsked = false

    fun start() {
        CoroutineScope(Dispatchers.Default).launch { for (each in work) each() }
    }

    fun close() {
        work.close()
    }

    // Until all that was received has been given to the main thread.
    suspend fun settle() {
        val isRead = CompletableDeferred<Unit>()
        if (work.trySend { isRead.complete(Unit) }.isSuccess) isRead.await()
    }

    fun receive(text: String) {
        work.trySend {
            // Whatever it is that a newer core says, and whichever part of reading it fails.
            try {
                read(ScreenJson.decodeFromString(CoreMessage.serializer(), text))
            } catch (_: Exception) {
                isBehind = true
                if (hasAsked) deliver(Told.Failed) else resync()
                hasAsked = true
            }
        }
    }

    private fun read(message: CoreMessage) = when (message) {
        is CoreMessage.State -> {
            tree = message.state
            rev = message.rev
            isBehind = false
            now()
            hasAsked = false
        }
        is CoreMessage.Patch -> if (!isBehind) {
            if (message.rev != rev + 1) throw PatchDoesNotFit(emptyList())
            tree = tree.apply(message.patches)
            rev = message.rev
            now()
        } else Unit
        is CoreMessage.Effect -> deliver(Told.Do(ScreenJson.decodeFromJsonElement(contract.effect, message.effect)))
        is CoreMessage.Refused, CoreMessage.Unknown -> Unit
    }

    private fun now() = deliver(Told.Now(ScreenJson.decodeFromJsonElement(contract.state, tree)))
}

// A screen as its composables and a `when` over its Effects. Nothing is drawn until its first State, a few milliseconds: a
// placeholder would flicker. It stays open for as long as its place is in the shell, also while another covers it.
@Composable
fun <State : Any, Action : Any, Effect : Any> ScreenView(
    contract: Contract<State, Action, Effect>,
    open: JsonElement = JsonNull,
    perform: (Effect, Dispatch<Action>) -> Unit,
    content: @Composable (State, Dispatch<Action>) -> Unit,
) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    val opened = remember(shell, place, contract) { shell.opened(place, contract, open) }
    val performs by rememberUpdatedState(perform)
    DisposableEffect(opened) {
        opened.perform = { performs(it, opened.dispatch) }
        onDispose {}
    }
    val state = opened.state
    if (opened.hasFailed) {
        Column(Modifier.fillMaxSize().padding(32.dp), Arrangement.spacedBy(8.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
            Text("Could not show this", style = MaterialTheme.typography.titleLarge)
            Text("Go back and open it again. If that does not help, look for an update of Lydie.", textAlign = TextAlign.Center)
        }
    } else if (state != null) content(state, opened.dispatch)
}
