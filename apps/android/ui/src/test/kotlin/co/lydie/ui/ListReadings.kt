@file:OptIn(ExperimentalTestApi::class)

package co.lydie.ui

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import co.lydie.screens.CollectionAction
import co.lydie.screens.CollectionBody
import co.lydie.screens.CollectionCheck
import co.lydie.screens.CollectionDirection
import co.lydie.screens.CollectionEffect
import co.lydie.screens.CollectionPhase
import co.lydie.screens.CollectionRow
import co.lydie.screens.CollectionScreenPhase
import co.lydie.screens.CollectionSection
import co.lydie.screens.CollectionState
import co.lydie.screens.EditPropertyAction
import co.lydie.screens.EditPropertyEditor
import co.lydie.screens.EditPropertyEffect
import co.lydie.screens.EditPropertyEnd
import co.lydie.screens.EditPropertyState
import co.lydie.screens.InboxAction
import co.lydie.screens.InboxEffect
import co.lydie.screens.InboxState
import co.lydie.screens.LydiePropertyType
import co.lydie.screens.MoveCardAction
import co.lydie.screens.MoveCardEffect
import co.lydie.screens.MoveCardState
import co.lydie.screens.MovePageAction
import co.lydie.screens.MovePageEffect
import co.lydie.screens.MovePageEntry
import co.lydie.screens.MovePageState
import co.lydie.screens.ScreenJson
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.collection.Collection
import co.lydie.ui.screens.collection.CollectionScreen
import co.lydie.ui.screens.inbox.Inbox
import co.lydie.ui.screens.inbox.InboxScreen
import co.lydie.ui.screens.move.MoveCard
import co.lydie.ui.screens.move.MoveCardSheet
import co.lydie.ui.screens.move.MovePage
import co.lydie.ui.screens.move.MovePageSheet
import co.lydie.ui.screens.property.EditProperty
import co.lydie.ui.screens.property.EditPropertySheet
import co.lydie.ui.shell.Shell
import java.time.LocalDate
import java.time.LocalTime
import java.time.YearMonth
import java.time.format.DateTimeFormatter

object InboxReading : Reading<InboxState, InboxAction, InboxEffect>(Inbox) {
    @Composable override fun Screen(shell: Shell) = InboxScreen()

    override fun perform(action: InboxAction, state: InboxState, hand: Hand) = when (action) {
        is InboxAction.PressItem -> hand.press("item:${action.item}")
        is InboxAction.OpenItem -> ifSo(hand.tap("item:${action.item}"))
        InboxAction.ReadAll -> ifSo(hand.tapNamed("Mark all as read"))
        InboxAction.PressOffer -> ifSo(hand.tap("pressOffer"))
        InboxAction.Unknown -> null
    }

    override fun performed(effect: InboxEffect, state: InboxState, hand: Hand) = when (effect) {
        is InboxEffect.OpenPage -> {
            if (effect.thread != null) hand.shows("Comments", isSheet = true)
            hand.shows("page:${effect.page}", isSheet = false)
        }
        is InboxEffect.TurnOnNotifications -> hand.showsToast(effect.failed, null, null)
        // The system's settings are not asked for in a recording.
        is InboxEffect.PreparePage, is InboxEffect.OpenSettings, InboxEffect.Unknown -> Unit
    }

    override fun differences(state: InboxState, seen: Tree) {
        seen.want(seen.has("Inbox")) { "the title" }
        seen.says("message", state.message)
        seen.says("offer", state.offer?.text)
        seen.says("pressOffer", state.offer?.button)
        seen.want(seen.has("Mark all as read") == state.canReadAll) { "whether all can be marked as read" }
        seen.piece(state.items.map { "item:${it.id}" }, "item:")
        for (item in state.items) if ("item:${item.id}" in seen.byId)
            seen.says("item:${item.id}", listOfNotNull("Unread".takeIf { !item.read }, item.title, item.text, item.`when`).joinToString())
    }
}

