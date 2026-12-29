import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin { compilerOptions { jvmTarget = JvmTarget.JVM_17 } }

dependencies {
    api(project(":core-host"))
    api(libs.serialization.json)
    testImplementation(libs.junit)
}

val packages = rootDir.resolve("../../packages")
val hermes = rootDir.resolve("build/hermes")

// The engine for each schema and way of drawing tables that a recording asks for, as bytecode.
val engines = tasks.register<Exec>("engines") {
    dependsOn(":core-host:prepareHermes")
    val made = layout.buildDirectory.dir("engines")
    inputs.files(fileTree(packages) { include("plume*/src/**/*.ts", "plume*/test/*.ts", "plume-lydie/native/*.ts", "markdown/src/**/*.ts", "host/src/engine/*.ts") })
    inputs.files(fileTree("js"), rootDir.resolve("hermes.ts"), rootDir.resolve("../../bun.lock"))
    outputs.dir(made)
    commandLine("bun", file("js/bundle.ts").path, hermes.path, made.get().asFile.path)
}

fun JavaForkOptions.withEngines() {
    systemProperty("java.library.path", hermes.resolve("lib").path)
    systemProperty("plume.engines", layout.buildDirectory.dir("engines").get().asFile.path)
    systemProperty("plume.packages", packages.canonicalPath)
}

tasks.test {
    dependsOn(engines)
    inputs.files(engines)
    inputs.files(fileTree(packages) { include("plume/conformance/*.json", "plume-lydie/conformance/*.json", "plume-yjs/test/*.ts") })
    withEngines()
    // js/shared-suite.ts starts this same JVM again.
    systemProperty("plume.classpath", classpath.asPath)
    testLogging.showStandardStreams = true
}

// With -Pplume.rust=<folder of libplume_ffi> beside the engine in Rust (packages/plume-rs), which no app has.
val rust = providers.gradleProperty("plume.rust").orNull
val pages = tasks.register<Exec>("pages") {
    val made = layout.buildDirectory.file("pages.json")
    inputs.file("js/pages.ts")
    outputs.file(made)
    commandLine("bun", file("js/pages.ts").path, made.get().asFile.path)
}
val rustHost = tasks.register<Exec>("rustHost") {
    val java = providers.environmentVariable("JAVA_HOME").get()
    val made = layout.buildDirectory.file("rust/" + System.mapLibraryName("plumerust")).get().asFile
    inputs.file("src/test/c/rust.c")
    outputs.file(made)
    commandLine(
        "cc", "-shared", "-fPIC", "-O2", "-I$java/include", "-I$java/include/darwin", "-I$java/include/linux",
        file("src/test/c/rust.c").path, "-L$rust", "-lplume_ffi", "-Wl,-rpath,$rust", "-o", made.path,
    )
}
tasks.register<JavaExec>("keystroke") {
    dependsOn(engines, pages)
    withEngines()
    classpath = sourceSets.test.get().runtimeClasspath
    mainClass = "co.lydie.plume.KeystrokeKt"
    args(layout.buildDirectory.file("pages.json").get().asFile.path)
    if (rust != null) {
        dependsOn(rustHost)
        args("rust")
        // Hermes or Rust: what it takes in memory instead, alone in its process.
        providers.gradleProperty("plume.memory").orNull?.let { args(it) }
        systemProperty("java.library.path", "${hermes.resolve("lib").path}:${layout.buildDirectory.dir("rust").get().asFile.path}")
    }
}
