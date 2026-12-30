@file:OptIn(ExperimentalTestApi::class)

package co.lydie.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import co.lydie.screens.CapturesAction
import co.lydie.screens.CapturesEffect
import co.lydie.screens.CapturesState
import co.lydie.screens.CollectionViewsAction
import co.lydie.screens.CollectionViewsEffect
import co.lydie.screens.CollectionViewsState
import co.lydie.screens.CommentsAction
import co.lydie.screens.CommentsEffect
import co.lydie.screens.CommentsField
import co.lydie.screens.CommentsState
import co.lydie.screens.DeleteAccountAction
import co.lydie.screens.DeleteAccountEffect
import co.lydie.screens.DeleteAccountPhase
import co.lydie.screens.DeleteAccountState
import co.lydie.screens.LydieStep
import co.lydie.screens.ScreenJson
import co.lydie.screens.ViewOptionsAction
import co.lydie.screens.ViewOptionsArranged
import co.lydie.screens.ViewOptionsDirection
import co.lydie.screens.ViewOptionsEffect
import co.lydie.screens.ViewOptionsPage
import co.lydie.screens.ViewOptionsState
import co.lydie.screens.ViewOptionsValue
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.account.DeleteAccount
import co.lydie.ui.screens.account.DeleteAccountSheet
import co.lydie.ui.screens.captures.Captures
import co.lydie.ui.screens.captures.CapturesSheet
import co.lydie.ui.screens.comments.Comments
import co.lydie.ui.screens.comments.CommentsSheet
import co.lydie.ui.screens.views.CollectionViews
import co.lydie.ui.screens.views.CollectionViewsSheet
import co.lydie.ui.screens.views.ViewOptions
import co.lydie.ui.screens.views.ViewOptionsSheet
import co.lydie.ui.shell.Shell

@Composable
private fun InPage(sheet: @Composable () -> Unit) = Page("") { Box(Modifier.padding(it)) { sheet() } }

class CommentsReading(private val open: String) : Reading<CommentsState, CommentsAction, CommentsEffect>(Comments) {
    @Composable override fun Screen(shell: Shell) = InPage { CommentsSheet(ScreenJson.parseToJsonElement(open)) }

    override fun perform(action: CommentsAction, state: CommentsState, hand: Hand) = ifSo(
        when (action) {
            is CommentsAction.OpenThread -> hand.tap("thread:${action.thread}")
            CommentsAction.ToggleResolved -> hand.tap("resolved")
            is CommentsAction.TypeComment -> hand.reach(hasTestTag("field:${action.thread ?: "new"}")) && hand.type(action.text, "field:${action.thread ?: "new"}")
            is CommentsAction.SendComment -> hand.tap("send:${action.thread ?: "new"}")
            is CommentsAction.ResolveThread -> hand.tap("resolve:${action.thread}")
            // A thread has a button, a reply only its menu.
            is CommentsAction.DeleteComment -> hand.tap("delete:${action.comment}") || hand.reach(hasTestTag("message:${action.comment}")) && run {
                hand.find("message:${action.comment}").performTouchInput { longClick() }
                hand.appears("menu:Delete") && hand.tap("menu:Delete")
            }
            is CommentsAction.UndoDelete -> hand.has(named("Undo")) && hand.tapNamed("Undo")
            CommentsAction.Unknown -> false
        },
    )

    override fun performed(effect: CommentsEffect, state: CommentsState, hand: Hand) = when (effect) {
        is CommentsEffect.Deleted -> hand.showsToast(effect.message, null, effect.undo)
        is CommentsEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        CommentsEffect.Unknown -> Unit
    }

