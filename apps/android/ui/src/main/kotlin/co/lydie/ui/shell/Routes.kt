package co.lydie.ui.shell

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import co.lydie.ui.R
import co.lydie.ui.parts.Page
import co.lydie.ui.screens.home.HomeScreen
import co.lydie.ui.screens.page.PagePropertiesSheet
import co.lydie.ui.screens.page.PageScreen
import co.lydie.ui.screens.search.SearchScreen
import co.lydie.ui.screens.signin.SignInScreen
import co.lydie.ui.screens.trash.TrashScreen
import co.lydie.ui.screens.workspaces.DiagnosticsSheet
import co.lydie.ui.screens.workspaces.WorkspacesScreen

// Every place there is to go, on the path or as a sheet over it, and what draws it. A new screen changes its own line in
// `View` and nothing else of the shell.
sealed interface Route {
    // What the tests call it: in a recording, where nothing answers another screen, a placeholder stands there.
    val place: String

    data object Home : Route { override val place = "Home" }
    data class Page(val id: String, val isNew: Boolean) : Route { override val place = "page:$id" }
    data object Inbox : Route { override val place = "Inbox" }
    data object Trash : Route { override val place = "Trash" }

    data object Search : Route { override val place = "Search" }

    data object Workspaces : Route { override val place = "Workspaces" }
    data class Diagnostics(val lines: List<String>) : Route { override val place = "Diagnostics" }
    data object SignIn : Route { override val place = "Sign in" }
    data object DeleteAccount : Route { override val place = "Delete account" }
    data object Captures : Route { override val place = "Shared to Lydie" }
    data class MovePage(val id: String) : Route { override val place = "Move" }
    data class PageProperties(val id: String) : Route { override val place = "Properties" }
    data class EditProperty(val page: String, val property: String) : Route { override val place = "A property" }
}

@Composable
fun View(route: Route) = when (route) {
    Route.Home -> HomeScreen()
    Route.Trash -> TrashScreen()
    Route.SignIn -> SignInScreen()
    Route.Search -> SearchScreen()
    is Route.Page -> PageScreen(route.id, route.isNew)
    Route.Workspaces -> WorkspacesScreen()
    is Route.Diagnostics -> DiagnosticsSheet(route.lines)
    is Route.PageProperties -> PagePropertiesSheet(route.id)
    Route.Inbox -> Page("Inbox") { Unbuilt("Inbox", Modifier.padding(it)) }
    Route.DeleteAccount, Route.Captures, is Route.MovePage, is Route.EditProperty -> Unbuilt(route.place)
}

@Composable
fun Unbuilt(name: String, modifier: Modifier = Modifier) = Column(
    modifier.fillMaxWidth().padding(32.dp).testTag("unbuilt:$name"),
    Arrangement.spacedBy(8.dp),
    Alignment.CenterHorizontally,
) {
    Icon(painterResource(R.drawable.construction), null)
    Text(name, style = MaterialTheme.typography.titleMedium)
    Text("Not built yet", color = MaterialTheme.colorScheme.onSurfaceVariant)
}
