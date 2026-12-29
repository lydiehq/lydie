package co.lydie.plume

import co.lydie.core.JavaScriptError
import co.lydie.core.ScriptEngine
import java.security.SecureRandom

class PlumeError(message: String) : Exception(message)

// The engine by its methods' names (packages/plume/src/host.ts, plume-yjs/src/collab-host.ts), with JSON as text both ways.
interface PlumeHost : AutoCloseable {
    // Null where the method answers nothing. Throws `PlumeError` for what the engine throws.
    fun call(method: String, vararg arguments: Any?): String?
}

// Plume's script in a JavaScript engine of its own, used on one thread: the view's.
class ScriptHost(private val engine: ScriptEngine, script: ByteArray, private val name: String = "Plume") : PlumeHost {
    init {
        val random = SecureRandom()
        // Yjs makes its client id with it, and two clients with one id corrupt a page.
        engine.give("__random", "bytes") { (count) -> ByteArray((count as Double).toInt()).also(random::nextBytes) }
        engine.evaluate("crypto.js", CRYPTO.toByteArray())
        engine.evaluate("$name.js", script)
    }

    override fun call(method: String, vararg arguments: Any?): String? = try {
        engine.call(name, method, *arguments) as String?
    } catch (error: JavaScriptError) {
        throw PlumeError(error.message.orEmpty())
    }

    override fun close() = engine.close()

    private companion object {
        const val CRYPTO = """globalThis.crypto = { getRandomValues(array) {
            new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(new Uint8Array(__random.bytes(array.byteLength)));
            return array;
        } };"""
    }
}
