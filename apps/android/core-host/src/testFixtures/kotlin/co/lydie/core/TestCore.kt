package co.lydie.core

import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.runBlocking

private val repository = File(System.getProperty("lydie.repository"))
private fun folder(property: String) = File(System.getProperty(property))
private val bytecode = folder("lydie.bytecode")
val source = folder("lydie.scripts")

// PowerSync's library for this machine, as the store's own tests load it.
private val extension: String = run {
    val cpu = if (System.getProperty("os.arch") in listOf("aarch64", "arm64")) "aarch64" else "x64"
    val file = if (System.getProperty("os.name").startsWith("Mac")) "libpowersync_$cpu.macos.dylib" else "libpowersync_$cpu.linux.so"
    File(repository, "node_modules/@powersync/node/lib/$file").path
}

private fun named(script: String, folder: File) = listOf("globals", script).map { name ->
    val file = folder.listFiles()!!.single { it.nameWithoutExtension == name }
    file.name to { file.readBytes() }
}

fun newFolder(): File = Files.createTempDirectory("lydie-android-core").toFile().canonicalFile

fun core(
    script: String,
    root: File = newFolder(),
    secrets: SecretStore = MemorySecrets(),
    // The bytecode the app ships, or the source it is made of.
    scripts: File = bytecode,
    log: Log = { level, message -> if (level == "error") println("core: $message") },
) = Core(::Hermes, named(script, scripts), extension, Folders.inside(root), secrets, "lydie-android/0.0.0 (0)", log)

// One core on a folder of its own, both gone afterwards.
fun <T> withCore(script: String, scripts: File = bytecode, run: suspend (Core, File) -> T): T = runBlocking {
    val root = newFolder()
    val core = core(script, root, scripts = scripts)
    try {
        run(core, root)
    } finally {
        core.stop()
        root.deleteRecursively()
    }
}

// The server of the host's suite (packages/runtime/conformance/host/server.ts), for as long as `run` takes.
fun <T> withSuiteServer(run: (String) -> T): T {
    val server = ProcessBuilder("bun", File(repository, "packages/runtime/conformance/host/server.ts").path)
        .redirectError(ProcessBuilder.Redirect.INHERIT)
        .start()
    try {
        return run(server.inputStream.bufferedReader().readLine() ?: error("The server did not start"))
    } finally {
        server.destroy()
        server.waitFor()
    }
}
