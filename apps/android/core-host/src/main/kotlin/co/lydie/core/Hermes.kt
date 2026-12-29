package co.lydie.core

// Hermes, by the binding in src/main/cpp. It takes source too; the app's scripts are bytecode (hermes.ts).
class Hermes : ScriptEngine {
    // The engine calls it by its number.
    private val functions = ArrayList<(Array<Any?>) -> Any?>()
    private val engine = create()

    override fun evaluate(name: String, script: ByteArray) = evaluate(engine, name, script)
    override fun has(name: String) = has(engine, name)
    override fun set(name: String, value: Any?) = set(engine, name, value)
    override fun give(target: String, name: String, body: (Array<Any?>) -> Any?) {
        functions += body
        give(engine, target, name, functions.size - 1)
    }
    override fun call(target: String, method: String, vararg arguments: Any?) = call(engine, target, method, arguments)
    override fun close() = close(engine)

    // From hermes.cpp.
    @Suppress("unused")
    private fun called(function: Int, arguments: Array<Any?>): Any? = functions[function](arguments).takeIf { it != Unit }

    private external fun create(): Long
    private external fun evaluate(engine: Long, name: String, script: ByteArray)
    private external fun has(engine: Long, name: String): Boolean
    private external fun set(engine: Long, name: String, value: Any?)
    private external fun give(engine: Long, target: String, name: String, function: Int)
    private external fun call(engine: Long, target: String, method: String, arguments: Array<out Any?>): Any?
    private external fun close(engine: Long)

    private companion object {
        init {
            System.loadLibrary("lydiehermes")
        }
    }
}
