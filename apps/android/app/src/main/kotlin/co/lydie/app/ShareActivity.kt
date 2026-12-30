package co.lydie.app

import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.lifecycle.ViewModel
import co.lydie.ui.parts.LydieTheme
import co.lydie.ui.share.ShareSheet
import co.lydie.ui.share.Sharing
import co.lydie.ui.share.read

// What other apps share comes here, over them, as the iPhone's share extension.
class ShareActivity : ComponentActivity() {
    // It outlives a turn of the phone.
    class Held : ViewModel() {
        var sharing: Sharing? = null
    }
    private val held by viewModels<Held>()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val (given, resolver) = intent to applicationContext.contentResolver
        val sharing = held.sharing ?: Sharing(sharedFolder(applicationContext)) { read(given, resolver, it) }.also { held.sharing = it }
        setContent {
            LydieTheme {
                ShareSheet(sharing) { isSaved ->
                    if (isSaved) Toast.makeText(this, "Saved to Lydie", Toast.LENGTH_SHORT).show()
                    finish()
                }
            }
        }
    }
}
