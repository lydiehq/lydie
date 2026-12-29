@file:OptIn(ExperimentalTestApi::class)

package co.lydie.ui

import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performTextReplacement
import co.lydie.screens.LydiePropertyEdit
import co.lydie.screens.LydiePropertyLine
import co.lydie.screens.LydiePropertyType
import co.lydie.screens.PageHeadAction
import co.lydie.screens.PageHeadCover
import co.lydie.screens.PageHeadEffect
import co.lydie.screens.PageHeadPhase
import co.lydie.screens.PageHeadState
import co.lydie.screens.PageMenuAction
import co.lydie.screens.PageMenuActionId
import co.lydie.screens.PageMenuEffect
import co.lydie.screens.PageMenuState
import co.lydie.screens.PagePropertiesAction
import co.lydie.screens.PagePropertiesEffect
import co.lydie.screens.PagePropertiesState
import co.lydie.screens.SearchAction
import co.lydie.screens.SearchEffect
import co.lydie.screens.SearchState
import co.lydie.screens.WorkspacesAction
import co.lydie.screens.WorkspacesEffect
import co.lydie.screens.WorkspacesState
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.page.PageBarMenu
import co.lydie.ui.screens.page.PageHead
import co.lydie.ui.screens.page.PageMenuContract
import co.lydie.ui.screens.page.PageProperties
import co.lydie.ui.screens.page.PagePropertiesSheet
import co.lydie.ui.screens.page.PageScreen
import co.lydie.ui.screens.search.Search
import co.lydie.ui.screens.search.SearchScreen
import co.lydie.ui.screens.workspaces.Workspaces
import co.lydie.ui.screens.workspaces.WorkspacesScreen
import co.lydie.ui.shell.Shell
import org.robolectric.Shadows.shadowOf

object WorkspacesReading : Reading<WorkspacesState, WorkspacesAction, WorkspacesEffect>(Workspaces) {
    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { WorkspacesScreen() } }

    override fun perform(action: WorkspacesAction, state: WorkspacesState, hand: Hand) = ifSo(
        when (action) {
            is WorkspacesAction.PickWorkspace -> hand.tap("workspace:${action.workspace ?: "phone"}")
            WorkspacesAction.Retry -> hand.tap("retry")
            WorkspacesAction.Update -> hand.tap("openStore")
            WorkspacesAction.DismissRefused -> hand.tap("dismiss")
            is WorkspacesAction.ShareText -> hand.tap("share:${action.text}")
            is WorkspacesAction.DeleteText -> hand.tap("delete:${action.text}")
            WorkspacesAction.SignIn -> hand.tap("signIn")
            WorkspacesAction.SignOut -> hand.tap("signOut")
            WorkspacesAction.DeleteAccount -> hand.tap("deleteAccount")
            WorkspacesAction.OpenCaptures -> hand.tap("captures")
            is WorkspacesAction.Answer -> hand.answer(action.yes)
            WorkspacesAction.Unknown -> false
        },
    )

    override fun performed(effect: WorkspacesEffect, state: WorkspacesState, hand: Hand) = when (effect) {
        WorkspacesEffect.SignIn -> hand.shows("Sign in", isSheet = true)
        WorkspacesEffect.DeleteAccount -> hand.shows("Delete account", isSheet = true)
        WorkspacesEffect.OpenCaptures -> hand.shows("Shared to Lydie", isSheet = true)
        is WorkspacesEffect.Share -> {
            val shared = shadowOf(hand.rule.activity).nextStartedActivity?.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
            hand.wants(shared?.getStringExtra(Intent.EXTRA_TEXT) == effect.text, "the system's sheet for ${effect.text.length} characters")
        }
        is WorkspacesEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is WorkspacesEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        // Home is under a sheet, which a recording does not have, and it opens no other app.
        WorkspacesEffect.GoHome, WorkspacesEffect.OpenStore, WorkspacesEffect.Unknown -> Unit
    }

    override fun differences(state: WorkspacesState, seen: Tree) {
        seen.piece(state.workspaces.map { "workspace:${it.id ?: "phone"}" }, "workspace:")
        for (entry in state.workspaces) {
            val row = seen.byId["workspace:${entry.id ?: "phone"}"] ?: continue
            val label = listOfNotNull(entry.name, entry.detail).joinToString()
            seen.want(row.label == label && row.isSelected == entry.selected) { "workspace: want $label ${entry.selected} have ${row.label} ${row.isSelected}" }
        }
        for ((id, text) in listOf(
            "heading" to state.heading, "message" to state.message, "retry" to state.retry, "update" to state.update?.text, "openStore" to state.update?.button,
            "sync" to state.sync, "dismiss" to state.refused?.button, "account" to state.account, "signIn" to state.signIn,
            "signOut" to "Sign out".takeIf { state.canSignOut }, "deleteAccount" to "Delete account…".takeIf { state.canDelete },
            "loading" to "Loading".takeIf { state.loading }, "sharing" to state.sharing, "captures" to state.waiting,
            "diagnostics" to "Diagnostics".takeIf { state.diagnostics.isNotEmpty() },
        )) seen.says(id, text)
        val reasons = state.refused?.reasons.orEmpty()
        seen.piece(reasons.indices.map { "refused:$it" }, "refused:")
        reasons.forEachIndexed { at, reason -> seen.says("refused:$at", reason) }
        seen.piece(state.kept.map { "kept:${it.id}" }, "kept:")
        for (kept in state.kept) seen.says("kept:${kept.id}", kept.text)
        for (id in listOf("signOut", "deleteAccount")) seen.byId[id]?.let { seen.want(it.isEnabled != state.signingOut) { "whether $id can be pressed" } }
    }
}

