// swift-tools-version: 6.0
import PackageDescription

// Everything of the app but its bundle: project.yml makes the app and its extensions of this, and
// build.sh the same without Xcode. A folder of `Sources` is a module; what may use what is said here.
let package = Package(
    name: "Lydie",
    platforms: [.iOS(.v18)],
    products: [
        .library(name: "LydieApp", targets: ["LydieApp"]),
        .library(name: "LydieCore", targets: ["LydieCore"]),
    ],
    dependencies: [
        .package(name: "native", path: "../../packages/plume/native"),
        // PowerSync's SQLite extension, a binary of 0.8 MB: the version the store's JavaScript was made for.
        .package(url: "https://github.com/powersync-ja/powersync-sqlite-core-swift", exact: "0.5.4"),
    ],
    targets: [
        // SQLite as the core needs it: extensions and full-text search, which the system's lacks. `prepare.ts`
        // puts the amalgamation there.
        .target(
            name: "CSQLite",
            cSettings: [
                .define("SQLITE_ENABLE_FTS5", to: "1"), .define("SQLITE_THREADSAFE", to: "2"), .define("SQLITE_DQS", to: "0"),
                .define("SQLITE_DEFAULT_MEMSTATUS", to: "0"), .define("SQLITE_DEFAULT_WAL_SYNCHRONOUS", to: "1"),
                .define("SQLITE_LIKE_DOESNT_MATCH_BLOBS", to: "1"), .define("SQLITE_MAX_EXPR_DEPTH", to: "0"),
                .define("SQLITE_OMIT_SHARED_CACHE", to: "1"), .define("SQLITE_USE_ALLOCA", to: "1"), .define("HAVE_USLEEP", to: "1"),
                .define("SQLITE_ENABLE_LOCKING_STYLE", to: "0"),
                .unsafeFlags(["-w", "-O2"]),
            ]),
        // The shared core in JavaScriptCore, and what it is given: SQLite, the network, the keychain, files.
        .target(name: "LydieCore", dependencies: ["CSQLite", .product(name: "PowerSyncSQLiteCore", package: "powersync-sqlite-core-swift")], swiftSettings: [.swiftLanguageMode(.v5)]),
        // The screens' State, Actions and Effects, generated from packages/contract.
        .target(name: "LydieContracts", swiftSettings: [.swiftLanguageMode(.v5)]),
        // Rules of the screens that are neither drawing nor the core's: Tests/logic.sh runs their tests on a Mac.
        .target(name: "LydieLogic"),
        .testTarget(name: "LydieLogicTests", dependencies: ["LydieLogic"]),
        .target(
            name: "LydieApp", dependencies: ["LydieCore", "LydieContracts", "LydieLogic", .product(name: "PlumeKit", package: "native")], swiftSettings: [.swiftLanguageMode(.v5)]),
        // For build.sh. Not called Lydie: the Xcode project's scheme is.
        .executableTarget(name: "LydieMain", dependencies: ["LydieApp"], path: "Sources/Lydie", swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