class MovePageReading(private val page: String) : Reading<MovePageState, MovePageAction, MovePageEffect>(MovePage) {
    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { MovePageSheet(page) } }

    override fun perform(action: MovePageAction, state: MovePageState, hand: Hand) = ifSo(
        when (action) {
            is MovePageAction.Search -> hand.type(action.text, "search field")
            MovePageAction.Retry -> state.retry?.let(hand::tapNamed) == true
            is MovePageAction.ToggleSection -> hand.tap("section:${action.section}")
            is MovePageAction.TogglePage -> hand.tap("toggle:${action.page}")
            is MovePageAction.ShowMore -> hand.tap("more:${action.entry}")
            is MovePageAction.PickPage -> hand.tap("page:${action.page}")
            is MovePageAction.PickTop -> hand.tap("top:${action.section}")
            is MovePageAction.Answer -> hand.answer(action.yes)
            is MovePageAction.UndoStep -> hand.has(named("Undo")) && hand.tapNamed("Undo")
            MovePageAction.Unknown -> false
        },
    )

    override fun performed(effect: MovePageEffect, state: MovePageState, hand: Hand) = when (effect) {
        is MovePageEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is MovePageEffect.Toast -> hand.showsToast(effect.message, effect.detail, effect.undo?.label)
        // The sheet goes, which a recording does not have.
        MovePageEffect.Close, MovePageEffect.Unknown -> Unit
    }

    override fun differences(state: MovePageState, seen: Tree) {
        seen.says("message", state.message)
        state.retry?.let { seen.want(seen.has(it)) { "the button $it" } }
        seen.want(seen.has("Moving") == state.moving) { "whether it says that it is moving" }
        val wanted = mutableListOf<String>()
        for (section in state.sections) {
            section.title?.let { title ->
                wanted += "section:${section.id}"
                seen.byId["section:${section.id}"]?.let { head ->
                    seen.want(head.label == title && head.value == if (section.collapsed) "collapsed" else "expanded") { "section: ${head.label} ${head.value}" }
                }
            }
            section.top?.let { top ->
                wanted += "top:${section.id}"
                seen.byId["top:${section.id}"]?.let { row ->
                    seen.want(row.label == top.label && row.isSelected == top.selected && row.isEnabled != state.moving) { "top of ${section.id}: ${row.label} ${row.isSelected} ${row.isEnabled}" }
                }
            }
            for (entry in section.entries) when (entry) {
                is MovePageEntry.Page -> {
                    wanted += "page:${entry.id}"
                    val row = seen.byId["page:${entry.id}"] ?: continue
                    seen.want(row.label == entry.title) { "page: want ${entry.title} have ${row.label}" }
                    seen.want(row.isEnabled == !(entry.disabled || state.moving)) { "whether it can go into ${entry.title}" }
                    seen.want(seen.byId["toggle:${entry.id}"]?.value == entry.expanded?.let { if (it) "expanded" else "collapsed" }) { "${entry.title} opens" }
                }
                is MovePageEntry.More -> wanted += "more:${entry.id}"
                MovePageEntry.Unknown -> Unit
            }
        }
        for (hit in state.found) {
            wanted += "page:${hit.id}"
            if ("page:${hit.id}" in seen.byId) seen.says("page:${hit.id}", listOfNotNull(hit.title, hit.where).joinToString())
        }
        seen.piece(wanted, "section:", "top:", "page:", "more:")
    }
}

