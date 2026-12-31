package co.lydie.ui.parts

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MediumTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarDefaults
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.lydie.screens.LydieToastStyle
import co.lydie.ui.R
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import kotlinx.coroutines.delay

// The button that floats over a page, from what stands inside it: there it makes room for a toast.
private val LocalFloating = compositionLocalOf<MutableState<(@Composable () -> Unit)?>?> { null }

@Composable
fun Floating(button: @Composable () -> Unit) {
    val slot = LocalFloating.current ?: return
    val now by rememberUpdatedState(button)
    DisposableEffect(slot) {
        slot.value = { now() }
        onDispose { slot.value = null }
    }
}

// A place on the path: its bar, with the way back to the one before, and the toast at its foot.
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Page(
    title: String,
    isLarge: Boolean = false,
    // In place of the title in the bar.
    bar: (@Composable () -> Unit)? = null,
    leading: @Composable () -> Unit = { BackButton() },
    actions: @Composable RowScope.() -> Unit = {},
    floating: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    val scrolling = if (isLarge) TopAppBarDefaults.exitUntilCollapsedScrollBehavior() else TopAppBarDefaults.pinnedScrollBehavior()
    val inside = remember { mutableStateOf<(@Composable () -> Unit)?>(null) }
    Scaffold(
        Modifier.nestedScroll(scrolling.nestedScrollConnection),
        topBar = {
            // The large title right under the buttons, as the iPhone's, and beside them once the page is scrolled.
            if (isLarge) MediumTopAppBar(
                { Text(title, Modifier.padding(start = 4.dp), fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                navigationIcon = leading, actions = actions, expandedHeight = 104.dp, scrollBehavior = scrolling,
            ) else TopAppBar(bar ?: { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) }, navigationIcon = leading, actions = actions, scrollBehavior = scrolling)
        },
        snackbarHost = { ToastHost() },
        floatingActionButton = { inside.value?.invoke() ?: floating() },
        content = { CompositionLocalProvider(LocalFloating provides inside) { content(it) } },
    )
}

@Composable
fun BackButton() {
    val shell = LocalShell.current
    if (shell.path.size > 1) IconButton(onClick = shell::goBack) { Icon(painterResource(R.drawable.arrow_back), "Back") }
}

private const val PLAIN_MS = 4000L

// Longer where there is something to decide.
private const val LONG_MS = 6000L

// What was just done, or could not be, in the place that is on top.
@Composable
fun ToastHost(modifier: Modifier = Modifier) {
    val shell = LocalShell.current
    val toast = shell.toast ?: return
    if (shell.top !== LocalPlace.current) return
    val said = toast.said
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(toast) {
        val ms = said.lasts?.toLong() ?: if (said.style == LydieToastStyle.Error || said.button != null) LONG_MS else PLAIN_MS
        delay(accessibility?.calculateRecommendedTimeoutMillis(ms, containsText = true, containsControls = said.button != null) ?: ms)
        shell.hide(toast)
    }
    key(toast.id) {
        SwipeToDismissBox(rememberSwipeToDismissBoxState(), backgroundContent = {}, modifier.semantics { liveRegion = LiveRegionMode.Polite }, onDismiss = { shell.hide(toast) }) {
            Snackbar(
                Modifier.padding(12.dp).animateContentSize(),
                action = said.button?.let { button ->
                    {
                        TextButton(
                            onClick = {
                                // First: with its toast the screen that offered it can close.
                                said.action()
                                shell.hide(toast)
                            },
                        ) { Text(button, color = SnackbarDefaults.actionColor) }
                    }
                },
            ) {
                Row(Modifier.testTag("toast").semantics(mergeDescendants = true) {}, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    if (said.style == LydieToastStyle.Error) Icon(painterResource(R.drawable.error), null, Modifier.size(20.dp))
                    Column {
                        Text(said.message)
                        said.detail?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                    }
                }
            }
        }
    }
}

// Once it takes a while: a shorter wait would flicker.
@Composable
fun Waiting(modifier: Modifier = Modifier) {
    var isLate by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(150)
        isLate = true
    }
    if (isLate) CircularProgressIndicator(modifier.semantics { contentDescription = "Loading" })
}