object SearchReading : Reading<SearchState, SearchAction, SearchEffect>(Search) {
    @Composable override fun Screen(shell: Shell) = SearchScreen()

    override fun perform(action: SearchAction, state: SearchState, hand: Hand) = when (action) {
        is SearchAction.Search -> ifSo(hand.type(action.text, "search field"))
        is SearchAction.OpenPage -> ifSo(hand.tap("hit:${action.page}"))
        SearchAction.Retry -> ifSo(state.retry?.let(hand::tapNamed) == true)
        SearchAction.CreatePage -> ifSo(state.create?.let(hand::tapNamed) == true)
        is SearchAction.PressPage -> hand.press("hit:${action.page}")
        SearchAction.Unknown -> null
    }

    override fun performed(effect: SearchEffect, state: SearchState, hand: Hand) = when (effect) {
        is SearchEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        is SearchEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        is SearchEffect.Haptic, is SearchEffect.PreparePage, SearchEffect.Unknown -> Unit
    }

    override fun differences(state: SearchState, seen: Tree) {
        seen.want(seen.byId["search field"]?.value?.trim() == state.text.trim()) { "the field: want ${state.text} have ${seen.byId["search field"]?.value}" }
        seen.says("heading", state.heading)
        seen.says("message", state.message)
        for (button in listOfNotNull(state.retry, state.create)) seen.want(seen.has(button)) { "the button $button" }
        seen.piece(state.hits.map { "hit:${it.id}" }, "hit:")
        for (hit in state.hits) {
            val row = seen.byId["hit:${hit.id}"] ?: continue
            val label = listOfNotNull(hit.title, hit.where).joinToString()
            seen.want(row.label == label) { "hit: want $label have ${row.label}" }
            val offered = state.menus.firstOrNull { it.id == hit.menu }?.actions.orEmpty().map { it.title }
            seen.want(row.actions == offered) { "${hit.title} offers ${row.actions}, want $offered" }
        }
    }
}

