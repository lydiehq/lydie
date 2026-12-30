import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

val screens = rootDir.resolve("../../packages/contract")

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions { jvmTarget = JvmTarget.JVM_17 }
    sourceSets.main {
        kotlin.srcDirs(screens.resolve("generated/screens/kotlin"), screens.resolve("src/screens/native"))
    }
}

dependencies {
    api(libs.serialization.json)
    testImplementation(libs.junit)
}

val cases = tasks.register<Exec>("cases") {
    val made = layout.buildDirectory.file("cases.json")
    inputs.file(rootDir.resolve("cases.ts"))
    inputs.dir(screens.resolve("generated/screens/recordings"))
    inputs.dir(screens.resolve("src/screens"))
    outputs.file(made)
    commandLine("bun", rootDir.resolve("cases.ts").path, made.get().asFile.path)
}
tasks.test {
    dependsOn(cases)
    inputs.files(cases)
    systemProperty("lydie.cases", layout.buildDirectory.file("cases.json").get().asFile.path)
    systemProperty("lydie.contracts", screens.resolve("generated/screens/kotlin").path)
    testLogging.showStandardStreams = true
}
