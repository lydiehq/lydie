package co.lydie.ui.screens.views

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import co.lydie.screens.CollectionViewsAction
import co.lydie.screens.CollectionViewsEffect
import co.lydie.screens.CollectionViewsState
import co.lydie.ui.parts.Message
import co.lydie.ui.parts.PickRow
import co.lydie.ui.screens.collection.icon
import co.lydie.ui.screens.move.SheetTitle
import co.lydie.ui.shell.Contract
import co.lydie.ui.shell.LocalPlace
import co.lydie.ui.shell.LocalShell
import co.lydie.ui.shell.ScreenView
import kotlinx.serialization.json.JsonPrimitive

val CollectionViews = Contract("collectionViews", CollectionViewsState.serializer(), CollectionViewsAction.serializer(), CollectionViewsEffect.serializer())

// The views of a collection, to open one.
@Composable
fun CollectionViewsSheet(id: String) {
    val shell = LocalShell.current
    val place = LocalPlace.current
    ScreenView(
        CollectionViews,
        JsonPrimitive(id),
        perform = { effect, _ ->
            when (effect) {
                CollectionViewsEffect.Close -> shell.dismiss(place)
                CollectionViewsEffect.Unknown -> Unit
            }
        },
    ) { state, dispatch ->
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            SheetTitle("Views")
            for (view in state.views) PickRow("view:${view.id}", view.name, view.type.icon, isSelected = view.selected) { dispatch(CollectionViewsAction.PickView(view.id)) }
            state.message?.let { Message(it) }
        }
    }
}
