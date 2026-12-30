package co.lydie.plume

import java.io.File
import java.security.SecureRandom
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// The engine in Rust (packages/plume-rs), to hold beside the one that ships. No app has it.
class RustHost(definition: String) : PlumeHost {
    private val definition: String

    init {
        val answer = asked("load", "[${File(packages, "plume-lydie/definitions/$definition.json").readText()}]")
        this.definition = checkNotNull(PlumeJson.parseToJsonElement(answer).jsonObject["definition"]) { answer.take(300) }.toString()
    }

    override fun call(method: String, vararg arguments: Any?): String? {
        val input = when (method) {
            "open", "openYjs" -> JsonArray(listOf(JsonObject(PlumeJson.parseToJsonElement(arguments[0] as String).jsonObject + own())))
            else -> JsonArray(arguments.map { if (it == null) JsonNull else if (it is Number) JsonPrimitive(it) else JsonPrimitive(it as String) })
        }.toString()
        val answer = asked(method, input)
        return if (method.startsWith("state")) PlumeJson.parseToJsonElement(answer).jsonPrimitive.content else answer
    }

    // Yjs' client id is the embedder's to make here.
    private fun own() = mapOf("definition" to JsonPrimitive(definition.toInt()), "client" to JsonPrimitive(SecureRandom().nextInt(Int.MAX_VALUE)))

    private fun asked(method: String, input: String): String {
        val answer = ask(method.toByteArray(), input.toByteArray()).toString(Charsets.UTF_8)
        if (answer.startsWith("{\"error\"")) throw PlumeError(answer.take(300))
        return answer
    }

    override fun close() {}

    private external fun ask(method: ByteArray, input: ByteArray): ByteArray

    private companion object {
        init {
            System.loadLibrary("plumerust")
        }
    }
}
