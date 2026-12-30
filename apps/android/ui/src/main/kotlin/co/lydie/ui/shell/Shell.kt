package co.lydie.ui.shell

import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import co.lydie.screens.LydieHapticStyle
import co.lydie.screens.LydieToastStyle
import co.lydie.screens.PageMenuActionId
import co.lydie.screens.RowActionsAction
import co.lydie.ui.parts.Pictures
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

// What screens ask of the phone, done one way: where to go, what to put over it, what to say. A screen's `when` over its
// Effects is all that calls these.
class Shell(val source: ScreenSource) {
    // Something a person has gone to. Its screens are open until it goes, whether they are drawn or not.
    class Place(val id: Int, val route: Route) {
        // How many times it is on the display: a place that has gone still slides away.
        internal var drawn = 0
    }

    class Question(val message: String, val detail: String?, val confirm: String, val isDestructive: Boolean, val answer: (Boolean) -> Unit)
    // Said to be read and closed, over whatever the app shows by then: the workspace it is about may be gone.
    class Notice(val message: String, val detail: String)
    class NameQuestion(val title: String, val answer: (String) -> Unit)

    // `times`: how often the same was said again while it showed.
    class Toast(val id: Int, val times: Int, val said: Said)
    class Said(
        val style: LydieToastStyle,
        val message: String,
        val detail: String? = null,
        val lasts: Int? = null,
        val key: String? = null,
        val button: String? = null,
        val action: () -> Unit = {},
    ) {
        fun isAs(other: Said) = if (key != null) key == other.key
        else message == other.message && detail == other.detail && style == other.style && button == other.button
    }

    // What only a view can do.
    interface Device {
        fun copy(text: String)
        fun feel(style: LydieHapticStyle)
        fun open(address: String): Boolean

        // In the browser, but over this app and as part of it.
        fun openTab(address: String): Boolean

        // What the system lets this app notify of.
        fun openSettings(): Boolean
        fun share(text: String)
    }

    private var lastId = 0
    private fun place(route: Route) = Place(++lastId, route)

    // Home is the first, and stays.
    val path = mutableStateListOf(place(Route.Home))

    // One over the other.
    val sheets = mutableStateListOf<Place>()
    val top get() = sheets.lastOrNull() ?: path.last()
    var question by mutableStateOf<Question?>(null)
        private set
    var nameQuestion by mutableStateOf<NameQuestion?>(null)
        private set
    var notice by mutableStateOf<Notice?>(null)
        private set
    var toast by mutableStateOf<Toast?>(null)
        private set
    var device: Device? = null

    val pictures = Pictures(source)

    // By the name of their contract, and a page's text.
    private val screens = HashMap<Place, HashMap<String, AutoCloseable>>()

    // Of places that are gone, while a question or a toast may still be theirs: its Undo is answered.
    // Nor before it has left the display: a field writes what was typed as it goes.
    private val closing = mutableMapOf<Place, Collection<AutoCloseable>>()

    // What was chosen from a row, whichever list shows it: one screen for all of them, open from the first choice until
    // the workspace closes. The row, its list and its sheet can go; a question about it, or its Undo, is still answered.
    private var rowActions: Opened<*, RowActionsAction, *>? = null

    fun open(page: String, isNew: Boolean = false) = go(Route.Page(page, isNew))
    fun go(route: Route) {
        closeSheets()
        path += place(route)
    }
    fun goBack() {
        if (path.size > 1) leave(path.removeAt(path.lastIndex))
    }
    // Back to a page that is open below, else to it from here.
    fun goUp(page: String) {
        closeSheets()
        val at = path.indexOfLast { (it.route as? Route.Page)?.id == page }
        if (at < 0) open(page) else while (path.lastIndex > at) goBack()
    }
    fun goHome() {
        closeSheets()
        while (path.size > 1) goBack()
    }
    // The page is no more, by something that was done here.
    fun close(page: String) {
        if ((path.last().route as? Route.Page)?.id == page) goBack()
    }
    fun present(route: Route) {
        sheets += place(route)
    }
    // The one that asks for it, and what is over it.
    fun dismiss(sheet: Place) {
        val at = sheets.indexOf(sheet)
        if (at >= 0) while (sheets.size > at) leave(sheets.removeAt(sheets.lastIndex))
    }
    fun closeSheets() {
        sheets.firstOrNull()?.let(::dismiss)
    }

