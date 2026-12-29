package co.lydie.ui.screens.page

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.design.Ink
import co.lydie.screens.PageHeadAction
import co.lydie.screens.PageHeadContent
import co.lydie.screens.PageHeadEffect
import co.lydie.screens.PageHeadPhase
import co.lydie.screens.PageHeadState
import co.lydie.ui.R
import co.lydie.ui.parts.Page
import co.lydie.ui.parts.Quiet
import co.lydie.ui.parts.Waiting
import co.lydie.ui.parts.now
import co.lydie.ui.screens.collection.CollectionScreen
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.Route
import co.lydie.ui.shell.ScreenView
import co.lydie.ui.shell.Shell
import kotlinx.serialization.json.JsonPrimitive

val PageHead = Contract("pageHead", PageHeadState.serializer(), PageHeadAction.serializer(), PageHeadEffect.serializer())

// A page: its head, and under it the collection it is, or its text, which is not here yet.
@Composable
fun PageScreen(id: String, isNew: Boolean) {
    val shell = LocalShell.current
    ScreenView(
        PageHead,
        JsonPrimitive(id),
        perform = { effect, _ ->
            when (effect) {
                is PageHeadEffect.EditProperty -> shell.present(Route.EditProperty(effect.page, effect.property))
                is PageHeadEffect.OpenAddress -> shell.open(effect.address, effect.failed)
                is PageHeadEffect.ShowProperties -> shell.present(Route.PageProperties(effect.page))
                is PageHeadEffect.OpenPage -> shell.open(effect.page, effect.isNew)
                is PageHeadEffect.Toast -> shell.say(Shell.Said(effect.style, effect.message, effect.detail, effect.durationMs, effect.key))
                is PageHeadEffect.Haptic -> shell.feel(effect.style)
                // The menu opens where it is pressed.
                is PageHeadEffect.OpenMenu, PageHeadEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        val scroll = rememberScrollState()
        val rows = rememberLazyListState()
        val goneAt = with(LocalDensity.current) { (48.dp + if (state.cover == null) 0.dp else coverHeight).toPx() }
        val isTitleGone by remember(goneAt) { derivedStateOf { scroll.value > goneAt || rows.firstVisibleItemIndex > 0 || rows.firstVisibleItemScrollOffset > goneAt } }
        Page(
            state.title,
            bar = { state.inside?.let { BarTitle(it, state.title.takeIf { isTitleGone }) } },
            actions = {
                if (state.canAddInside && state.content != PageHeadContent.Collection) IconButton(onClick = { dispatch(PageHeadAction.NewPageInside) }) {
                    Icon(painterResource(R.drawable.add), "New page inside")
                }
                if (state.inside != null) PageBarMenu(id)
            },
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()).imePadding()) {
                when (state.phase) {
                    PageHeadPhase.Loading -> Waiting(Modifier.align(Alignment.Center))
                    PageHeadPhase.Ready -> if (state.content == PageHeadContent.Collection) CollectionScreen(id, rows) { PageHeadView(id, isNew, state, dispatch) }
                    else Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(bottom = padding.calculateBottomPadding() + 24.dp)) {
                        PageHeadView(id, isNew, state, dispatch)
                        Quiet("The text of pages is not here yet", Modifier.padding(horizontal = 20.dp))
                    }
                    PageHeadPhase.Gone, PageHeadPhase.Failed, PageHeadPhase.Unknown ->
                        state.message?.let { Quiet(it, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 40.dp).testTag("message"), TextAlign.Center) }
                }
            }
        }
    }
}

// What the page is in, then its title once that has scrolled away.
@Composable
private fun BarTitle(inside: String, title: String?) = Text(
    title ?: inside, Modifier.testTag("bar title").semantics { contentDescription = title ?: "In $inside" },
    if (title == null) Ink.secondary.now else Ink.text.now, maxLines = 1, overflow = TextOverflow.Ellipsis,
    style = if (title == null) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.titleMedium,
)
