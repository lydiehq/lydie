#!/bin/sh
# Tests/logic.sh: LydieLogic's tests on this Mac. A package of these two folders alone: `swift test` on the app's
# would build all of it, for a system it is not for.
set -e
ios=$(cd "$(dirname "$0")/.." && pwd)
made=${TMPDIR:-/tmp}/lydie-logic
mkdir -p "$made/Sources" "$made/Tests"
ln -sfn "$ios/Sources/LydieLogic" "$made/Sources/LydieLogic"
ln -sfn "$ios/Tests/LydieLogicTests" "$made/Tests/LydieLogicTests"
cat >"$made/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LydieLogic", platforms: [.macOS(.v14)],
    targets: [.target(name: "LydieLogic"), .testTarget(name: "LydieLogicTests", dependencies: ["LydieLogic"])]
)
SWIFT
"$ios/../../scripts/heavy.sh" swift test --package-path "$made" "$@"
