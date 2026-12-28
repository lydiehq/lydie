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
        XCTAssert(task.waitForExistence(timeout: 5), "the panel stands in the keyboard's place")
        task.tap()
        XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the keyboard comes back")
        app.typeText("Tent")
        XCTAssert(bar("To-do list").isSelected)

        app.typeText("\n\n/quo")
        let quote = app.buttons["suggestion:blockquote"]
        XCTAssert(quote.waitForExistence(timeout: 5))
        quote.tap()
        app.typeText("Said")
        XCTAssert(holds("Said") && !words.contains("/quo"), words)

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

    func testALinkIsWrittenAndFollowed() {
        write()
        app.typeText(" [[Pack")
        let row = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'suggestion:'")).firstMatch
        XCTAssert(row.waitForExistence(timeout: 5))
        XCTAssert(row.label.contains("Packing"), row.label)
        row.tap()
        XCTAssert(!words.contains("[[Pack"), words)
        bar("Hide keyboard").tap()
        // The pill in the second line.
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(link()).tap()
        XCTAssert(app.textFields["title"].waitForExistence(timeout: 5) || app.textViews["title"].exists)
        XCTAssert(holds("Socks"), words)
    }
    private func link() -> CGVector {
        let frame = app.textViews["text"].links.firstMatch.exists ? text.links.firstMatch.frame : CGRect(x: 60, y: text.frame.minY, width: 60, height: 20)
        return CGVector(dx: frame.midX, dy: frame.midY)
    }

    func testFindInThePage() {
        app.buttons["page menu"].tap()
        app.buttons["Find in page"].tap()
        let field = app.searchFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 5), "the system's find bar")
        field.typeText("line")
        XCTAssert(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '2'")).firstMatch.waitForExistence(timeout: 5), "two are found")
        app.buttons["Done"].firstMatch.tap()
        XCTAssert(field.waitForNonExistence(timeout: 5))
    }
}