    override fun differences(state: CommentsState, seen: Tree) {
        seen.want(seen.has("Comments")) { "the title" }
        if ("message" in seen.byId || state.message == null) seen.says("message", state.message)
        if ("field:new" in seen.byId || state.compose == null) {
            seen.says("passage", state.passage)
            field("new", state.compose, seen)
        }
        val resolved = state.resolved
        if (resolved == null) seen.want("resolved" !in seen.byId) { "resolved are shown" }
        else seen.byId["resolved"]?.let { button -> seen.want(button.label == resolved.label && button.isEnabled == resolved.canToggle) { "resolved: ${button.label} ${button.isEnabled}" } }
        val threads = state.threads + resolved?.threads.orEmpty()
        seen.piece(threads.flatMap { thread -> if (thread.open) (listOf(thread.id) + thread.replies.map { it.id }).map { "message:$it" } else listOf("thread:${thread.id}") }, "thread:", "message:")
        for (thread in threads) {
            val gone = "No longer in the page".takeIf { thread.passageGone }
            if ("thread:${thread.id}" in seen.byId || "message:${thread.id}" in seen.byId) seen.want(("message:${thread.id}" in seen.byId) == thread.open) { "whether ${thread.text} is open" }
            if ("thread:${thread.id}" in seen.byId) seen.says("thread:${thread.id}", listOfNotNull(thread.passage, gone, thread.by, thread.`when`, thread.text, thread.replyCount).joinToString())
            if ("message:${thread.id}" !in seen.byId) continue
            seen.says("passage:${thread.id}", thread.passage?.let { listOfNotNull(it, gone).joinToString() })
            seen.says("message:${thread.id}", "${thread.by}, ${thread.`when`}, ${thread.text}")
            for (reply in thread.replies) if ("message:${reply.id}" in seen.byId) {
                seen.says("message:${reply.id}", "${reply.by}, ${reply.`when`}, ${reply.text}")
                seen.want(("Delete" in seen.byId["message:${reply.id}"]!!.actions) == reply.canDelete) { "whether ${reply.text} can be deleted" }
            }
            // At the foot of the card, which can be off the screen.
            if ("field:${thread.id}" in seen.byId || thread.reply == null) field(thread.id, thread.reply, seen)
            for ((id, label) in listOf("resolve:${thread.id}" to thread.resolve, "delete:${thread.id}" to "Delete".takeIf { thread.canDelete })) if (id in seen.byId || label == null) seen.says(id, label)
        }
    }
    private fun field(id: String, field: CommentsField?, seen: Tree) {
        val shown = seen.byId["field:$id"]
        seen.want(shown?.label == field?.label && shown?.value.orEmpty() == field?.text.orEmpty()) { "field: want ${field?.label} ${field?.text} have ${shown?.label} ${shown?.value}" }
        val send = seen.byId["send:$id"]
        val wanted = field?.takeIf { it.canSend || it.busy }
        seen.want(send?.label == wanted?.button && send?.isEnabled == wanted?.busy?.not()) { "send: want ${wanted?.button} have ${send?.label} ${send?.isEnabled}" }
    }
}

class CollectionViewsReading(private val collection: String) : Reading<CollectionViewsState, CollectionViewsAction, CollectionViewsEffect>(CollectionViews) {
    @Composable override fun Screen(shell: Shell) = InPage { CollectionViewsSheet(collection) }

    override fun perform(action: CollectionViewsAction, state: CollectionViewsState, hand: Hand) = when (action) {
        is CollectionViewsAction.PickView -> ifSo(hand.tap("view:${action.view}"))
        CollectionViewsAction.Unknown -> null
    }

    // The sheet goes, which a recording does not have.
    override fun performed(effect: CollectionViewsEffect, state: CollectionViewsState, hand: Hand) = Unit

    override fun differences(state: CollectionViewsState, seen: Tree) {
        seen.says("message", state.message)
        seen.piece(state.views.map { "view:${it.id}" }, "view:")
        for (view in state.views) seen.byId["view:${view.id}"].let { row -> seen.want(row?.label == view.name && row.isSelected == view.selected) { "view: want ${view.name} ${view.selected} have ${row?.label}" } }
    }
}

class CapturesReading(@Suppress("UNUSED_PARAMETER") open: String) : Reading<CapturesState, CapturesAction, CapturesEffect>(Captures) {
    @Composable override fun Screen(shell: Shell) = InPage { CapturesSheet() }

    override fun perform(action: CapturesAction, state: CapturesState, hand: Hand) = ifSo(
        when (action) {
            CapturesAction.Retry -> hand.tap("retry")
            is CapturesAction.RedirectItem -> hand.tap("redirect:${action.item}")
            is CapturesAction.DeleteItem -> hand.tap("delete:${action.item}")
            is CapturesAction.Answer -> hand.answer(action.yes)
            CapturesAction.Unknown -> false
        },
    )

    override fun performed(effect: CapturesEffect, state: CapturesState, hand: Hand) = when (effect) {
        is CapturesEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is CapturesEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        CapturesEffect.Unknown -> Unit
    }

