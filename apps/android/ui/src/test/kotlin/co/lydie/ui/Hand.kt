package co.lydie.ui

import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeProvider
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasContentDescriptionExactly
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasTextExactly
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.core.view.children
import androidx.test.ext.junit.rules.ActivityScenarioRule
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import org.robolectric.shadows.ShadowLooper
import org.robolectric.util.ReflectionHelpers

typealias Rule = AndroidComposeTestRule<ActivityScenarioRule<ComponentActivity>, ComponentActivity>

// What the accessibility tree has: the merged one, which TalkBack is told.
class Tree(roots: List<SemanticsNode>) {
    // `frame` is what shows of it, `y` where it is, also when that is scrolled out of sight.
    class Seen(
        val id: String, val label: String, val value: String, val frame: Rect, val y: Float, val isEnabled: Boolean, val isSelected: Boolean, val actions: List<String>,
    )

    val all = buildList {
        fun walk(node: SemanticsNode) {
            val config = node.config
            if (node.size.width > 0 && node.size.height > 0) add(
                Seen(
                    config.getOrNull(SemanticsProperties.TestTag).orEmpty(),
                    (config.getOrNull(SemanticsProperties.ContentDescription) ?: config.getOrNull(SemanticsProperties.Text)?.map { it.text }).orEmpty().joinToString(),
                    config.getOrNull(SemanticsProperties.StateDescription) ?: config.getOrNull(SemanticsProperties.EditableText)?.text
                        ?: config.getOrNull(SemanticsProperties.ToggleableState)?.let { if (it == ToggleableState.On) "checked" else "not checked" }.orEmpty(),
                    node.boundsInWindow,
                    node.positionInWindow.y,
                    SemanticsProperties.Disabled !in config,
                    config.getOrNull(SemanticsProperties.Selected) == true,
                    config.getOrNull(SemanticsActions.CustomActions).orEmpty().map { it.label },
                ),
            )
            node.children.forEach(::walk)
        }
        roots.forEach(::walk)
    }
    val byId = all.filter { it.id.isNotEmpty() }.associateBy { it.id }
    val wrong = mutableListOf<String>()
    var compared = 0
        private set

    fun want(isSo: Boolean, what: () -> String) {
        compared++
        if (!isSo) wrong += what()
    }
    fun has(label: String) = all.any { it.label == label }
    fun says(id: String, text: String?) = want(byId[id]?.label == text) { "$id: want $text have ${byId[id]?.label}" }

    // What is on screen of a list is a piece of it, without a hole.
    fun piece(wanted: List<String>, vararg prefixes: String) {
        val shown = all.filter { seen -> prefixes.any { seen.id.startsWith(it) } }.distinctBy { it.id }.sortedBy { it.y }.map { it.id }
        val start = shown.firstOrNull()?.let(wanted::indexOf) ?: return want(wanted.isEmpty()) { "nothing is shown of ${wanted.size}" }
        want(start >= 0 && wanted.drop(start).take(shown.size) == shown) { "in order: want ${wanted.take(14)} have ${shown.take(14)}" }
        want(wanted.size > 8 || shown.size == wanted.size) { "only ${shown.size} of ${wanted.size} are shown" }
    }
}

// A finger on the app: touches go in where Android gives them to the window, so what lies over a control takes them.
class Hand(val rule: Rule) {
    val wrong = mutableListOf<String>()
    var compared = 0
    var at = ""

    fun note(what: String) {
        wrong += "$at: $what".take(900)
    }
    fun wants(isSo: Boolean, what: String) {
        compared++
        if (!isSo) note("$what did not show")
    }

