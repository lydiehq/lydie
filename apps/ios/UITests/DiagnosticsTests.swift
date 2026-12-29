import XCTest

// What went wrong with sync before this start, found and copied as a person would for someone who helps.
@MainActor
final class DiagnosticsTests: XCTestCase {
    func testTheErrorsOfSyncAreCopied() {
        let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
        app.launchArguments = ["-pictures", "diagnostics"]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
        let row = app.buttons["diagnostics"]
        XCTAssert(row.waitForExistence(timeout: 30), "Workspaces has a row for them")
        row.tap()
        let line = app.staticTexts["diagnostic:0"]
        XCTAssert(line.waitForExistence(timeout: 5))
        XCTAssertEqual(line.label, "2026-12-28 21:58:03  download  401 PSYNC_S2103  2 waiting")
        app.buttons["copy diagnostics"].tap()
        XCTAssert(app.descendants(matching: .any)["toast"].waitForExistence(timeout: 5), "it says that it is copied")
        XCTAssert(app.descendants(matching: .any)["toast"].label.contains("Copied"))
    }
}
