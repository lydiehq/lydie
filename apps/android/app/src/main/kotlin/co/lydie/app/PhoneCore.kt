package co.lydie.app

import android.content.Context
import android.util.Log
import co.lydie.core.Core
import co.lydie.core.Folders
import co.lydie.core.Hermes
import co.lydie.plume.PlumeHost
import co.lydie.plume.ScriptHost
import java.io.File

// The editor's engine with the schema of the pages it reads, apart from the core.
fun readerEngine(context: Context, isHosted: Boolean): PlumeHost {
    val script = context.assets.open(if (isHosted) "editor-hosted.hbc" else "editor-local.hbc").use { it.readBytes() }
    return ScriptHost(Hermes(), script, if (isHosted) "PlumeHosted" else "Plume")
}

// Where ShareActivity leaves what other apps share, for the core.
fun sharedFolder(context: Context) = File(context.filesDir, "Shared").apply { mkdirs() }

// The core with what this system has for it.
fun phoneCore(context: Context): Core {
    // Hermes asks Java for `Intl` through it, and it has to be loaded from Java to know how.
    System.loadLibrary("fbjni")
    fun folder(parent: File, name: String) = File(parent, name).apply { mkdirs() }
    val files = context.filesDir
    val folders = Folders(
        documents = folder(files, "Documents"),
        library = folder(files, "Library"),
        caches = context.cacheDir,
        temporary = folder(context.cacheDir, "tmp"),
        // What other apps share comes to this same app here, which has no extension of its own process.
        shared = sharedFolder(context),
    )
    val scripts = listOf("globals.hbc", "core.hbc").map { name ->
        name to { context.assets.open(name).use { it.readBytes() } }
    }
    val info = context.packageManager.getPackageInfo(context.packageName, 0)
    return Core(
        ::Hermes, scripts, "libpowersync.so", folders, KeystoreSecrets(context), "lydie-android/${info.versionName} (${info.longVersionCode})",
        // Not in what is shipped: an error can quote what a person wrote.
        if (BuildConfig.DEBUG) { level, message -> Log.println(if (level == "error") Log.ERROR else Log.INFO, "Lydie core", message) } else { _, _ -> },
    )
}
