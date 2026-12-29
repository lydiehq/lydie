@file:OptIn(ExperimentalTestApi::class)

package co.lydie.ui

import android.content.ClipboardManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import co.lydie.screens.HomeAction
import co.lydie.screens.HomeEffect
import co.lydie.screens.HomeEntry
import co.lydie.screens.HomeSectionKind
import co.lydie.screens.HomeState
import co.lydie.screens.LydieAccountProvider
import co.lydie.screens.LydieStep
import co.lydie.screens.RowActionsAction
import co.lydie.screens.RowActionsEffect
import co.lydie.screens.RowActionsState
import co.lydie.screens.SignInAction
import co.lydie.screens.SignInEffect
import co.lydie.screens.SignInState
import co.lydie.screens.SignInStep
import co.lydie.screens.TrashAction
import co.lydie.screens.TrashEffect
import co.lydie.screens.TrashState
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.home.Home
import co.lydie.ui.screens.home.HomeScreen
import co.lydie.ui.screens.signin.SignIn
import co.lydie.ui.screens.signin.SignInScreen
import co.lydie.ui.screens.trash.Trash
import co.lydie.ui.screens.trash.TrashScreen
import co.lydie.ui.shell.RowActions
import co.lydie.ui.shell.Shell

object TrashReading : Reading<TrashState, TrashAction, TrashEffect>(Trash) {
    @Composable override fun Screen(shell: Shell) = TrashScreen()

    override fun perform(action: TrashAction, state: TrashState, hand: Hand) = when (action) {
        TrashAction.Refresh -> {
            val retry = state.retry
            if (retry != null) ifSo(hand.tapNamed(retry)) else {
                hand.find("list").performTouchInput { swipeDown() }
                emptyList()
            }
        }
        is TrashAction.Restore -> ifSo(hand.tap("restore:${action.entry}"))
        is TrashAction.Delete -> ifSo(hand.tap("delete:${action.entry}"))
        TrashAction.Empty -> ifSo(hand.tapNamed("Empty trash"))
        is TrashAction.Answer -> ifSo(hand.answer(action.yes))
        TrashAction.Unknown -> null
    }

    override fun performed(effect: TrashEffect, state: TrashState, hand: Hand) = when (effect) {
        is TrashEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is TrashEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        is TrashEffect.OpenPage, TrashEffect.Unknown -> Unit
    }

    override fun differences(state: TrashState, seen: Tree) {
        seen.want(seen.has("Trash")) { "the title" }
        seen.says("message", state.message)
        seen.says("detail", state.detail)
        state.retry?.let { seen.want(seen.has(it)) { "the button $it" } }
        val empty = seen.all.firstOrNull { it.label == "Empty trash" }
        seen.want((empty != null) == state.canEmpty && empty?.isEnabled != state.busy) { "whether it can be emptied" }
        seen.piece(state.entries.map { "entry:${it.id}" }, "entry:")
        for (entry in state.entries) {
            val row = seen.byId["entry:${entry.id}"] ?: continue
            seen.want(row.label == "${entry.title}, ${entry.detail}") { "entry: want ${entry.title}, ${entry.detail} have ${row.label}" }
            for ((id, label, can) in listOf(Triple("restore", "Restore ${entry.title}", entry.canRestore), Triple("delete", "Delete ${entry.title} forever", entry.canDelete))) {
                val button = seen.byId["$id:${entry.id}"]
                seen.want(button?.label == label.takeIf { can } && button?.isEnabled != state.busy) { "$label: ${button?.label} ${button?.isEnabled}" }
            }
        }
    }
}

object HomeReading : Reading<HomeState, HomeAction, HomeEffect>(Home) {
    @Composable override fun Screen(shell: Shell) = HomeScreen()

