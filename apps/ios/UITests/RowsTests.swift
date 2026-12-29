import XCTest

// What rows offer, in the app itself on a real database: chosen, done, and taken back after the row has gone.
@MainActor
final class RowsTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    private var undo: XCUIElement { app.buttons["Undo"].firstMatch }

    override func setUp() async throws {
        continueAfterFailure = false
        app.launchArguments = ["-page", NSTemporaryDirectory() + "rows-\(UUID().uuidString)"]
        app.launchEnvironment = ["JSC_useJIT": "false"]
        app.launch()
        XCTAssert(app.textViews["text"].waitForExistence(timeout: 30), "a page opens")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssert(row("Trip").waitForExistence(timeout: 10) && row("Packing").exists, "Home has both pages")
    }
    override func tearDown() async throws { app.terminate() }

    private func of(_ kind: String, _ title: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", kind + ":", title)).firstMatch
    }
    private func row(_ title: String) -> XCUIElement { of("page", title) }
    private func choose(_ action: String, on element: XCUIElement) {
        element.press(forDuration: 0.9)
        let button = app.buttons[action].firstMatch
        XCTAssert(button.waitForExistence(timeout: 5), "the menu offers \(action)")
        button.tap()
    }
    private func trash(_ title: String) {
        choose("Move to trash", on: row(title))
        // It has something written in it, so it is asked for.
        let yes = app.alerts.buttons["Move to trash"]
        XCTAssert(yes.waitForExistence(timeout: 5), "the question")
        yes.tap()
        XCTAssert(row(title).waitForNonExistence(timeout: 5), "\(title) is gone")
    }

    func testACardAndARowOfferTheSame() {
        for element in [of("jump", "Trip"), row("Trip")] {
            XCTAssert(element.waitForExistence(timeout: 5))
            element.press(forDuration: 0.9)
            for action in ["Rename", "Move to…", "Move to trash"] { XCTAssert(app.buttons[action].firstMatch.waitForExistence(timeout: 5), action) }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.96)).tap()
            XCTAssert(app.buttons["Rename"].firstMatch.waitForNonExistence(timeout: 5))
        }
    }

    func testTwoInTheTrashOneAfterTheOther() {
        trash("Packing")
        trash("Trip")
        // The toast is of the last one, and so is its Undo.
        undo.tap()
        XCTAssert(row("Trip").waitForExistence(timeout: 5))
        XCTAssertFalse(row("Packing").exists)
        trash("Trip")
        undo.tap()
        XCTAssert(row("Trip").waitForExistence(timeout: 5), "also a second time")
    }

    func testUndoAfterItsListWasLeft() {
        trash("Packing")
        row("Trip").tap()
        XCTAssert(app.textViews["text"].waitForExistence(timeout: 5))
        XCTAssert(undo.exists, "the toast is still there")
        undo.tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssert(row("Packing").waitForExistence(timeout: 5))
    }

    func testRenameAndMoveFromARow() {
        choose("Rename", on: row("Packing"))
        let field = app.alerts.textFields.firstMatch
        XCTAssert(field.waitForExistence(timeout: 5))
        field.typeText(" list")
        app.alerts.buttons.element(boundBy: 1).tap()
        XCTAssert(row("Packing list").waitForExistence(timeout: 5))

        choose("Move to…", on: row("Packing list"))
        XCTAssert(app.navigationBars["Move to"].waitForExistence(timeout: 5), "the sheet opens")
        // Home has a Trip too, behind the sheet.
        let trips = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'page:' AND label == 'Trip'"))
        let end = Date().addingTimeInterval(5)
        var trip: XCUIElement?
        while trip == nil, Date() < end { trip = trips.allElementsBoundByIndex.first { $0.isHittable } }
        XCTAssertNotNil(trip, "it has places")
        trip?.tap()
        XCTAssert(row("Packing list").waitForNonExistence(timeout: 5), "it is in Trip now")
    }
}