    override fun differences(state: CapturesState, seen: Tree) {
        seen.says("message", state.message)
        val retry = seen.byId["retry"]
        seen.want(retry?.label == state.retry && retry?.isEnabled != state.busy) { "retry: want ${state.retry} ${state.busy} have ${retry?.label} ${retry?.isEnabled}" }
        seen.piece(state.items.map { "item:${it.id}" }, "item:")
        for (item in state.items) {
            seen.says("item:${item.id}", "${item.title}, ${item.reason}")
            seen.says("redirect:${item.id}", item.redirect)
            seen.says("delete:${item.id}", "Delete ${item.title}")
            for (id in listOf("redirect:${item.id}", "delete:${item.id}")) seen.want(seen.byId[id]?.isEnabled != state.busy) { "whether $id can be pressed" }
        }
    }
}

class DeleteAccountReading(@Suppress("UNUSED_PARAMETER") open: String) : Reading<DeleteAccountState, DeleteAccountAction, DeleteAccountEffect>(DeleteAccount) {
    @Composable override fun Screen(shell: Shell) = InPage { DeleteAccountSheet() }

    override fun perform(action: DeleteAccountAction, state: DeleteAccountState, hand: Hand) = ifSo(
        when (action) {
            DeleteAccountAction.Retry -> hand.tap("retry")
            DeleteAccountAction.Update -> hand.tap("openStore")
            is DeleteAccountAction.Answer -> hand.answer(action.yes)
            // What is not asked for cannot be typed, and without all of it the button is off.
            is DeleteAccountAction.DeleteAccount -> state.notes.isNotEmpty() && (action.password != null) == state.password && (action.code != null) == (state.code != null) &&
                action.password?.let { hand.type(it, "password") } != false && action.code?.let { hand.type(it, "code") } != false && hand.tap("delete")
            DeleteAccountAction.Unknown -> false
        },
    )

    override fun performed(effect: DeleteAccountEffect, state: DeleteAccountState, hand: Hand) = when (effect) {
        is DeleteAccountEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is DeleteAccountEffect.Deleted -> {
            hand.wants(hand.appears(named(effect.message)), "what was done")
            hand.wants(hand.has(named(effect.detail)), effect.detail)
            hand.wants(hand.tap("close notice"), "a way to close it")
        }
        DeleteAccountEffect.GoHome, DeleteAccountEffect.OpenStore, DeleteAccountEffect.Unknown -> Unit
    }

    override fun differences(state: DeleteAccountState, seen: Tree) {
        val isThere = state.notes.isNotEmpty()
        seen.want(seen.all.filter { it.id.startsWith("note:") }.map { it.label } == state.notes) { "the notes" }
        seen.want(("password" in seen.byId) == (isThere && state.password)) { "whether a password is asked for" }
        seen.want(seen.told("horse").not()) { "the password can be read" }
        val texts = mapOf(
            "message" to state.message, "retry" to state.retry, "update" to state.update?.text, "openStore" to state.update?.button, "error" to state.error, "called" to state.code,
            "delete" to state.button.takeIf { state.phase == DeleteAccountPhase.Ready },
        )
        for ((id, text) in texts) seen.says(id, text.takeIf { isThere })
    }
    private fun Tree.told(part: String) = all.any { part in it.label || part in it.value }
}

class ViewOptionsReading(private val open: String) : Reading<ViewOptionsState, ViewOptionsAction, ViewOptionsEffect>(ViewOptions) {
    // A field keeps what is typed, which State does not say again: by the condition it is of.
    private var typed: Pair<String, String>? = null

    @Composable override fun Screen(shell: Shell) = InPage { ViewOptionsSheet(ScreenJson.parseToJsonElement(open)) }