private fun press(id: String, lines: List<LydiePropertyLine>, hand: Hand): Boolean {
    val line = lines.firstOrNull { it.id == id } ?: return false
    val isPressed = line.edit in listOf(LydiePropertyEdit.Toggle, LydiePropertyEdit.Run, LydiePropertyEdit.Open)
    return isPressed && line.enabled && !line.busy && hand.tap("property:$id")
}
private fun write(id: String, text: String, lines: List<LydiePropertyLine>, hand: Hand): Boolean {
    val line = lines.firstOrNull { it.id == id }
    // Of several lines, a field has no key that ends it.
    if (line?.edit != LydiePropertyEdit.Type || line.type == LydiePropertyType.Text || !hand.tap("property:$id")) return false
    hand.find("property:$id").performTextReplacement(text)
    hand.find("property:$id").performImeAction()
    return true
}
private fun compare(lines: List<LydiePropertyLine>, seen: Tree) {
    seen.piece(lines.map { "property:${it.id}" }, "property:")
    for (line in lines) {
        val row = seen.byId["property:${line.id}"] ?: continue
        val words = line.values.joinToString { it.text }
        val (label, value) = when (line.edit) {
            LydiePropertyEdit.Toggle -> line.name to if (line.checked) "checked" else "not checked"
            LydiePropertyEdit.Run -> (line.button ?: line.name) to if (line.busy) "running" else ""
            LydiePropertyEdit.Type -> line.name to words
            else -> "${line.name}: ${words.ifEmpty { "Empty" }}" to ""
        }
        seen.want(row.label == label && row.value == value) { "${line.name}: want $label $value have ${row.label} ${row.value}" }
        seen.want(("open:${line.id}" in seen.byId) == line.link) { "whether ${line.name} is an address" }
    }
}

class PageHeadReading(private val page: String) : Reading<PageHeadState, PageHeadAction, PageHeadEffect>(PageHead) {
    @Composable override fun Screen(shell: Shell) = PageScreen(page, isNew = false)

    override fun perform(action: PageHeadAction, state: PageHeadState, hand: Hand) = ifSo(
        when (action) {
            // A keyboard's Enter ends a title.
            is PageHeadAction.TypeTitle -> state.canEdit && '\n' !in action.text && hand.type(action.text, "title")
            PageHeadAction.LeaveTitle -> hand.isFocused("title") && hand.end("title")
            is PageHeadAction.PressProperty -> press(action.property, state.properties, hand)
            is PageHeadAction.WriteProperty -> write(action.property, action.text, state.properties, hand)
            is PageHeadAction.OpenAddress -> hand.tap("open:${action.property}")
            PageHeadAction.ShowProperties -> hand.tap("more properties")
            PageHeadAction.NewPageInside -> state.canAddInside && hand.tapNamed("New page inside")
            // The menu opens in place.
            PageHeadAction.OpenMenu, PageHeadAction.Unknown -> false
        },
    )

    override fun performed(effect: PageHeadEffect, state: PageHeadState, hand: Hand) = when (effect) {
        is PageHeadEffect.EditProperty -> hand.shows("A property", isSheet = true)
        is PageHeadEffect.ShowProperties -> hand.shows("Properties", isSheet = true)
        is PageHeadEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        is PageHeadEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        is PageHeadEffect.OpenAddress, is PageHeadEffect.OpenMenu, is PageHeadEffect.Haptic, PageHeadEffect.Unknown -> Unit
    }

    override fun differences(state: PageHeadState, seen: Tree) {
        if (state.phase != PageHeadPhase.Ready) {
            seen.want("title" !in seen.byId) { "a title while there is none" }
            return seen.says("message", state.message)
        }
        val title = seen.byId["title"]
        if (state.canEdit) seen.want(title?.value == state.titleText) { "title: want ${state.titleText} have ${title?.value}" }
        else seen.want(title?.label == state.title) { "title: want ${state.title} have ${title?.label}" }
        seen.want(("icon" in seen.byId) == (state.icon != null)) { "whether there is an icon" }
        val cover = when (val cover = state.cover) {
            is PageHeadCover.Fill -> cover.fill
            is PageHeadCover.Image -> cover.image
            PageHeadCover.Unknown, null -> null
        }
        seen.want(seen.byId["cover"]?.value == cover) { "cover: want $cover have ${seen.byId["cover"]?.value}" }
        seen.want(seen.has("New page inside") == state.canAddInside) { "whether a page can be made inside" }
        state.inside?.let { seen.want(seen.byId["bar title"]?.label == "In $it") { "what it is in: $it" } }
        seen.says("more properties", state.more)
        compare(state.properties, seen)
    }
}

