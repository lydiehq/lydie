package co.lydie.ui.shell

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

// Where a provider's sign-in ends, in the web's own words (`SIGN_IN_RETURN` in @lydie/host). Another app can ask for the same
// addresses: what it would catch is worth nothing without the verifier, which stays in the core.
const val SIGN_IN_RETURN = "lydie://auth/callback"

// A sign-in in the browser, over this app. On the main thread.
class WebSignIn {
    private var waiting: CompletableDeferred<String?>? = null

    // The address it came back to; null: closed by the person, or it could not be shown. The server takes a return for ten
    // minutes (PROVIDER_SIGN_IN_TTL_MS): after that waiting is for nothing.
    suspend fun run(address: String, show: (String) -> Boolean): String? = withContext(Dispatchers.Main) {
        waiting?.complete(null)
        val answer = CompletableDeferred<String?>()
        waiting = answer
        if (!show(address)) answer.complete(null)
        try {
            withTimeoutOrNull(600_000) { answer.await() }
        } finally {
            if (waiting === answer) waiting = null
        }
    }

    // A link that opened the app. One that nobody waits for opens nothing.
    fun returned(link: String) {
        if (link.substringBefore('?') == SIGN_IN_RETURN) waiting?.complete(link)
    }

    // The app is in front again, which it is told of after a link.
    fun resumed() {
        waiting?.complete(null)
    }
}
