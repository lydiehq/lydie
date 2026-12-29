package co.lydie.app

import android.app.Application
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import co.lydie.ui.shell.AppModel
import co.lydie.ui.shell.Lydie
import co.lydie.ui.shell.Setup

// It holds the core, which outlives every activity.
class LydieApplication : Application() {
    // This build has no accounts yet: nothing leaves the phone.
    val model by lazy {
        AppModel(phoneCore(this), Setup(apiUrl = null, webUrl = null, version = BuildConfig.VERSION_NAME, system = "Android", isDevelopment = BuildConfig.DEBUG))
    }
}

class MainActivity : ComponentActivity() {
    private val model get() = (application as LydieApplication).model

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent { Lydie(model) }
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