    override fun perform(action: ViewOptionsAction, state: ViewOptionsState, hand: Hand) = ifSo(
        when (action) {
            // By the button, and by the system's back.
            ViewOptionsAction.GoBack -> state.canGoBack && if (state.page is ViewOptionsPage.Condition) hand.tapNamed("Back") else {
                hand.goBack()
                true
            }
            ViewOptionsAction.AddFilter -> hand.tap("addFilter")
            ViewOptionsAction.AddSort -> hand.tap("addSort")
            ViewOptionsAction.OpenColumns -> hand.tap("columns")
            ViewOptionsAction.OpenGrouping -> hand.tap("grouping")
            is ViewOptionsAction.PickProperty -> hand.tap("property:${action.property}")
            is ViewOptionsAction.OpenFilter -> hand.tap("filter:${action.index}")
            is ViewOptionsAction.RemoveFilter -> hand.tap("remove:filter:${action.index}")
            ViewOptionsAction.FilterProperty -> hand.tap("filter")
            is ViewOptionsAction.TurnSort -> hand.tap("sort:${action.property}")
            is ViewOptionsAction.RemoveSort -> hand.tap("remove:sort:${action.property}")
            is ViewOptionsAction.SortProperty -> hand.tap("sort:${action.direction.name.lowercase()}")
            is ViewOptionsAction.PickOperator -> hand.tap("operator") && hand.appears("operator:${action.operator}") && hand.tap("operator:${action.operator}")
            is ViewOptionsAction.PickValue -> hand.tap("choice:${action.value}")
            is ViewOptionsAction.PickDay -> hand.tap("day:${action.day}")
            is ViewOptionsAction.TypeValue -> hand.type(action.text, "field").also { typed = (state.page as? ViewOptionsPage.Condition)?.key.orEmpty() to action.text }
            ViewOptionsAction.RemoveCondition -> hand.tap("removeCondition")
            is ViewOptionsAction.ShowColumn -> hand.tap("arranged:${action.property}")
            is ViewOptionsAction.ShowGroup -> hand.tap("arranged:${action.group}")
            is ViewOptionsAction.StepColumn -> hand.does("arranged:${action.property}", if (action.by == LydieStep.Up) "Move up" else "Move down")
            is ViewOptionsAction.StepGroup -> hand.does("arranged:${action.group}", if (action.by == LydieStep.Up) "Move up" else "Move down")
            is ViewOptionsAction.PlaceColumn -> drag(action.property, action.before, state, hand)
            is ViewOptionsAction.PlaceGroup -> drag(action.group, action.before, state, hand)
            is ViewOptionsAction.GroupBy -> hand.tap("by:${action.property.orEmpty()}")
            is ViewOptionsAction.PickBucket -> hand.tap("part:${(state.page as ViewOptionsPage.Grouping).buckets.first { it.id == action.bucket }.label}")
            is ViewOptionsAction.PickDirection -> hand.tap("part:${(state.page as ViewOptionsPage.Grouping).directions.first { it.id == action.direction }.label}")
            ViewOptionsAction.ToggleEmpty -> hand.tap("hidesEmpty")
            ViewOptionsAction.SaveView -> hand.tap("save")
            ViewOptionsAction.ResetView -> hand.tap("reset")
            ViewOptionsAction.Unknown -> false
        },
    )

    private fun arranged(state: ViewOptionsState): List<ViewOptionsArranged> = when (val page = state.page) {
        is ViewOptionsPage.Columns -> page.columns
        is ViewOptionsPage.Grouping -> page.groups
        else -> emptyList()
    }
    private fun drag(id: String, before: String?, state: ViewOptionsState, hand: Hand): Boolean {
        val entries = arranged(state)
        val from = entries.indexOfFirst { it.id == id }
        if (from < 0 || !entries[from].canMoveUp && !entries[from].canMoveDown || !hand.has("handle:$id")) return false
        val to = (if (before == null) entries.size else entries.indexOfFirst { it.id == before }).let { if (it > from) it - 1 else it }
        // Nothing goes above what stands still, and to its own place nothing is said.
        if (to == from || to < entries.indexOfFirst { it.canMoveUp || it.canMoveDown }) return false
        hand.find("handle:$id").performScrollTo()
        hand.find("handle:$id").performTouchInput {
            down(center)
            for (part in 1..10) moveTo(center + Offset(0f, height * (to - from) * part / 10f), delayMillis = 30)
            up()
        }
        return true
    }

    override fun performed(effect: ViewOptionsEffect, state: ViewOptionsState, hand: Hand) = when (effect) {
        is ViewOptionsEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        ViewOptionsEffect.Unknown -> Unit
    }

