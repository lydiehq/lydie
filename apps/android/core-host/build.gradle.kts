import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    `java-test-fixtures`
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin { compilerOptions { jvmTarget = JvmTarget.JVM_17 } }

dependencies {
    api(libs.coroutines.core)
    implementation(libs.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.sqlite.bundled)
    testFixturesApi(libs.coroutines.core)
    testImplementation(libs.junit)
}

val repository = rootDir.resolve("../..")

// The scripts of the iPhone app, which name nothing of Apple's.
val scripts = tasks.register<Exec>("scripts") {
    val made = layout.buildDirectory.dir("scripts")
    inputs.files(fileTree(repository.resolve("packages")) {
        include("*/src/**/*.ts", "*/package.json", "runtime/conformance/**/*.ts", "store/test/*.ts", "host/test/speed/*.ts")
    })
    inputs.files(fileTree(repository.resolve("scripts")) { include("screens/**/*.ts", "seed/**/*.ts") })
    inputs.files(fileTree(repository.resolve("apps/ios/js")), repository.resolve("apps/ios/bundle.ts"), repository.resolve("bun.lock"))
    outputs.dir(made)
    commandLine("bun", repository.resolve("apps/ios/bundle.ts").path, made.get().asFile.path)
}

val hermes = rootDir.resolve("build/hermes")
val prepareHermes = tasks.register<Exec>("prepareHermes") {
    inputs.files(rootDir.resolve("hermes.ts"), "src/main/cpp/hermes.cpp")
    outputs.dir(hermes)
    commandLine("bun", rootDir.resolve("hermes.ts").path, "prepare", hermes.path)
}
val bytecode = tasks.register<Exec>("bytecode") {
    dependsOn(prepareHermes)
    val made = layout.buildDirectory.dir("bytecode")
    inputs.files(scripts, rootDir.resolve("hermes.ts"))
    outputs.dir(made)
    val from = layout.buildDirectory.dir("scripts").get().asFile.path
    commandLine("bun", rootDir.resolve("hermes.ts").path, "compile", hermes.path, from, made.get().asFile.path)
}

fun JavaForkOptions.withCore() {
    fun built(name: String) = layout.buildDirectory.dir(name).get().asFile.path
    systemProperty("java.library.path", hermes.resolve("lib").path)
    systemProperty("lydie.scripts", built("scripts"))
    systemProperty("lydie.bytecode", built("bytecode"))
    systemProperty("lydie.repository", repository.canonicalPath)
}

tasks.test {
    dependsOn(bytecode)
    withCore()
    testLogging.showStandardStreams = true
    // Another server, database and folder each time.
    outputs.upToDateWhen { false }
}

tasks.register<JavaExec>("speed") {
    dependsOn(bytecode)
    withCore()
    classpath = sourceSets.test.get().runtimeClasspath
    mainClass = "co.lydie.core.SpeedKt"
    systemProperty("lydie.speed", layout.buildDirectory.file("speed.json").get().asFile.path)
}