class PagePropertiesReading(private val page: String) : Reading<PagePropertiesState, PagePropertiesAction, PagePropertiesEffect>(PageProperties) {
    @Composable override fun Screen(shell: Shell) = Page("") { Box(Modifier.padding(it)) { PagePropertiesSheet(page) } }

    override fun perform(action: PagePropertiesAction, state: PagePropertiesState, hand: Hand) = ifSo(
        when (action) {
            is PagePropertiesAction.PressProperty -> press(action.property, state.properties, hand)
            is PagePropertiesAction.WriteProperty -> write(action.property, action.text, state.properties, hand)
            is PagePropertiesAction.OpenAddress -> hand.tap("open:${action.property}")
            PagePropertiesAction.Unknown -> false
        },
    )
    override fun performed(effect: PagePropertiesEffect, state: PagePropertiesState, hand: Hand) = when (effect) {
        is PagePropertiesEffect.EditProperty -> hand.shows("A property", isSheet = true)
        is PagePropertiesEffect.Toast -> hand.showsToast(effect.message, effect.detail, null)
        is PagePropertiesEffect.OpenAddress, PagePropertiesEffect.Unknown -> Unit
    }
    override fun differences(state: PagePropertiesState, seen: Tree) {
        seen.says("message", state.message)
        compare(state.properties, seen)
    }
}

class PageMenuReading(private val page: String) : Reading<PageMenuState, PageMenuAction, PageMenuEffect>(PageMenuContract) {
    @Composable override fun Screen(shell: Shell) = Page("The page", actions = { PageBarMenu(page) }) {}

    override fun perform(action: PageMenuAction, state: PageMenuState, hand: Hand) = ifSo(
        when (action) {
            // The page is open: its menu does not offer that.
            is PageMenuAction.Choose -> action.action != PageMenuActionId.Open && choose(state.actions.firstOrNull { it.id == action.action }?.title, hand)
            is PageMenuAction.GoUp -> choose(state.above.firstOrNull { it.id == action.page }?.title, hand)
            is PageMenuAction.Answer -> hand.answer(action.yes)
            PageMenuAction.Undo, is PageMenuAction.UndoStep -> hand.has(named("Undo")) && hand.tapNamed("Undo")
            is PageMenuAction.Rename, PageMenuAction.Unknown -> false
        },
    )
    private fun choose(title: String?, hand: Hand): Boolean = title != null && hand.tap("page menu") && hand.appears(named(title)) && hand.tapNamed(title)

    override fun performed(effect: PageMenuEffect, state: PageMenuState, hand: Hand) = when (effect) {
        is PageMenuEffect.OpenPage -> hand.shows("page:${effect.page}", isSheet = false)
        is PageMenuEffect.GoUp -> hand.shows("page:${effect.page}", isSheet = false)
        is PageMenuEffect.MovePage -> hand.shows("Move", isSheet = true)
        is PageMenuEffect.AskName -> {
            hand.wants(hand.appears("name"), "the field for a name")
            val text = hand.tree().byId["name"]?.value
            if (text != effect.title) hand.note("the field starts with $text")
            hand.wants(hand.tapNamed("Cancel"), "Cancel")
        }
        is PageMenuEffect.Copy -> {
            val copied = hand.rule.activity.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text
            hand.wants(copied == effect.text, "${effect.text}, but $copied,")
        }
        is PageMenuEffect.Trashed -> hand.showsToast(effect.message, null, effect.undo)
        is PageMenuEffect.Confirm -> hand.showsQuestion(effect.message, effect.detail, effect.confirm)
        is PageMenuEffect.Toast -> hand.showsToast(effect.message, effect.detail, effect.undo?.label)
        PageMenuEffect.Done, is PageMenuEffect.Haptic, PageMenuEffect.Unknown -> Unit
    }

    // What it offers shows only while it is open, which `perform` finds.
    override fun differences(state: PageMenuState, seen: Tree) = seen.want(seen.has("The page")) { "the page" }
}
