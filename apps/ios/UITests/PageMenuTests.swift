import XCTest

@MainActor
final class PageMenuTests: XCTestCase {
    func testCollection() throws { try play("pageMenu-collection", PageMenuReading()) }
    func testFailures() throws { try play("pageMenu-failures", PageMenuReading()) }
    func testHosted() throws { try play("pageMenu-hosted", PageMenuReading()) }
    func testLocal() throws { try play("pageMenu-local", PageMenuReading()) }
    func testRow() throws { try play("pageMenu-row", PageMenuReading()) }
    func testTrash() throws { try play("pageMenu-trash", PageMenuReading()) }
    func testUnsent() throws { try play("pageMenu-unsent", PageMenuReading()) }
    func testTrashLate() throws { try play("pageMenu-trash-late", PageMenuReading()) }
}

@MainActor
private struct PageMenuReading: Reading {
    private func openMenu(_ hand: Hand) -> Bool {
        let menu = hand.app.buttons["page menu"]
        guard menu.waitForExistence(timeout: 3) else { return false }
        menu.tap()
        return true
    }

    func perform(_ action: PageMenuAction, _ state: PageMenuState, _ hand: Hand) -> [String]? {
        switch action {
        case .choose(let choose):
            // The page is open: its menu does not offer that.
            if choose.action == .open { return nil }
            guard let item = state.actions.first(where: { $0.id == choose.action }), openMenu(hand) else { return nil }
            let button = hand.app.buttons[item.title]
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .answer(let answer):
            let button = hand.app.alerts.buttons.element(boundBy: answer.yes ? 1 : 0)
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .undo: return hand.app.buttons["Undo"].exists && hand.tap(hand.app.buttons["Undo"]) ? [] : nil
        case .undoStep: return hand.app.buttons["Undo"].exists && hand.tap(hand.app.buttons["Undo"]) ? [] : nil
        case .goUp(let up):
            guard let crumb = state.above.first(where: { $0.id == up.page }), let parent = state.above.last, openMenu(hand) else { return nil }
            let way = hand.app.buttons["In \(parent.title)"]
            guard way.waitForExistence(timeout: 3) else { return nil }
            way.tap()
            let button = hand.app.buttons[crumb.title]
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .rename, .unknown: return nil
        }
    }

    func performed(_ effect: PageMenuEffect, _: PageMenuState, _ hand: Hand) {
        let app = hand.app
        switch effect {
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .goUp(let up): hand.shows("page:\(up.page)", sheet: false)
        case .movePage: hand.shows("Move", sheet: true)
        case .askName(let ask):
            hand.wants(app.alerts.textFields.firstMatch, "the field for a name")
            let text = app.alerts.textFields.firstMatch.value as? String ?? ""
            if text != ask.title, !(ask.title.isEmpty && text == "Untitled") { hand.note("the field starts with \(text)") }
            app.alerts.buttons["Cancel"].tap()
        case .copy(let copy): hand.showsToast(copy.copied, nil)
        case .trashed(let trashed):
            hand.showsToast(trashed.message, nil)
            hand.wants(app.buttons[trashed.undo], trashed.undo)
        case .confirm(let ask): hand.wants(app.alerts.staticTexts[ask.message], "the question")
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .done, .haptic, .unknown: break
        }
    }

    // What it offers shows only while it is held open, which `perform` finds.
    func differences(_ state: PageMenuState, _ seen: Tree) {
        if seen.all.contains(where: { $0.label == "Cancel" }) { return }
        seen.want(seen.has("The page"), "the page")
    }
}
