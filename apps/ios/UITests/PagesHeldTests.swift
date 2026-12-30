import XCTest

// Wherever a page is a card or a row, a long press shows what can be done with it.
@MainActor
final class PagesHeldTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "co.lydie.app")

    private func open(_ what: String) {
        app.launchArguments = ["-pictures", what]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
    }
    private func first(_ prefix: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch }
    private func offers(_ element: XCUIElement, _ wanted: [String], _ place: String) {
        XCTAssert(element.waitForExistence(timeout: 30), "\(place): there is one")
        // The notes are still being made.
        Thread.sleep(forTimeInterval: 2)
        element.press(forDuration: 0.9)
        for title in wanted { XCTAssert(app.buttons[title].waitForExistence(timeout: 3), "\(place) offers \(title): \(app.buttons.allElementsBoundByIndex.prefix(14).map(\.label))") }
        // Beside the menu.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.03, dy: 0.95)).tap()
        XCTAssert(app.buttons[wanted[0]].waitForNonExistence(timeout: 3), "the menu closes")
    }

    func testAPageIsHeld() {
        open("home")
        offers(first("jump:"), ["Move to trash", "Add to favorites", "Move to…"], "Jump back in")
        offers(first("page:"), ["Move to trash"], "Home's tree")
        open("collection")
        offers(first("row:"), ["Move to trash", "Duplicate"], "a table")
        open("board")
        offers(first("card:"), ["Change Status…", "Move to trash", "Duplicate"], "a board")
        // By its title, it still opens.
        first("card:").tap()
        XCTAssert(app.descendants(matching: .any)["title"].waitForExistence(timeout: 10), "a tap still opens the page")
    }
}
