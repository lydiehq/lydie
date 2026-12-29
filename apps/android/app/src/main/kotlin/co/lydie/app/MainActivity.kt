package co.lydie.app

import android.app.Application
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.Setup

// It holds the core, which outlives every activity.
class LydieApplication : Application() {
    val model by lazy {
        val setup = Setup(BuildConfig.LYDIE_API_URL, BuildConfig.LYDIE_WEB_URL, BuildConfig.VERSION_NAME, system = "Android", isDevelopment = BuildConfig.DEBUG)
        AppModel(phoneCore(this), setup) { isHosted -> readerEngine(this, isHosted) }
    }
}

class MainActivity : ComponentActivity() {
    private val model get() = (application as LydieApplication).model

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { Lydie(model) }
    }

    // The browser comes back with a link, just before the app is in front again.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let(model.webSignIn::returned)
    }

    override fun onResume() {
        super.onResume()
        model.webSignIn.resumed()
    }

    override fun onStart() {
        super.onStart()
        model.enterForeground()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) model.enterBackground()
    }
}
