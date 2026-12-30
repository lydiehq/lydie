package co.lydie.screens

import java.io.File
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.PolymorphicKind
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.elementDescriptors
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.serializer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// Reads every recording with the generated types: what is read and written again is what it was, and patches applied
// here give the States the core had. scripts/screens/swift-check asks the same of the Swift.
@OptIn(ExperimentalSerializationApi::class)
class RecordingsTest {
    private val failures = mutableListOf<String>()

    // Null and left out are one thing, and so are 3 and 3.0.
    private fun plain(value: JsonElement): JsonElement = when (value) {
        is JsonObject -> JsonObject(value.filterValues { it != JsonNull }.mapValues { plain(it.value) })
        is JsonArray -> JsonArray(value.map(::plain))
        is JsonPrimitive -> value.content.toDoubleOrNull()?.takeIf { !value.isString }?.let(::JsonPrimitive) ?: value
    }

    private fun typeOf(screen: String, part: String): KSerializer<Any> =
        ScreenJson.serializersModule.serializer(Class.forName("co.lydie.screens.${screen.replaceFirstChar(Char::uppercase)}$part"))

    private fun same(value: JsonElement, type: KSerializer<Any>, place: String) {
        val back = try {
            ScreenJson.encodeToJsonElement(type, ScreenJson.decodeFromJsonElement(type, value))
        } catch (error: Exception) {
            failures += "$place: ${error.message?.lines()?.first()?.take(300)}"
            return
        }
        if (plain(back) != plain(value)) failures += "$place: ${type.descriptor.serialName} is not the same when written again"
    }

    @Test
    fun `every recording is read and written as it was`() {
        val cases = ScreenJson.parseToJsonElement(File(System.getProperty("lydie.cases")).readText()).jsonArray
        val broken = cases.map { it.jsonObject }.filter { case ->
            val before = failures.size
            play(case)
            failures.size > before
        }
        println("${cases.size - broken.size} of ${cases.size} recordings")
        assertTrue("${failures.size} failures\n${failures.joinToString("\n")}", failures.isEmpty())
    }

    private fun play(case: JsonObject) {
        val name = case["name"]!!.jsonPrimitive.content
        val recording = case["recording"]!!.jsonObject
        val states = case["states"]!!.jsonArray
        val screen = recording["screen"]!!.jsonPrimitive.content
        val (stateType, actionType, effectType) = listOf("State", "Action", "Effect").map { typeOf(screen, it) }

        val start = recording["start"]!!.jsonObject
        var state = start["state"]!!
        same(state, stateType, "$name start")
        for (effect in start["effects"]!!.jsonArray) same(effect, effectType, "$name start")
        recording["steps"]!!.jsonArray.map { it.jsonObject }.forEachIndexed { index, step ->
            val place = "$name step $index"
            step["action"]?.let { same(it, actionType, place) }
            val expect = step["expect"]!!.jsonObject
            for (effect in expect["effects"]!!.jsonArray) same(effect, effectType, place)
            val patches = ScreenJson.decodeFromJsonElement(ListSerializer(ScreenPatch.serializer()), expect["patches"]!!)
            state = state.apply(patches)
            if (state != states[index]) failures += "$place: the patches give another State"
            same(state, stateType, place)
        }
    }

    @Test
    fun `an entry of an enum that a newer core may say is read as unknown`() {
        val toast = """{"type":"toast","style":"shout","message":"Hi","sound":"loud"}"""
        val read = ScreenJson.decodeFromString(CollectionEffect.serializer(), toast) as CollectionEffect.Toast
        assertEquals(LydieToastStyle.Unknown, read.style)
    }

    @Test
    fun `a case of a union that a newer core may say is read as unknown`() {
        val screens = File(System.getProperty("lydie.contracts")).list()!!.filter { it.endsWith("Screen.kt") }.map { it.removeSuffix("Screen.kt") }
        assertTrue(screens.isNotEmpty())
        val unions = linkedMapOf<String, SerialDescriptor>()
        for (screen in screens) for (part in listOf("State", "Action", "Effect")) unionsIn(typeOf(screen, part).descriptor, unions)
        val refused = unions.filter { (name, union) ->
            val tag = union.annotations.filterIsInstance<JsonClassDiscriminator>().single().discriminator
            val type = ScreenJson.serializersModule.serializer(Class.forName(name))
            runCatching { ScreenJson.decodeFromString(type, """{"$tag":"fromTheFuture"}""") }.getOrNull()?.javaClass?.simpleName != "Unknown"
        }
        println("${unions.size - refused.size} of ${unions.size} unions read a case they do not know")
        assertEquals(emptySet<String>(), refused.keys)
    }

    private fun unionsIn(type: SerialDescriptor, found: MutableMap<String, SerialDescriptor>) {
        val name = type.serialName.removeSuffix("?")
        if (type.kind == PolymorphicKind.SEALED && found.put(name, type) != null) return
        for (part in type.elementDescriptors) unionsIn(part, found)
    }
}
