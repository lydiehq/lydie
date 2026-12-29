package co.lydie.ui

import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.Root
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertTrue

// How a contract's screen is played: what a finger, or a screen reader, does for each Action, what each Effect opens, and
// what the accessibility tree must show.
abstract class Reading<State : Any, Action : Any, Effect : Any>(val contract: Contract<State, Action, Effect>) {
    @Composable abstract fun Screen(shell: Shell)

    // Does it, and answers the Effects of getting there besides the step's own; null when a person could not.
    abstract fun perform(action: Action, state: State, hand: Hand): List<String>?

    // That an Effect reached the platform; then whatever it opened is put away again.
    abstract fun performed(effect: Effect, state: State, hand: Hand)

    // What the tree shows otherwise than State says.
    abstract fun differences(state: State, seen: Tree)

    protected fun ifSo(isDone: Boolean): List<String>? = if (isDone) emptyList() else null
}

// A step a person can do is done on the screen, the others are asked of the core. After each the core's State is held against
// the recording's, and what the accessibility tree shows against that State. As the iPhone's UITests/Player.swift.
fun <State : Any, Action : Any, Effect : Any> play(name: String, reading: Reading<State, Action, Effect>, rule: Rule) {
    val replay = Replay(recording(name))
    val shell = Shell(replay)
    val hand = Hand(rule)
    val contract = reading.contract
    fun typed(state: JsonElement) = ScreenJson.decodeFromJsonElement(contract.state, state)
    fun ask(step: Int, did: List<String>?): State {
        val isOwn = replay.steps.getOrNull(step)?.get("action")?.type in setOf("showItems", "showColumns")
        val answer = hand.await { replay.ask(step, did, isOwn) }
        answer.wrong.forEach(hand::note)
        return typed(answer.state)
    }
    // Motion has to end first: another look when the first finds something. Answers the State it was held against.
    fun look(): State {
        var found = emptyList<String>()
        for (wait in listOf(0L, 500L, 1_500L)) {
            rule.mainClock.advanceTimeBy(wait)
            rule.waitForIdle()
            val state = typed(hand.await { replay.now() })
            val seen = hand.tree()
            reading.differences(state, seen)
            hand.compared += seen.compared
            found = seen.wrong
            if (found.isEmpty()) return state
        }
        found.take(4).forEach(hand::note)
        return typed(hand.await { replay.now() })
    }

    rule.setContent { LydieTheme(isDark = false) { Surface { Root(shell) { reading.Screen(shell) } } } }
    rule.waitForIdle()
    var byHand = 0
    try {
        hand.at = "start"
        hand.await { replay.start() }
        ask(-1, null)
        var now = look()
        replay.steps.forEachIndexed { index, step ->
            val action = step["action"]
            hand.at = "step ${index + 1} ${action?.type ?: step["do"]?.jsonPrimitive?.content}"
            val did = action?.let { reading.perform(ScreenJson.decodeFromJsonElement(contract.action, it), now, hand) }
            if (did != null) byHand++
            now = ask(index, did)
            // A toast goes by itself, so before what opens a place and has to come back.
            val effects = step.getValue("expect").jsonObject.getValue("effects").jsonArray.sortedBy { it.type != "toast" }
            for (effect in effects) reading.performed(ScreenJson.decodeFromJsonElement(contract.effect, effect), now, hand)
            now = look()
        }
    } finally {
        hand.await { replay.stop() }
    }
    println("REPLAY ${if (hand.wrong.isEmpty()) "pass" else "FAIL"} $name: ${replay.steps.size} steps, $byHand by hand, ${hand.compared} things compared")
    assertTrue(hand.wrong.joinToString("\n"), hand.wrong.isEmpty())
}