class MoveCardReading(private val open: String) : Reading<MoveCardState, MoveCardAction, MoveCardEffect>(MoveCard) {
    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { MoveCardSheet(ScreenJson.parseToJsonElement(open)) } }

    override fun perform(action: MoveCardAction, state: MoveCardState, hand: Hand) = ifSo(
        when (action) {
            is MoveCardAction.PickGroup -> hand.tap("group:${action.group}")
            is MoveCardAction.UndoStep -> hand.has(named("Undo")) && hand.tapNamed("Undo")
            MoveCardAction.Unknown -> false
        },
    )
    override fun performed(effect: MoveCardEffect, state: MoveCardState, hand: Hand) = when (effect) {
        is MoveCardEffect.Toast -> hand.showsToast(effect.message, effect.detail, effect.undo?.label)
        MoveCardEffect.Close, MoveCardEffect.Unknown -> Unit
    }
    override fun differences(state: MoveCardState, seen: Tree) {
        seen.says("message", state.message)
        seen.piece(state.groups.map { "group:${it.id}" }, "group:")
        for (group in state.groups) {
            val row = seen.byId["group:${group.id}"]
            seen.want(row?.label == group.label && row.isSelected == group.selected) { "group: want ${group.label} ${group.selected} have ${row?.label} ${row?.isSelected}" }
        }
    }
}

class EditPropertyReading(private val open: String) : Reading<EditPropertyState, EditPropertyAction, EditPropertyEffect>(EditProperty) {
    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { EditPropertySheet(ScreenJson.parseToJsonElement(open)) } }

    override fun perform(action: EditPropertyAction, state: EditPropertyState, hand: Hand) = ifSo(
        when (action) {
            is EditPropertyAction.Search -> hand.type(action.text, "search field")
            is EditPropertyAction.PickChoice -> hand.tap("choice:${action.choice}")
            EditPropertyAction.CreateChoice -> hand.tap("create")
            EditPropertyAction.ToggleOther -> hand.tap("other")
            is EditPropertyAction.PickDay -> turnTo(action.day, hand) && hand.tap("day:${action.day}")
            EditPropertyAction.PickToday -> hand.tap("today")
            is EditPropertyAction.PickEnd -> hand.tap(if (action.end == EditPropertyEnd.Start) "end:Start" else "end:End")
            is EditPropertyAction.SetRanged -> hand.tap("ranged")
            EditPropertyAction.Clear -> hand.tap("clear")
            is EditPropertyAction.TypeTime -> setTime(action, hand)
            is EditPropertyAction.WriteText -> hand.type(action.text, "field") && hand.end("field")
            EditPropertyAction.Unknown -> false
        },
    )

    // Month by month, as a finger does.
    private fun turnTo(day: String, hand: Hand): Boolean {
        repeat(24) {
            if (hand.has("day:$day")) return true
            val shown = LocalDate.parse(hand.tree().all.first { it.id.startsWith("day:") }.id.removePrefix("day:"))
            if (!hand.tapNamed(if (YearMonth.from(LocalDate.parse(day)) > YearMonth.from(shown)) "Next month" else "Month before")) return false
        }
        return false
    }

    // Only a whole time: the system's fields take nothing else.
    private fun setTime(action: EditPropertyAction.TypeTime, hand: Hand): Boolean {
        val time = runCatching { LocalTime.parse(action.text) }.getOrNull() ?: return false
        val id = if (action.end == EditPropertyEnd.End) "time:end" else "time:start"
        if (!hand.has(id) || !hand.tap(id) || !hand.appears("confirm")) return false
        val isLong = DateFormat.is24HourFormat(hand.rule.activity)
        val fields = hand.rule.onAllNodes(hasSetTextAction())
        // The page's own search has none, so these are the hour and the minute.
        fields[0].performTextReplacement(time.format(DateTimeFormatter.ofPattern(if (isLong) "HH" else "hh")))
        fields[1].performTextReplacement(time.format(DateTimeFormatter.ofPattern("mm")))
        if (!isLong) hand.tapNamed(if (time.hour < 12) "AM" else "PM")
        return hand.tap("confirm")
    }

    override fun performed(effect: EditPropertyEffect, state: EditPropertyState, hand: Hand) = when (effect) {
        is EditPropertyEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        EditPropertyEffect.Close, EditPropertyEffect.Unknown -> Unit
    }

    override fun differences(state: EditPropertyState, seen: Tree) {
        seen.want(state.title.isEmpty() || seen.has(state.title)) { "the title ${state.title}" }
        when (val editor = state.editor) {
            null -> seen.says("message", state.message)
            is EditPropertyEditor.Choices -> {
                seen.says("message", editor.note)
                seen.piece(editor.choices.map { "choice:${it.id}" }, "choice:")
                for (choice in editor.choices) {
                    val row = seen.byId["choice:${choice.id}"] ?: continue
                    seen.want(row.label == choice.label && row.isSelected == choice.selected) { "choice: want ${choice.label} ${choice.selected} have ${row.label} ${row.isSelected}" }
                    choice.heading?.let { seen.want(seen.has(it)) { "the heading $it" } }
                }
                seen.says("create", editor.create)
                seen.says("other", editor.other)
            }
            is EditPropertyEditor.Date -> {
                val picked = seen.all.filter { it.id.startsWith("day:") && it.isSelected }.map { it.id.removePrefix("day:") }
                val (from, to) = editor.from to (editor.to ?: editor.from)
                val shown = seen.all.filter { it.id.startsWith("day:") }.map { it.id.removePrefix("day:") }
                // Written so that their order is that of the days.
                seen.want(picked == shown.filter { from != null && it >= from && it <= to!! }) { "days $from to $to: $picked" }
                seen.want(from == null || picked.isNotEmpty()) { "the day $from is not on screen" }
                for ((end, label) in listOf(EditPropertyEnd.Start to "end:Start", EditPropertyEnd.End to "end:End")) {
                    seen.want(seen.byId[label]?.isSelected == editor.end?.let { it == end }) { "$label: ${seen.byId[label]?.isSelected}" }
                }
                for (time in editor.times) {
                    val row = seen.byId[if (time.end == EditPropertyEnd.End) "time:end" else "time:start"]
                    val said = runCatching { LocalTime.parse(time.text) }.getOrNull()?.format(DateTimeFormatter.ofPattern("h:mm a")) ?: "–"
                    seen.want(row?.label == time.label && row.value == said && row.isEnabled == time.enabled) { "time: want ${time.label} $said have ${row?.label} ${row?.value}" }
                }
                seen.says("note", editor.note)
                seen.want(seen.byId["ranged"]?.value == editor.ranged?.let { if (it) "checked" else "not checked" }) { "ranged: ${seen.byId["ranged"]?.value}" }
                seen.want(("clear" in seen.byId) == editor.canClear) { "whether it can be cleared" }
            }
            is EditPropertyEditor.Text -> seen.want(seen.byId["field"]?.value == editor.text) { "field: want ${editor.text} have ${seen.byId["field"]?.value}" }
            is EditPropertyEditor.None -> seen.says("message", editor.note)
            EditPropertyEditor.Unknown -> Unit
        }
    }
}

