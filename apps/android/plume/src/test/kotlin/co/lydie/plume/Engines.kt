package co.lydie.plume

import co.lydie.core.Hermes
import java.io.File

private val engines = File(System.getProperty("plume.engines"))
val packages = File(System.getProperty("plume.packages"))

fun script(name: String): ByteArray = File(engines, "$name.hbc").readBytes()

// The engine with a clock of the test's own: undo groups by time.
class TimedHost private constructor(private val engine: Hermes, private val host: PlumeHost) : PlumeHost by host {
    constructor(script: String, name: String = "Plume", engine: Hermes = Hermes().apply { evaluate("clock.js", CLOCK.toByteArray()) }) :
        this(engine, ScriptHost(engine, script(script), name))

    var now = 1_000_000L
        set(value) {
            field = value
            engine.set("__now", value)
        }

    private companion object {
        const val CLOCK = "globalThis.__now = 1000000; Date.now = () => __now;"
    }
}