    override fun perform(action: HomeAction, state: HomeState, hand: Hand): List<String>? = when (action) {
        is HomeAction.ToggleSection -> ifSo(hand.tap("section:${action.section}"))
        is HomeAction.TogglePage -> ifSo(hand.tap("toggle:${action.page}"))
        is HomeAction.ShowMore -> ifSo(hand.tap("more:${action.entry}"))
        is HomeAction.PressPage -> press(action.page, hand)
        is HomeAction.OpenPage -> ifSo(hand.tap("page:${action.page}"))
        is HomeAction.NewPage -> {
            val of = state.sections.firstOrNull { it.id == action.section }
            ifSo(if (action.section == null) hand.tapNamed("New page") else of?.canAdd == true && hand.tapNamed("New page in ${of.title}"))
        }
        is HomeAction.DropPage -> ifSo(drag(action, state, hand))
        // A screen reader's.
        is HomeAction.StepPage -> if (hand.reach(hasTestTag("page:${action.page}"))) {
            hand.find("page:${action.page}").performCustomAccessibilityActionWithLabel(if (action.by == LydieStep.Up) "Move up" else "Move down")
            emptyList()
        } else null
        is HomeAction.UndoStep -> ifSo(hand.has(named("Undo")) && hand.tapNamed("Undo"))
        is HomeAction.Answer -> ifSo(hand.answer(action.yes))
        HomeAction.OpenNotice -> ifSo(hand.tap("notice"))
        HomeAction.OpenInbox -> ifSo(state.inbox?.let { hand.tapNamed(if (it.badge == null) "Inbox" else "Inbox, ${it.unread} unread") } == true)
        HomeAction.OpenTrash -> ifSo(hand.tap("trash"))
        HomeAction.OpenWorkspaces -> ifSo(hand.tapNamed("Workspaces"))
        HomeAction.Unknown -> null
    }

    // A finger that comes down and goes off again without having pressed.
    private fun press(page: String, hand: Hand): List<String>? {
        if (!hand.reach(hasTestTag("page:$page"))) return null
        hand.find("page:$page").performTouchInput {
            down(center)
            advanceEventTime(200)
            cancel()
        }
        return emptyList()
    }

    // Onto the edge of a page it should stand beside, or the middle of the one it goes into. Only where the screen would say
    // just this: a recording may name fewer neighbours than there are.
    private fun drag(drop: HomeAction.DropPage, state: HomeState, hand: Hand): Boolean {
        val pages = state.sections.filter { it.kind == HomeSectionKind.Pages }.flatMap { section -> section.entries.filterIsInstance<HomeEntry.Page>().map { section.id to it } }
        val at = pages.indexOfFirst { it.second.id == drop.page }
        if (at < 0) return false
        // The screen offers no place inside the page itself.
        val own = pages.drop(at + 1).takeWhile { (section, page) -> page.depth > pages[at].second.depth && section == pages[at].first }
        if (own.any { it.second.id == drop.parent }) return false
        val (target, edge) = when {
            drop.before != null -> if (drop.after == null && pages.any { it.second.id == drop.before && it.first == drop.section }) drop.before!! to 0.1f else return false
            drop.after == null && drop.parent != null -> drop.parent!! to 0.5f
            else -> return false
        }
        if (!hand.reach(hasTestTag("page:${drop.page}"))) return false
        if (!hand.has("page:$target")) hand.find("list").performScrollToNode(hasTestTag("page:$target"))
        if (!hand.has("page:$target") || !hand.has("page:${drop.page}")) return false
        val list = hand.find("list").fetchSemanticsNode().boundsInRoot
        fun spot(id: String, part: Float) = hand.find("page:$id").fetchSemanticsNode().boundsInRoot.let { Offset(it.left + it.width * 0.4f - list.left, it.top + it.height * part - list.top) }
        val (from, to) = spot(drop.page, 0.5f) to spot(target, edge)
        hand.find("list").performTouchInput { carry(from, to) }
        return true
    }

