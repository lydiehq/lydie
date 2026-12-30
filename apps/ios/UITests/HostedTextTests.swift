import XCTest

// The text of a hosted page against a local server on port 4100 (its demo account). What one phone types,
// another that was never there before shows: it went through the relay, the page's shared document and the server.
// Not a part of `verify.sh` without its name: `./verify.sh hostedText`.
@MainActor
final class HostedTextTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    private let title = "Relay \(UUID().uuidString.prefix(8))"
    private var text: XCUIElement { app.textViews["text"] }
    private var words: String { text.value as? String ?? "" }

    private func launch(_ folder: String) {
        app.launchArguments = ["-page", folder, title]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
        XCTAssert(app.descendants(matching: .any)["title"].waitForExistence(timeout: 90), "the page opens")
    }
    private func phone() -> String { NSTemporaryDirectory() + "hosted-\(UUID().uuidString)" }
    private func holds(_ wanted: String, _ seconds: Double = 30) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if words.contains(wanted) { return true } }
        return false
    }
    private func write(_ typed: String) {
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).tap()
        XCTAssert(app.buttons["Bold"].firstMatch.waitForExistence(timeout: 10), "the text takes the caret")
        app.typeText(typed)
        XCTAssert(holds(typed), words)
    }

    func testWhatIsTypedReachesAnotherPhone() {
        continueAfterFailure = false
        let first = phone()
        launch(first)
        write("Typed here")
        // At once: the last letters are asked for as the page slides away.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssert(app.staticTexts[title].firstMatch.waitForExistence(timeout: 10))
        // On this phone it is kept without the server's help, too.
        app.terminate()
        launch(first)
        XCTAssert(holds("Typed here"), words)
        app.terminate()

        launch(phone())
        XCTAssert(holds("Typed here"), "on another phone: \(words)")
        write(" and there")
        app.terminate()
    }
}
