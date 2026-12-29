package co.lydie.core

class JavaScriptError(message: String) : Exception(message)

// A value that crosses into the script as this JSON means it.
class Json(val text: String)

// A JavaScript engine, as little of one as the host needs. All of it on the thread that made it; what a call sets off
// (promises) has run when the call returns.
//
// Into the script go null, Boolean, Number, String, ByteArray (as an ArrayBuffer) and `Json`. Out of it come null (also for
// undefined), Boolean, Double, String, ByteArray (of an ArrayBuffer or a view on one) and Array<Any?>.
interface ScriptEngine : AutoCloseable {
    // Source, or what the engine's own compiler made of it.
    fun evaluate(name: String, script: ByteArray)
    fun has(name: String): Boolean
    fun set(name: String, value: Any?)
    // A function on the global object of that name, which is made if there is none. It answers at once; what it throws,
    // the script can catch.
    fun give(target: String, name: String, body: (Array<Any?>) -> Any?)
    // What it answers; throws `JavaScriptError` for what the script throws.
    fun call(target: String, method: String, vararg arguments: Any?): Any?
}