    override fun performed(effect: HomeEffect, state: HomeState, hand: Hand) = when (effect) {
        is HomeEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        HomeEffect.OpenInbox -> hand.shows("Inbox", isSheet = false)
        HomeEffect.OpenTrash -> hand.shows("Trash", isSheet = false)
        HomeEffect.OpenWorkspaces -> hand.shows("Workspaces", isSheet = true)
        is HomeEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is HomeEffect.Toast -> hand.showsToast(effect.message, effect.detail, effect.undo?.label)
        is HomeEffect.Haptic, is HomeEffect.PreparePage, HomeEffect.Unknown -> Unit
    }

    override fun differences(state: HomeState, seen: Tree) {
        seen.want(seen.has(state.title)) { "the title ${state.title}" }
        seen.says("message", state.message)
        seen.says("notice", state.notice?.text)
        state.notice?.let { seen.want(seen.byId["notice"]?.isEnabled == it.pressable) { "whether the notice can be pressed" } }
        seen.want(seen.has("Workspaces") == state.canSwitch) { "whether there are workspaces" }
        val inbox = state.inbox?.let { if (it.badge == null) "Inbox" else "Inbox, ${it.unread} unread" }
        seen.want(seen.all.firstOrNull { it.label.startsWith("Inbox") }?.label == inbox) { "inbox: want $inbox" }
        val wanted = mutableListOf<String>()
        for (section in state.sections) {
            section.title?.let { title ->
                wanted += "section:${section.id}"
                val head = seen.byId["section:${section.id}"] ?: return@let
                seen.want(head.label == title && head.value == if (section.collapsed) "collapsed" else "expanded") { "section: ${head.label} ${head.value}" }
                seen.want(seen.has("New page in $title") == section.canAdd) { "whether $title takes a page" }
            }
            section.message?.let {
                wanted += "empty:${section.id}"
                if ("empty:${section.id}" in seen.byId) seen.says("empty:${section.id}", it)
            }
            for (entry in section.entries) when (entry) {
                is HomeEntry.Page -> {
                    val id = "${if (section.kind == HomeSectionKind.Pages) "page" else if (section.kind == HomeSectionKind.Jump) "jump" else "favorite"}:${entry.id}"
                    if (section.kind != HomeSectionKind.Jump) wanted += id
                    val row = seen.byId[id] ?: continue
                    seen.want(row.label == entry.title) { "page: want ${entry.title} have ${row.label}" }
                    val steps = if (section.kind == HomeSectionKind.Pages) listOf("Move up", "Move down") else emptyList()
                    val offered = state.menus.firstOrNull { it.id == entry.menu }?.actions.orEmpty().map { it.title } + steps
                    seen.want(row.actions == offered) { "${entry.title} offers ${row.actions}, want $offered" }
                    if (section.kind == HomeSectionKind.Pages) seen.want(seen.byId["toggle:${entry.id}"]?.value == entry.expanded?.let { if (it) "expanded" else "collapsed" }) { "${entry.title} opens" }
                }
                is HomeEntry.More -> wanted += "more:${entry.id}"
                HomeEntry.Unknown -> Unit
            }
        }
        seen.piece(wanted, "section:", "empty:", "page:", "favorite:", "more:")
    }
}

// Takes what is there up with a hold, and lets it go elsewhere.
fun TouchInjectionScope.carry(from: Offset, to: Offset) {
    down(from)
    advanceEventTime(viewConfiguration.longPressTimeoutMillis + 100)
    for (part in 1..10) moveTo(from + (to - from) * (part / 10f), delayMillis = 30)
    // Where it stands, once more: what it passed has gone.
    moveBy(Offset(1f, 0f), delayMillis = 100)
    up()
}

object SignInReading : Reading<SignInState, SignInAction, SignInEffect>(SignIn) {
    @Composable override fun Screen(shell: Shell) = SignInScreen()

