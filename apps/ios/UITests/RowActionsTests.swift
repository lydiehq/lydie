import XCTest

@MainActor
final class RowActionsTests: XCTestCase {
    func testFailures() throws { try play("rowActions-failures", RowActionsReading()) }
    func testHosted() throws { try play("rowActions-hosted", RowActionsReading()) }
    func testLocal() throws { try play("rowActions-local", RowActionsReading()) }
    func testRow() throws { try play("rowActions-row", RowActionsReading()) }
    func testTrash() throws { try play("rowActions-trash", RowActionsReading()) }
    func testTrashUndoRefused() throws { try play("rowActions-trash-undo-refused", RowActionsReading()) }
}

@MainActor
private struct RowActionsReading: Reading {
    // The rows are in other screens (`home-menus`, `search-menus`, `collection-menus`).
    func perform(_ action: RowActionsAction, _: RowActionsState, _ hand: Hand) -> [String]? {
        switch action {
        case .answer(let answer):
            let button = hand.app.alerts.buttons.element(boundBy: answer.yes ? 1 : 0)
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        // The toast that shows can be another page's by now, so the step is said and not pressed.
        case .choose, .rename, .undoStep, .unknown: return nil
        }
    }

    func performed(_ effect: RowActionsEffect, _: RowActionsState, _ hand: Hand) {
        let app = hand.app
        switch effect {
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .movePage: hand.shows("Move", sheet: true)
        case .askName(let ask):
            hand.wants(app.alerts.textFields.firstMatch, "the field for a name")
            let text = app.alerts.textFields.firstMatch.value as? String ?? ""
            if text != ask.title, !(ask.title.isEmpty && text == "Untitled") { hand.note("the field starts with \(text)") }
            app.alerts.buttons["Cancel"].tap()
        case .copy(let copy): hand.showsToast(copy.copied, nil)
        case .confirm(let ask): hand.wants(app.alerts.staticTexts[ask.message], "the question")
        case .toast(let toast):
            hand.showsToast(toast.message, toast.detail)
            if let undo = toast.undo { hand.wants(app.buttons[undo.label], undo.label) }
        case .haptic, .unknown: break
        }
    }

    // Under a question nothing else is there.
    func differences(_: RowActionsState, _ seen: Tree) { if !seen.has("Cancel") { seen.want(seen.has("The rows"), "the screen") } }
}