    override fun differences(state: ViewOptionsState, seen: Tree) {
        fun there(id: String, isThere: Boolean) = seen.want((id in seen.byId) == isThere) { "whether there is $id" }
        fun row(id: String, label: String, isSelected: Boolean = false) = seen.byId[id].let { seen.want(it?.label == label && it.isSelected == isSelected) { "$id: want $label $isSelected have ${it?.label} ${it?.isSelected}" } }
        fun rows(entries: List<ViewOptionsArranged>) {
            seen.piece(entries.map { "arranged:${it.id}" }, "arranged:")
            for (entry in entries) {
                val have = seen.byId["arranged:${entry.id}"]
                seen.want(have?.label == entry.label && have.value == (if (entry.shown) "checked" else "not checked") && have.isEnabled == entry.canToggle) { "arranged: want ${entry.label} ${entry.shown} ${entry.canToggle} have ${have?.label} ${have?.value} ${have?.isEnabled}" }
                seen.want(have?.actions == listOfNotNull("Move up".takeIf { entry.canMoveUp }, "Move down".takeIf { entry.canMoveDown })) { "${entry.label} offers ${have?.actions}" }
            }
        }
        seen.want(seen.has(state.title)) { "the title ${state.title}" }
        seen.want(seen.has("Back") == state.canGoBack) { "whether there is a way back" }
        when (val page = state.page) {
            null -> seen.says("message", state.message)
            is ViewOptionsPage.All -> {
                seen.piece(page.filters.map { "filter:${it.index}" }, "filter:")
                for (filter in page.filters) {
                    seen.says("filter:${filter.index}", filter.label)
                    seen.want(seen.byId["filter:${filter.index}"]?.isEnabled == filter.editable) { "whether ${filter.label} can be changed" }
                }
                there("addFilter", page.canAddFilter)
                seen.says("filterNote", page.filterNote)
                seen.piece(page.sorts.map { "sort:${it.property}" }, "sort:")
                for (sort in page.sorts) seen.says("sort:${sort.property}", sort.label)
                seen.says("columns", page.properties)
                seen.says("grouping", page.grouping)
                there("reset", state.edited != null)
                there("save", state.edited?.canSave == true)
                if (state.edited?.canSave == true) seen.want(seen.byId["save"]?.isEnabled == !state.edited!!.saving) { "whether it says it is saving" }
            }
            is ViewOptionsPage.Properties -> {
                seen.piece(page.properties.map { "property:${it.id}" }, "property:")
                for (property in page.properties) row("property:${property.id}", property.name)
            }
            is ViewOptionsPage.Columns -> rows(page.columns)
            is ViewOptionsPage.Grouping -> {
                seen.want(seen.has(page.heading)) { "the heading ${page.heading}" }
                page.nothing?.let { row("by:", it.label, it.selected) } ?: there("by:", false)
                for (property in page.properties) row("by:${property.id}", property.name, property.selected)
                for ((label, isSelected) in page.buckets.map { it.label to it.selected } + page.directions.map { it.label to it.selected }) row("part:$label", label, isSelected)
                seen.want(seen.byId["hidesEmpty"]?.value == page.hidesEmpty?.let { if (it) "checked" else "not checked" }) { "hides empty: ${seen.byId["hidesEmpty"]?.value}" }
                rows(page.groups)
            }
            is ViewOptionsPage.Property -> {
                there("sort:asc", page.canSort)
                if (page.canSort) {
                    row("sort:asc", "Sort ascending", page.sorted == ViewOptionsDirection.Asc)
                    row("sort:desc", "Sort descending", page.sorted == ViewOptionsDirection.Desc)
                }
                seen.says("filter", page.filter)
            }
            is ViewOptionsPage.Condition -> {
                if (page.operators.size > 1) seen.want(seen.byId["operator"]?.value == page.operators.first { it.selected }.label) { "the operator: ${seen.byId["operator"]?.value}" }
                there("removeCondition", page.canRemove)
                val field = seen.byId["field"]
                when (val value = page.value) {
                    ViewOptionsValue.None, ViewOptionsValue.Unknown -> seen.want(field == null && seen.all.none { it.id.startsWith("choice:") }) { "something to compare with" }
                    is ViewOptionsValue.Choices -> {
                        seen.piece(value.choices.map { "choice:${it.id}" }, "choice:")
                        for (choice in value.choices) row("choice:${choice.id}", choice.label, choice.selected)
                        value.day?.let { day -> seen.want(seen.all.filter { it.id.startsWith("day:") && it.isSelected }.map { it.id } == listOfNotNull(day.selected?.let { "day:$it" })) { "the day ${day.selected}" } }
                            ?: seen.want(seen.all.none { it.id.startsWith("day:") }) { "a day can be picked" }
                    }
                    is ViewOptionsValue.Text -> {
                        val text = typed?.takeIf { it.first == page.key }?.second ?: value.text
                        seen.want(field?.label == value.label && field.value == text) { "field: want ${value.label} $text have ${field?.label} ${field?.value}" }
                    }
                }
            }
            ViewOptionsPage.Unknown -> Unit
        }
    }
}