    override fun perform(action: SignInAction, state: SignInState, hand: Hand) = ifSo(
        when (action) {
            is SignInAction.UseProvider -> hand.tap(if (action.provider == LydieAccountProvider.Apple) "apple" else "google")
            is SignInAction.SignIn -> hand.type(action.email, "email") && hand.type(action.password, "password") && hand.tap("signIn")
            is SignInAction.Verify -> hand.type(action.code, "code") && hand.tap("verify")
            SignInAction.UseOther -> hand.tap("other")
            SignInAction.Update -> hand.tap("openStore")
            SignInAction.Unknown -> false
        },
    )

    override fun performed(effect: SignInEffect, state: SignInState, hand: Hand) = when (effect) {
        SignInEffect.ClearCode -> if (!hand.tree().byId["code"]?.value.isNullOrEmpty()) hand.note("the code is still there") else Unit
        // The sheet closes, which a recording does not have, and it opens no other app.
        SignInEffect.SignedIn, SignInEffect.OpenStore, SignInEffect.Unknown -> Unit
    }

    override fun differences(state: SignInState, seen: Tree) {
        val isPassword = state.step == SignInStep.Password
        for (id in listOf("email", "password", "signIn")) seen.want((id in seen.byId) == isPassword) { "$id at ${state.step}" }
        for (id in listOf("code", "verify")) seen.want((id in seen.byId) != isPassword) { "$id at ${state.step}" }
        for ((id, provider) in listOf("apple" to LydieAccountProvider.Apple, "google" to LydieAccountProvider.Google)) {
            val button = seen.byId[id]
            seen.want((button != null) == (provider in state.providers)) { "the button of $id" }
            if (button == null) continue
            seen.want(button.label == "Continue with $provider") { "the button says ${button.label}" }
            seen.want(button.isEnabled == (state.pending == null)) { "whether $id can be pressed" }
        }
        for (id in listOf("signIn", "verify")) seen.byId[id]?.let { if (state.pending != null) seen.want(!it.isEnabled) { "$id can be pressed twice" } }
        for ((id, text) in listOf("note" to state.note, "other" to state.other, "error" to state.error, "update" to state.update?.text, "openStore" to state.update?.button)) seen.says(id, text)
    }
}

// The rows are in other screens (`AppTest`): what is chosen is said, and what comes of it is looked at.
object RowActionsReading : Reading<RowActionsState, RowActionsAction, RowActionsEffect>(RowActions) {
    @Composable override fun Screen(shell: Shell) {
        SideEffect { shell.rowScreen() }
        Page("The rows") {}
    }

    override fun perform(action: RowActionsAction, state: RowActionsState, hand: Hand) = when (action) {
        is RowActionsAction.Answer -> ifSo(hand.answer(action.yes))
        // The toast that shows can be another page's by now, so the step is said and not pressed.
        is RowActionsAction.Choose, is RowActionsAction.Rename, is RowActionsAction.UndoStep, RowActionsAction.Unknown -> null
    }

    override fun performed(effect: RowActionsEffect, state: RowActionsState, hand: Hand) = when (effect) {
        is RowActionsEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        is RowActionsEffect.MovePage -> hand.shows("Move", isSheet = true)
        is RowActionsEffect.AskName -> {
            hand.wants(hand.appears("name"), "the field for a name")
            val text = hand.tree().byId["name"]?.value
            if (text != effect.title) hand.note("the field starts with $text")
            hand.wants(hand.tapNamed("Cancel"), "Cancel")
        }
        is RowActionsEffect.Copy -> {
            val copied = hand.rule.activity.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text
            hand.wants(copied == effect.text, "${effect.text}, but $copied,")
        }
        is RowActionsEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is RowActionsEffect.Toast -> hand.showsToast(effect.message, effect.detail, effect.undo?.label)
        is RowActionsEffect.Haptic, RowActionsEffect.Unknown -> Unit
    }

    override fun differences(state: RowActionsState, seen: Tree) = seen.want(seen.has("The rows")) { "the screen" }
}
