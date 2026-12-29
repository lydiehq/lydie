import org.gradle.kotlin.dsl.support.serviceOf

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "co.lydie.ui"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    buildToolsVersion = "37.0.0"
    defaultConfig { minSdk = 28 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    testOptions.unitTests.isIncludeAndroidResources = true
}

// A State is made anew with every patch. Its rows are drawn again only when what they say is another thing.
composeCompiler { stabilityConfigurationFiles.add(layout.projectDirectory.file("stable.conf")) }

dependencies {
    api(project(":contracts"))
    api(project(":core-host"))
    api(project(":plume"))
    implementation(platform(libs.compose.bom))
    api(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.navigation3.ui)
    testImplementation(platform(libs.compose.bom))
    testImplementation(testFixtures(project(":core-host")))
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.compose.test)
    debugImplementation(platform(libs.compose.bom))
    debugImplementation(libs.compose.test.manifest)
}

// Robolectric would fetch Android by itself, past the list of checksums.
val androidAll = configurations.create("androidAll") { isTransitive = false }
val sqliteJvm = configurations.create("sqliteJvm") { isTransitive = false }
dependencies {
    androidAll(libs.android.all)
    sqliteJvm(libs.sqlite.bundled.jvm)
}

// The tests have Android's build of the driver, whose library is for Android: the same release's for this computer.
val sqliteLibrary = tasks.register<Copy>("sqliteLibrary") {
    val cpu = if (System.getProperty("os.arch") in listOf("aarch64", "arm64")) "arm64" else "x64"
    val system = if (System.getProperty("os.name").startsWith("Mac")) "osx" else "linux"
    val archives = serviceOf<ArchiveOperations>()
    from(sqliteJvm.elements.map { archives.zipTree(it.single()) }) { include("natives/${system}_$cpu/*") }
    eachFile { path = name }
    includeEmptyDirs = false
    into(layout.buildDirectory.dir("natives"))
}

val repository = rootDir.resolve("../..")
val hermes = rootDir.resolve("build/hermes/lib")
val core = rootDir.resolve("core-host/build")
val natives = layout.buildDirectory.dir("natives")
val pictures = providers.gradleProperty("lydie.pictures").orNull

// How many pages the long list has: `-Plydie.rows=9999`, which takes a minute more.
val rows = providers.gradleProperty("lydie.rows").orNull

// The recordings whose names start so: `-Plydie.only=home`.
val only = providers.gradleProperty("lydie.only").orNull
tasks.withType<Test>().configureEach {
    dependsOn(":core-host:bytecode", sqliteLibrary)
    val android = androidAll.elements
    inputs.files(androidAll)
    jvmArgumentProviders += CommandLineArgumentProvider { listOf("-Drobolectric.dependency.dir=${android.get().single().asFile.parent}") }
    systemProperty("robolectric.offline", "true")
    systemProperty("java.library.path", listOf(hermes.path, natives.get().asFile.path).joinToString(File.pathSeparator))
    systemProperty("lydie.scripts", core.resolve("scripts").path)
    systemProperty("lydie.bytecode", core.resolve("bytecode").path)
    systemProperty("lydie.repository", repository.canonicalPath)
    if (pictures != null) systemProperty("lydie.pictures", pictures)
    if (rows != null) systemProperty("lydie.rows", rows)
    if (only != null) systemProperty("lydie.only", only)
    maxHeapSize = "1536m"
    testLogging.showStandardStreams = true
    outputs.upToDateWhen { false }
}
