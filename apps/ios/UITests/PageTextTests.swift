import XCTest

// The text of a page on this phone, in the app itself on a real database: typed with the software keyboard, and
// read again after the app was started anew.
@MainActor
final class PageTextTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    private var folder = ""

    override func setUp() async throws {
        continueAfterFailure = false
        folder = NSTemporaryDirectory() + "page-\(UUID().uuidString)"
        launch()
    }
    override func tearDown() async throws { app.terminate() }

    private func launch() {
        app.launchArguments = ["-page", folder]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
        XCTAssert(text.waitForExistence(timeout: 20), "the page opens")
        XCTAssert(holds("First line"), "its text shows: \(words)")
    }

    private var text: XCUIElement { app.textViews["text"] }
    private var words: String { text.value as? String ?? "" }
    private func holds(_ wanted: String, _ seconds: Double = 8) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if words.contains(wanted) { return true } }
        return false
    }
    // The caret at the end of the last line.
    private func write() {
        let last = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.45))
        last.tap()
        XCTAssert(bar("Bold").waitForExistence(timeout: 8), "the bar shows over the keyboard")
    }
    private func bar(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }

    func testWhatIsTypedLastIsKept() {
        write()
        app.typeText(" and more")
        XCTAssert(holds("Last line and more"), words)
        // At once: nothing has been saved by a pause yet.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssert(app.staticTexts["Trip"].firstMatch.waitForExistence(timeout: 8))
        app.terminate()
        launch()
        XCTAssert(holds("Last line and more"), words)
    }

    func testWhatIsTypedIsKeptWhenTheAppIsLeft() {
        write()
        app.typeText(" too")
        XCUIDevice.shared.press(.home)
        XCTAssert(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
        app.terminate()
        launch()
        XCTAssert(holds("Last line too"), words)
    }

    func testTheToolsAroundTheText() {
        write()
        app.typeText("\n")
        bar("Insert").tap()
        let task = app.buttons["Task List"]
        XCTAssert(app.buttons["New page inside"].firstMatch.waitForExistence(timeout: 5) && app.buttons["Link to page"].waitForExistence(timeout: 5), "the panel stands in the keyboard's place")
        reach(task)
        task.tap()
        XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard comes back")
        app.typeText("Tent")
        XCTAssert(bar("To-do list").isSelected)

        // A slash is a slash. The bar has the blocks.
        app.typeText("\n\n/quote and/or")
        XCTAssert(holds("/quote and/or"), words)
        XCTAssertFalse(suggestion.waitForExistence(timeout: 2), "nothing is offered for a slash")
        app.typeText("\n")
        bar("Insert").tap()
        let quote = app.buttons["Blockquote"]
        XCTAssert(app.buttons["Link to page"].waitForExistence(timeout: 5))
        reach(quote)
        quote.tap()
        app.typeText("Said ")
        bar("Insert").tap()
        app.buttons["Today's date"].tap()
        XCTAssert(holds("Said 20"), words)

        bar("Block actions").tap()
        let up = app.buttons["Move up"]
        XCTAssert(up.waitForExistence(timeout: 5))
        up.tap()
        XCTAssert(up.exists, "it stays, to be pressed again")
        bar("Show the keyboard").tap()
        bar("Undo").tap()
        bar("Hide keyboard").tap()
        XCTAssert(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    }

    // Further down in the panel, which stands where the keyboard was.
    private func reach(_ button: XCUIElement) {
        for _ in 0..<5 where !button.isHittable {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72)))
        }
        XCTAssert(button.isHittable, button.label)
    }
    private var suggestion: XCUIElement { app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'suggestion:'")).firstMatch }

    func testALinkIsWrittenAndFollowed() {
        write()
        app.typeText(" ")
        bar("Insert").tap()
        app.buttons["Link to page"].tap()
        app.typeText("Pack")
        let row = suggestion
        XCTAssert(row.waitForExistence(timeout: 5))
        XCTAssert(row.label.contains("Packing"), row.label)
        XCTAssertGreaterThanOrEqual(row.frame.height, 44, "a thumb hits it")
        let last = NSPredicate(format: "value CONTAINS '[[Pack'")
        XCTAssert(text.waitForExistence(timeout: 2) && last.evaluate(with: text))
        // Gone as the caret goes elsewhere, and back with it.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.218)).tap()
        XCTAssert(row.waitForNonExistence(timeout: 3), "the list goes with the caret")
        write()
        XCTAssert(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssert(!words.contains("[[Pack"), words)
        bar("Hide keyboard").tap()
        let link = app.links["Link to Packing"].firstMatch
        XCTAssert(link.waitForExistence(timeout: 5), "a screen reader finds the link")
        link.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssert(app.textFields["title"].waitForExistence(timeout: 5) || app.textViews["title"].exists)
        XCTAssert(holds("Socks"), words)
    }

    func testFindInThePage() {
        app.buttons["page menu"].tap()
        app.buttons["Find in page"].tap()
        let field = app.searchFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 5), "the system's find bar")
        field.typeText("line")
        XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '2'")).firstMatch.waitForExistence(timeout: 5), "two are found")
        app.buttons["find.doneButton"].tap()
        XCTAssert(field.waitForNonExistence(timeout: 5))
    }
}