    // Another workspace opened: the places, questions and toasts of the one before are over.
    fun startOver() {
        closeSheets()
        question = null
        nameQuestion = null
        toast = null
        path.toList().forEach(::leave)
        path.clear()
        path += place(Route.Home)
        rowActions?.close()
        rowActions = null
    }

    fun choose(action: PageMenuActionId, page: String) = rowScreen().dispatch(RowActionsAction.Choose(page, action))
    internal fun rowScreen(): Opened<*, RowActionsAction, *> = rowActions ?: Opened(RowActions, source, JsonNull).also { screen ->
        screen.perform = { perform(it, screen.dispatch, this) }
        rowActions = screen
    }

    fun ask(message: String, detail: String?, confirm: String, isDestructive: Boolean, answer: (Boolean) -> Unit) {
        // Whoever asked before still waits.
        question?.answer(false)
        question = Question(message, detail, confirm, isDestructive) { yes ->
            question = null
            answer(yes)
            closeWhatIsOver()
        }
    }
    fun notice(message: String, detail: String) {
        notice = Notice(message, detail)
    }
    fun closeNotice() {
        notice = null
    }
    fun askName(title: String, answer: (String) -> Unit) {
        nameQuestion = NameQuestion(title, answer)
    }
    // Null: it was put away.
    fun name(title: String?) {
        val asked = nameQuestion
        nameQuestion = null
        if (title != null) asked?.answer(title)
    }

    fun say(said: Said) {
        val shown = toast
        toast = if (shown != null && shown.said.isAs(said)) Toast(shown.id, shown.times + 1, said) else Toast(++lastId, 0, said)
    }
    fun hide(gone: Toast) {
        if (toast?.id == gone.id) toast = null
        closeWhatIsOver()
    }

    fun feel(style: LydieHapticStyle) {
        device?.feel(style)
    }
    fun copy(text: String, copied: String) {
        device?.copy(text)
        // From Android 13 the system says it itself.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) say(Said(LydieToastStyle.Success, copied))
    }
    fun open(address: String, failed: String) {
        // A recording ends in this app.
        if (!source.isRecording && device?.open(address) != true) say(Said(LydieToastStyle.Error, failed))
    }

    fun openSettings(failed: String) {
        if (!source.isRecording && device?.openSettings() != true) say(Said(LydieToastStyle.Error, failed))
    }
    fun share(text: String) {
        device?.share(text)
    }

    @Suppress("UNCHECKED_CAST")
    fun <State : Any, Action : Any, Effect : Any> opened(place: Place, contract: Contract<State, Action, Effect>, open: JsonElement) =
        screens.getOrPut(place) { HashMap() }.getOrPut(contract.name) { Opened(contract, source, open) } as Opened<State, Action, Effect>

    fun text(place: Place, page: String): PageText? {
        val open = screens.getOrPut(place) { HashMap() }
        return open["text"] as PageText? ?: source.openText(page)?.also { open["text"] = it }
    }
    fun follow(text: PageText, type: String, attrs: JsonObject) = text.follow(type, attrs) { goes ->
        val (url, page) = goes?.url to goes?.id
        if (url != null) open(url, failed = "Could not open the link")
        else if (page != null) open(page)
        else say(Said(LydieToastStyle.Info, "This link leads to no page"))
    }

    private fun leave(place: Place) {
        closing[place] = screens.remove(place)?.values.orEmpty()
        closeWhatIsOver()
    }
    internal fun comes(place: Place) {
        place.drawn++
    }
    internal fun goes(place: Place) {
        place.drawn--
        closeWhatIsOver()
    }
    private fun closeWhatIsOver() {
        if (toast != null || question != null) return
        for (place in closing.keys.filter { it.drawn == 0 }) closing.remove(place)?.forEach { it.close() }
    }
}

val LocalShell = staticCompositionLocalOf<Shell> { error("No shell") }
val LocalPlace = staticCompositionLocalOf<Shell.Place> { error("Not in a place of the shell") }