class CollectionReading(private val page: String) : Reading<CollectionState, CollectionAction, CollectionEffect>(Collection) {
    private var isScrolled = false

    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { CollectionScreen(page) } }

    override fun perform(action: CollectionAction, state: CollectionState, hand: Hand) = when (action) {
        CollectionAction.ShowViews -> ifSo(top(hand) && hand.tap("view"))
        is CollectionAction.ShowOptions -> ifSo(top(hand) && hand.tap(action.property?.let { "column:$it" } ?: "options"))
        is CollectionAction.Search -> ifSo(top(hand) && (hand.has("search field") || hand.tapNamed("Search this collection")) && hand.appears("search field") && hand.type(action.text, "search field"))
        CollectionAction.ResetView -> ifSo(top(hand) && hand.tapNamed("Reset the view"))
        CollectionAction.SaveView -> ifSo(state.canSave && top(hand) && hand.tapNamed("Save for everyone"))
        is CollectionAction.ShowItems -> ifSo(state.body is CollectionBody.List && scroll(action.start, hand))
        is CollectionAction.ToggleSection -> ifSo(hand.tap("section:${action.section}"))
        is CollectionAction.PressPage -> hand.press("row:${action.page}")
        is CollectionAction.OpenPage -> ifSo(hand.tap("row:${action.page}"))
        is CollectionAction.PressCell -> ifSo(hand.tap(if (state.body is CollectionBody.Table) "cell:${action.page}:${action.property}" else "check:${action.page}"))
        is CollectionAction.NewPage -> ifSo(state.canAdd && new(action, state, hand))
        // Of a board and of a calendar.
        is CollectionAction.ShowColumns, is CollectionAction.ShowCards, is CollectionAction.ShowMore, is CollectionAction.DropCard, is CollectionAction.ChooseColumn,
        is CollectionAction.ShowPeriod, is CollectionAction.PickDay, CollectionAction.NewPageOnDay -> null
        // In the sheet of the views.
        is CollectionAction.OpenView, CollectionAction.Unknown -> null
    }

    private fun top(hand: Hand) = !isScrolled || scroll(0, hand)
    private fun scroll(to: Int, hand: Hand): Boolean {
        // Below the head, or the head itself.
        runCatching { hand.find("list").performScrollToIndex(if (to == 0) 0 else to + 1) }.onFailure { return false }
        isScrolled = to > 0
        return true
    }
    private fun new(action: CollectionAction.NewPage, state: CollectionState, hand: Hand): Boolean {
        val sections = when (val body = state.body) {
            is CollectionBody.List -> body.sections
            is CollectionBody.Table -> body.sections
            else -> emptyList()
        }
        action.section?.let { section -> return hand.tapNamed("New page in ${sections.first { it.id == section }.label}") }
        val template = action.template ?: return hand.tapNamed("New page in this collection")
        val name = state.templates.firstOrNull { it.id == template }?.name ?: return false
        hand.find(named("New page in this collection")).performTouchInput { longClick() }
        return hand.appears(named(name)) && hand.tapNamed(name)
    }

    override fun performed(effect: CollectionEffect, state: CollectionState, hand: Hand) = when (effect) {
        is CollectionEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        is CollectionEffect.EditValue -> hand.shows("A property", isSheet = true)
        CollectionEffect.ShowViews -> hand.shows("Views", isSheet = true)
        is CollectionEffect.ShowOptions -> hand.shows("View options", isSheet = true)
        is CollectionEffect.ChooseColumn -> hand.shows("Move a card", isSheet = true)
        is CollectionEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        is CollectionEffect.Haptic, is CollectionEffect.PreparePage, is CollectionEffect.ScrollToPeriod, CollectionEffect.Unknown -> Unit
    }

    override fun differences(state: CollectionState, seen: Tree) {
        if (state.phase != CollectionScreenPhase.Ready) {
            seen.want(seen.all.none { it.id.startsWith("row:") }) { "pages are shown while the collection is ${state.phase}" }
            return state.message?.let { seen.says("message", it) } ?: Unit
        }
        if (!isScrolled) {
            val view = state.views.firstOrNull { it.id == state.view }
            seen.says("view", "View: ${view?.name}")
            seen.want(seen.byId["view"]?.isEnabled == state.views.size > 1) { "whether views can be chosen" }
            seen.want(seen.byId["options"]?.value == state.narrowing.joinToString()) { "narrowing: ${seen.byId["options"]?.value}" }
            seen.want(seen.has("Reset the view") == state.edited) { "whether it can be reset" }
            seen.want(seen.has("Save for everyone") == state.canSave) { "whether it can be saved" }
        }
        seen.want(seen.has("New page in this collection") == state.canAdd) { "whether a page can be made" }
        when (val body = state.body) {
            is CollectionBody.List -> {
                said(body.phase, body.message, seen)
                order(body.grouped, body.sections, body.rows.map { it.position to it.id }, body.canAddToSection, seen)
                rows(body.rows, body.check, state, seen)
            }
            is CollectionBody.Table -> {
                said(body.phase, body.message, seen)
                // Read for a place that no finger has scrolled to.
                if ((body.rows.firstOrNull()?.position ?: 0) > 20) return
                order(body.grouped, body.sections, body.rows.map { it.position to it.id }, body.canAddToSection, seen)
                table(body, state, seen)
            }
            else -> Unit
        }
    }

    private fun said(phase: CollectionPhase, message: String?, seen: Tree) {
        if (!isScrolled) seen.says("message", message)
        seen.want(!(seen.has("Loading") && phase != CollectionPhase.Loading)) { "it says it loads ($phase)" }
    }
    private fun order(isGrouped: Boolean, sections: List<CollectionSection>, rows: List<Pair<Int, String>>, canAdd: Boolean, seen: Tree) {
        val wanted = if (!isGrouped) rows.map { "row:${it.second}" } else sections.flatMap { section ->
            listOf("section:${section.id}") + rows.filter { !section.collapsed && it.first >= section.start && it.first < section.start + section.count }.map { "row:${it.second}" }
        }
        seen.piece(wanted, "section:", "row:")
        for (section in sections) {
            val head = seen.byId["section:${section.id}"] ?: continue
            seen.want(head.label == "${section.label}, ${section.count}" && head.value == if (section.collapsed) "collapsed" else "expanded") { "section: ${head.label} ${head.value}" }
            seen.want(seen.has("New page in ${section.label}") == canAdd) { "whether ${section.label} takes a page" }
        }
    }
    private fun menu(id: String, menu: String?, state: CollectionState, seen: Tree) {
        val offered = state.menus.firstOrNull { it.id == menu }?.actions.orEmpty().map { it.title }
        seen.want(seen.byId["row:$id"]?.actions == offered) { "$id offers ${seen.byId["row:$id"]?.actions}, want $offered" }
    }
    private fun rows(rows: List<CollectionRow>, check: CollectionCheck?, state: CollectionState, seen: Tree) {
        for (row in rows) {
            if ("row:${row.id}" !in seen.byId) continue
            seen.says("row:${row.id}", (listOf(row.title) + row.values.map { it.text }).joinToString())
            menu(row.id, row.menu, state, seen)
            val box = seen.byId["check:${row.id}"]
            seen.want(box?.label == check?.name && box?.value == check?.let { if (row.checked) "checked" else "not checked" }) { "box of ${row.title}: ${box?.label} ${box?.value}" }
            if (box != null) seen.want(box.isEnabled == state.canAdd) { "whether the box of ${row.title} can be pressed" }
        }
    }
    private fun table(table: CollectionBody.Table, state: CollectionState, seen: Tree) {
        seen.says("column:title", table.titleName)
        seen.want(seen.all.filter { it.id.startsWith("column:") && it.id != "column:title" }.map { it.id } == table.columns.map { "column:${it.id}" }) { "the columns" }
        for (column in table.columns) seen.says(
            "column:${column.id}",
            column.name + when (column.sorted) {
                CollectionDirection.Asc -> ", ascending"
                CollectionDirection.Desc -> ", descending"
                else -> ""
            },
        )
        for (row in table.rows) {
            if ("row:${row.id}" !in seen.byId) continue
            seen.says("row:${row.id}", row.title)
            menu(row.id, row.menu, state, seen)
            for ((column, cell) in table.columns.zip(row.cells)) {
                val box = seen.byId["cell:${row.id}:${column.id}"] ?: continue
                val said = when (column.type) {
                    LydiePropertyType.Checkbox -> if (cell.checked) "checked" else "not checked"
                    LydiePropertyType.Button -> if (cell.busy) "running" else column.button ?: column.name
                    else -> cell.values.joinToString { it.text }.ifEmpty { "empty" }
                }
                seen.want(box.value == said && box.label == "${column.name} of ${row.title}") { "${column.name} of ${row.title}: want $said have ${box.label} ${box.value}" }
                if (column.type == LydiePropertyType.Button) seen.want(box.isEnabled == (column.enabled && !cell.busy)) { "whether ${column.name} can be pressed" }
            }
        }
    }
}
