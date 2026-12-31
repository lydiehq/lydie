import XCTest

// What a page offers from its own menu, in the app itself on a real database.
@MainActor
final class OpenPageTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    private var undo: XCUIElement { app.buttons["Undo"].firstMatch }

    override func setUp() async throws {
        continueAfterFailure = false
        app.launchArguments = ["-page", NSTemporaryDirectory() + "open-\(UUID().uuidString)"]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
        XCTAssert(app.textViews["text"].waitForExistence(timeout: 30), "a page opens")
    }
    override func tearDown() async throws { app.terminate() }

    private func row(_ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'page:' AND label == %@", title)).firstMatch
    }
    private func choose(_ action: String) {
        app.buttons["page menu"].tap()
        let button = app.buttons[action].firstMatch
        XCTAssert(button.waitForExistence(timeout: 5), "the menu offers \(action)")
        button.tap()
    }

    func testTrashingAPageGoesBackToWhereItWasOpened() {
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssert(row("Packing").waitForExistence(timeout: 10))
        row("Packing").tap()
        XCTAssert(app.textViews["text"].waitForExistence(timeout: 5))
        choose("Move to trash")
        // It has something written in it, so it is asked for.
        let yes = app.alerts.buttons["Move to trash"]
        XCTAssert(yes.waitForExistence(timeout: 5), "the question")
        yes.tap()
        XCTAssert(row("Trip").waitForExistence(timeout: 5), "Home again")
        XCTAssertFalse(app.textViews["text"].exists)
        XCTAssertFalse(row("Packing").exists)
        XCTAssert(app.staticTexts["Moved “Packing” to trash"].exists, "it says which")
        undo.tap()
        XCTAssert(row("Packing").waitForExistence(timeout: 5))
    }

    func testTrashingAPageInAPageGoesBackToThatPage() {
        let text = app.textViews.matching(NSPredicate(format: "value CONTAINS 'Last line'")).firstMatch
        XCTAssert(text.waitForExistence(timeout: 5))
        choose("New page inside")
        XCTAssert(text.waitForNonExistence(timeout: 5))
        choose("Move to trash")
        XCTAssert(text.waitForExistence(timeout: 5), "Trip again")
        XCTAssert(undo.exists)
    }
}
