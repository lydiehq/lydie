// swift-tools-version: 6.0
import PackageDescription

// The iOS adapter as a package, for an app that is one. `build.sh` builds the proof around it without this.
let package = Package(
    name: "PlumeKit",
    platforms: [.iOS(.v16)],
    products: [.library(name: "PlumeKit", targets: ["PlumeKit"])],
    targets: [.target(name: "PlumeKit", path: "ios/Sources/PlumeKit", swiftSettings: [.swiftLanguageMode(.v5)])]
)
