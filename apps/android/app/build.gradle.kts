plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "co.lydie.app"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    buildToolsVersion = "37.0.0"
    ndkVersion = "30.0.16248370"

    defaultConfig {
        applicationId = "co.lydie.app"
        minSdk = 28
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
        // x86_64 is the emulator's.
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        externalNativeBuild.cmake.arguments("-DANDROID_STL=c++_shared", "-DHERMES=${rootDir.resolve("build/hermes")}")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        buildConfig = true
        compose = true
        prefab = true
    }
    externalNativeBuild.cmake {
        path = rootDir.resolve("core-host/src/main/cpp/CMakeLists.txt")
        version = "4.1.2"
    }
    // fbjni has one of its own, older than the NDK's.
    packaging.jniLibs.pickFirsts += "**/libc++_shared.so"
}

// The core's scripts as bytecode, without those of the tests.
abstract class Scripts @Inject constructor(private val run: ExecOperations) : DefaultTask() {
    @get:InputFiles abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val root: DirectoryProperty
    @get:OutputDirectory abstract val made: DirectoryProperty

    @TaskAction
    fun make() {
        val android = root.get().dir("apps/android").asFile
        val scripts = temporaryDir.resolve("source").apply { deleteRecursively() }
        val to = made.get().asFile.apply { deleteRecursively() }
        run.exec { commandLine("bun", android.resolve("../ios/bundle.ts").path, scripts.path, "--shipped") }
        run.exec { commandLine("bun", android.resolve("hermes.ts").path, "compile", android.resolve("build/hermes").path, scripts.path, to.path) }
    }
}

val repository = rootDir.resolve("../..")
val prepareHermes = ":core-host:prepareHermes"
val scripts = tasks.register<Scripts>("scripts") {
    dependsOn(prepareHermes)
    root = repository
    sources.from(
        fileTree(repository.resolve("packages")) { include("*/src/**/*.ts", "*/package.json") },
        fileTree(repository.resolve("scripts/screens")) { include("*.ts") },
        fileTree(repository.resolve("apps/ios/js")),
        repository.resolve("apps/ios/bundle.ts"), repository.resolve("bun.lock"), rootDir.resolve("hermes.ts"),
    )
}
androidComponents.onVariants { it.sources.assets?.addGeneratedSourceDirectory(scripts, Scripts::made) }
tasks.matching { it.name.startsWith("configureCMake") }.configureEach { dependsOn(prepareHermes) }

dependencies {
    implementation(project(":contracts"))
    implementation(project(":core-host"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.foundation)
    implementation(libs.activity.compose)
    implementation(libs.hermes.android)
    runtimeOnly(libs.powersync)
}