    // What the core's threads have posted to the main one runs only when it is told to.
    private fun until(ms: Long, what: String, isSo: () -> Boolean) = rule.waitUntil(what, ms) {
        ShadowLooper.idleMainLooper()
        isSo()
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    fun <T> await(ms: Long = 30_000, work: suspend () -> T): T {
        val doing = CoroutineScope(Dispatchers.IO).async { work() }
        until(ms, "the core to answer") { doing.isCompleted }
        return doing.getCompleted()
    }
    fun waitFor(what: String, ms: Long = 20_000, isSo: () -> Boolean) = until(ms, what, isSo)

    fun tree(): Tree {
        rule.waitForIdle()
        return Tree(rule.onAllNodes(isRoot()).fetchSemanticsNodes())
    }

    // What Android tells an accessibility service of every field and text in every window.
    fun told(): List<String> = WindowInspector.getGlobalWindowViews().flatMap { window ->
        fun views(view: View): List<View> = listOf(view) + ((view as? ViewGroup)?.children?.flatMap(::views) ?: emptySequence())
        views(window).mapNotNull { it.accessibilityNodeProvider }.flatMap { provider ->
            fun nodes(id: Int): List<String> {
                val info = provider.createAccessibilityNodeInfo(id) ?: return emptyList()
                val said = listOfNotNull(info.text, info.contentDescription, info.stateDescription, info.hintText).joinToString(" | ") + if (info.isPassword) " (password)" else ""
                val children = (0 until info.childCount).map { ReflectionHelpers.callInstanceMethod<Long>(info, "getChildId", ReflectionHelpers.ClassParameter.from(Int::class.javaPrimitiveType, it)) }
                return listOf(said) + children.flatMap { nodes((it shr 32).toInt()) }
            }
            nodes(AccessibilityNodeProvider.HOST_VIEW_ID)
        }
    }

    // The first in the window on top that has it: a sheet can lie over another with the same.
    fun find(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        val all = rule.onAllNodes(matcher)
        val windows = all.fetchSemanticsNodes().map { node -> generateSequence(node) { it.parent }.last().id }
        return if (windows.isEmpty()) all.onFirst() else all[windows.indexOf(windows.last())]
    }
    fun find(id: String) = find(hasTestTag(id))
    fun has(matcher: SemanticsMatcher) = rule.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    fun has(id: String) = has(hasTestTag(id))
    fun appears(id: String) = appears(hasTestTag(id))
    fun appears(matcher: SemanticsMatcher) = runCatching { until(3_000, "it to show") { has(matcher) } }.isSuccess
    private fun isEnabled(matcher: SemanticsMatcher) = SemanticsProperties.Disabled !in find(matcher).fetchSemanticsNode().config

    // Scrolls until it is there to touch.
    fun reach(matcher: SemanticsMatcher): Boolean {
        if (!has(matcher) && has("list")) runCatching { find("list").performScrollToNode(matcher) }
        return has(matcher)
    }
    // The test's own scrolls only the nearest list, which on a board goes sideways.
    fun show(matcher: SemanticsMatcher) {
        runCatching { find(matcher).performScrollTo() }
        val node = find(matcher).fetchSemanticsNode()
        for (around in generateSequence(node.parent) { it.parent }) {
            if (SemanticsProperties.VerticalScrollAxisRange !in around.config) continue
            val (top, bottom) = around.boundsInWindow.top to around.boundsInWindow.bottom
            val (from, to) = node.positionInWindow.y to node.positionInWindow.y + node.size.height
            val by = if (to > bottom) to - bottom + 8 else if (from < top) from - top - 8 else continue
            rule.runOnUiThread { around.config.getOrNull(SemanticsActions.ScrollBy)?.action?.invoke(0f, by) }
            rule.waitForIdle()
        }
    }
    fun tap(matcher: SemanticsMatcher): Boolean {
        if (!reach(matcher) || !isEnabled(matcher)) return false
        show(matcher)
        find(matcher).performClick()
        return true
    }
    fun tap(id: String) = tap(hasTestTag(id))
    fun tapNamed(name: String) = tap(named(name))
    fun type(text: String, into: String): Boolean {
        if (!has(into)) return false
        find(into).performTextReplacement(text)
        return true
    }

    // A finger that comes down and goes off again without having pressed.
    fun press(id: String): List<String>? {
        if (!reach(hasTestTag(id))) return null
        find(id).performTouchInput {
            down(center)
            advanceEventTime(200)
            cancel()
        }
        return emptyList()
    }
    // What a screen reader offers of something besides pressing it.
    fun does(id: String, action: String): Boolean {
        if (!reach(hasTestTag(id))) return false
        val offered = find(id).fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty().firstOrNull { it.label == action } ?: return false
        return rule.runOnUiThread(offered.action)
    }
    fun isFocused(id: String) = has(id) && find(id).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Focused) == true

    // The keyboard's key that ends a field.
    fun end(id: String): Boolean {
        find(id).performImeAction()
        return true
    }

    // The system's own: a gesture or a button of the phone.
    fun goBack() {
        rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }
        rule.waitForIdle()
    }

    // A sheet or a place that is not built yet, or that is another contract's.
    fun shows(place: String, isSheet: Boolean) {
        val id = "unbuilt:$place"
        wants(appears(id), place)
        if (isSheet) find(id).performTouchInput { swipeDown(endY = bottom + 2_000f) } else goBack()
        if (!runCatching { until(3_000, "it to go") { !has(id) } }.isSuccess) note("$place did not go")
    }
    fun showsToast(message: String, detail: String?, button: String?) {
        wants(appears("toast"), "the toast $message")
        val label = tree().byId["toast"]?.label.orEmpty()
        if (message !in label || (detail != null && detail !in label)) note("the toast says $label")
        if (button != null) wants(has(named(button)), button)
    }
    fun showsQuestion(message: String, detail: String?, confirm: String) {
        wants(appears(named(message)), "the question")
        if (detail != null) wants(has(named(detail)), detail)
        wants(tree().byId["confirm"]?.label == confirm, confirm)
    }
    fun answer(yes: Boolean) = appears("confirm") && if (yes) tap("confirm") else tapNamed("Cancel")
}

fun named(name: String) = hasTextExactly(name) or hasContentDescriptionExactly(name)
