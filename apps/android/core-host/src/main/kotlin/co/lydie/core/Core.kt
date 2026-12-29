package co.lydie.core

import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.coroutines.Continuation
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

class CoreError(message: String) : Exception(message)

typealias Log = (level: String, message: String) -> Unit

// The shared core in a JavaScript engine on its own thread. Everything of the engine is touched there and nowhere else;
// the app has `call` and `listen`, which never block it. What each function of `__host` must do is in apps/ios/js/host.ts.
class Core(
    private val engine: () -> ScriptEngine,
    // `globals.js`, then the core's own, by name.
    private val scripts: List<Pair<String, () -> ByteArray>>,
    // PowerSync's library: its name on Android, a path elsewhere.
    private val extension: String,
    private val folders: Folders,
    private val secrets: SecretStore,
    // After what a library says of itself, so that a server's log tells this app from the others.
    agent: String,
    private val log: Log = { _, _ -> },
) {
    private val thread = CoreThread()
    private val network = Network(agent) { event -> thread.run { heard(event) } }
    private val files = CoreFiles(folders, log)
    private val secretQueue = Executors.newSingleThreadExecutor { Thread(it, "Lydie secrets").apply { isDaemon = true } }
    private val providers = ConcurrentHashMap<String, suspend (String) -> String>()
    private val providing = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val random = SecureRandom()

    // On the core's thread.
    private var script: ScriptEngine? = null
    private var isLoaded = false
    private var failure: String? = null
    private val waiting = HashMap<Int, Continuation<String>>()
    private var lastCall = 0
    private val timers = HashSet<Int>()
    private val connections = HashMap<Int, SqlConnection>()
    private var lastConnection = 0
    private val listeners = HashMap<String, (String) -> Unit>()

    init {
        thread.run(::start)
    }

    // Does something for the core when it asks by that name, with JSON both ways: the system's sheets, say.
    fun provide(name: String, provider: suspend (String) -> String) {
        providers[name] = provider
    }

    suspend fun call(name: String, json: String = ""): String = suspendCoroutine { continuation ->
        val isTaken = thread.run {
            val script = script
            when {
                script == null -> continuation.resumeWithException(CoreError("The core has stopped"))
                // A core that did not load answers nothing, and says so.
                !isLoaded -> continuation.resumeWithException(CoreError("The core did not load: ${failure.orEmpty()}"))
                else -> {
                    waiting[++lastCall] = continuation
                    into(script) { call(ENTRY, "call", lastCall, name, json) }
                }
            }
        }
        if (!isTaken) continuation.resumeWithException(CoreError("The core has stopped"))
    }

    // Without an answer, and in the order they were sent: what a person does on a screen.
    fun send(name: String, json: String) {
        thread.run { script?.takeIf { isLoaded }?.let { into(it) { call(ENTRY, "call", 0, name, json) } } }
    }

    // Called on the core's thread: decode there, and give the main thread values that are ready.
    fun listen(channel: String, listener: ((String) -> Unit)?) {
        thread.run { if (listener == null) listeners -= channel else listeners[channel] = listener }
    }

    // After the workspace is closed (`close`, which waits for what is being written). Calls that still wait are refused.
    suspend fun stop() = suspendCoroutine { done ->
        val isTaken = thread.run {
            timers.clear()
            listeners.clear()
            network.stop()
            providing.cancel()
            connections.values.forEach { it.close {} }
            connections.clear()
            waiting.values.forEach { it.resumeWithException(CoreError("The core has stopped")) }
            waiting.clear()
            isLoaded = false
            script?.close()
            script = null
            files.queue.shutdown()
            secretQueue.shutdown()
            thread.end()
            done.resume(Unit)
        }
        if (!isTaken) done.resume(Unit)
    }

    private fun start() {
        val script = engine()
        this.script = script
        install { name, body -> script.give("__host", name) { body(Arguments(it)) } }
        script.set("__folders", Json(JsonObject(folders.paths.mapValues { JsonPrimitive(it.value) }).toString()))
        for ((name, source) in scripts) into(script) { evaluate(name, source()) }
        if (!script.has(ENTRY)) return
        script.give(ENTRY, "done") {
            val (id, error, json) = it
            val continuation = waiting.remove((id as Double).toInt())
            if (error == null) continuation?.resume(json as String) else continuation?.resumeWithException(CoreError(error as String))
        }
        isLoaded = true
    }

    // An error that nobody in the script caught.
    private fun into(script: ScriptEngine, run: ScriptEngine.() -> Unit) = try {
        script.run()
    } catch (error: JavaScriptError) {
        failure = failure ?: error.message
        log("error", error.message.orEmpty())
    }

    private fun asList(value: Any?) = (value as Array<*>).asList()

    private inner class Arguments(private val values: Array<Any?>) {
        fun at(index: Int) = values.getOrNull(index)
        fun int(index: Int) = double(index).toInt()
        fun double(index: Int) = values[index] as Double
        fun boolean(index: Int) = values[index] as Boolean
        fun text(index: Int) = values[index] as String
        fun bytes(index: Int) = values[index] as ByteArray
        fun list(index: Int) = asList(values[index])
    }

    private fun install(give: (String, (Arguments) -> Any?) -> Unit) {
        give("log") { log(it.text(0), it.text(1)) }
        give("setTimer") { setTimer(it.int(0), it.double(1), it.boolean(2)) }
        give("clearTimer") {
            timers -= it.int(0)
            Unit
        }

        give("sqlOpen") {
            val call = it.int(0)
            val id = ++lastConnection
            val connection = SqlConnection("$id", extension)
            connections[id] = connection
            connection.open(it.text(1), it.boolean(2)) { error ->
                // Nobody closes what did not open, and it has a thread.
                if (error != null) thread.run { connections.remove(id)?.close {} }
                later(call) { if (error != null) throw error else id }
            }
        }
        give("sqlRun") { runSql(it.int(0), it.int(1), it.text(2), listOf(it.list(3))) }
        give("sqlBatch") { runSql(it.int(0), it.int(1), it.text(2), it.list(3).map (::asList)) }
        give("sqlClose") {
            val call = it.int(0)
            val connection = connections.remove(it.int(1))
            if (connection == null) later(call) { null } else connection.close { later(call) { null } }
        }

        give("fetch") {
            val body = it.at(4)
            network.fetch(
                it.int(0), it.text(1), it.text(2), it.list(3).map { each -> each as String },
                if (body is String) encodeUtf8(body) else body as ByteArray?, it.boolean(5),
            )
        }
        give("cancelFetch") { network.cancelFetch(it.int(0)) }
        give("socketOpen") { network.openSocket(it.int(0), it.text(1)) }
        give("socketSend") { network.send(it.int(0), it.at(1)) }
        give("socketClose") { network.closeSocket(it.int(0), it.int(1), it.text(2)) }

        give("native") { native(it.int(0), it.text(1), it.text(2)) }
        give("fileRead") {
            val (call, path) = it.int(0) to it.text(1)
            files.queue.execute { later(call) { files.read(path) } }
        }
        give("fileWrite") {
            val (call, path) = it.int(0) to it.text(1)
            val data = it.bytes(2)
            files.queue.execute {
                later(call) {
                    files.write(path, data)
                    null
                }
            }
        }
        give("secret") {
            val (call, action, key) = Triple(it.int(0), it.text(1), it.text(2))
            val value = it.at(3) as? String ?: ""
            secretQueue.execute {
                later(call) {
                    when (action) {
                        "get" -> return@later secrets.get(key)
                        "set" -> secrets.set(key, value)
                        else -> secrets.delete(key)
                    }
                    null
                }
            }
        }

        give("randomBytes") { ByteArray(it.int(0)).also(random::nextBytes) }
        give("sha256") { MessageDigest.getInstance("SHA-256").digest(it.bytes(0)) }
        give("encodeUtf8") { encodeUtf8(it.text(0)) }
        give("decodeUtf8") { it.bytes(0).toString(Charsets.UTF_8) }
        give("decodeUtf8Strictly") { decodeUtf8Strictly(it.bytes(0)) }
        give("base64Encode") { base64Encode(it.text(0)) }
        give("base64Decode") { base64Decode(it.text(0)) }
        give("now") { System.nanoTime() / 1_000_000.0 }
        give("emit") { listeners[it.text(0)]?.invoke(it.text(1)) ?: Unit }
    }

    private fun setTimer(id: Int, ms: Double, repeats: Boolean) {
        timers += id
        val wait = if (repeats) maxOf(ms, 1.0) else ms
        fun arm() {
            thread.after(wait) {
                if (id !in timers) return@after
                if (!repeats) timers -= id
                tell("timer", id)
                if (repeats && id in timers) arm()
            }
        }
        arm()
    }

    private fun runSql(call: Int, id: Int, sql: String, sets: List<List<Any?>>) {
        val connection = connections[id] ?: return later(call) { throw CoreError("The connection is closed") }
        connection.run(sql, sets) { result -> later(call) { result.getOrThrow() } }
    }

    private fun native(call: Int, name: String, json: String) {
        val provider = providers[name]
        if (provider != null) {
            providing.launch {
                val result = runCatching { provider(json) }
                later(call) { result.getOrThrow() }
            }
            return
        }
        files.queue.execute { later(call) { files.answer(name, json) ?: throw CoreError("The app does not provide $name") } }
    }

    // Works where it is called, and settles on the core's thread.
    private fun later(call: Int, work: () -> Any?) {
        val result = runCatching(work)
        thread.run {
            result.fold(
                { tell("settle", call, null, it) },
                { error -> tell("settle", call, error.message ?: error.toString(), null) },
            )
        }
    }

    private fun tell(name: String, vararg arguments: Any?) {
        val script = script ?: return
        if (isLoaded) into(script) { call("__answers", name, *arguments) }
    }

    private fun heard(event: NetworkEvent) = when (event) {
        is NetworkEvent.Answered -> tell("response", event.id, event.status, event.message, Json(JsonArray(event.headers.map(::JsonPrimitive)).toString()))
        is NetworkEvent.Chunk -> tell("chunk", event.id, event.data)
        is NetworkEvent.End -> tell("end", event.id)
        is NetworkEvent.Failed -> tell("fail", event.id, event.message)
        is NetworkEvent.Opened -> tell("socketEvent", event.id, "open", null, 0)
        is NetworkEvent.Text -> tell("socketEvent", event.id, "message", event.text, 0)
        is NetworkEvent.Bytes -> tell("socketEvent", event.id, "message", event.data, 0)
        is NetworkEvent.Closed -> tell("socketEvent", event.id, "close", event.reason, event.code)
    }

    private companion object {
        const val ENTRY = "__core"
    }
}
