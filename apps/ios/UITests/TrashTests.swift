import XCTest

@MainActor
final class TrashTests: XCTestCase {
    func testEmpty() throws { try play("trash-empty", TrashReading()) }
    func testFailed() throws { try play("trash-failed", TrashReading()) }
    func testHosted() throws { try play("trash-hosted", TrashReading()) }
    func testLoading() throws { try play("trash-loading", TrashReading()) }
    func testLocal() throws { try play("trash-local", TrashReading()) }
}

@MainActor
private struct TrashReading: Reading {
    // By its button once, then by its swipe.
    private var deletes = 0

    mutating func perform(_ action: TrashAction, _ state: TrashState, _ hand: Hand) -> [String]? {
        let app = hand.app
        switch action {
        case .refresh:
            if let retry = state.retry { return hand.tap(app.buttons[retry]) ? [] : nil }
            let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            origin.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85)), withVelocity: .default, thenHoldForDuration: 0.1)
            return []
        case .restore(let restore): return press(hand.find("restore:\(restore.entry)"), hand)
        case .delete(let delete):
            deletes += 1
            guard deletes == 2 else { return press(hand.find("delete:\(delete.entry)"), hand) }
            let row = hand.find("entry:\(delete.entry)")
            // The question before it is still going away.
            guard row.waitForExistence(timeout: 3) else { return nil }
            row.swipeLeft(velocity: .slow)
            let button = app.buttons["Delete"]
            guard button.waitForExistence(timeout: 2) else { return nil }
            button.tap()
            return []
        case .empty: return press(app.buttons["Empty trash"].firstMatch, hand)
        case .answer(let answer):
            let buttons = app.alerts.buttons
            // Long names stand under each other, with Cancel last.
            let button = answer.yes ? buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch : buttons["Cancel"]
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .unknown: return nil
        }
    }
    private func press(_ button: XCUIElement, _ hand: Hand) -> [String]? { button.exists && button.isEnabled && hand.tap(button) ? [] : nil }

    func performed(_ effect: TrashEffect, _: TrashState, _ hand: Hand) {
        switch effect {
        case .confirm(let ask):
            hand.wants(hand.app.alerts.staticTexts[ask.message], "the question")
            if let detail = ask.detail { hand.wants(hand.app.alerts.staticTexts[detail], "what the question says") }
            hand.wants(hand.app.alerts.buttons[ask.confirm], ask.confirm)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .openPage, .unknown: break
        }
    }

    func differences(_ state: TrashState, _ seen: Tree) {
        // An alert has the tree to itself.
        if seen.has("Cancel") { return }
        seen.want(seen.has("Trash"), "the title")
        for (id, text) in [("message", state.message), ("detail", state.detail)] {
            seen.want(seen.byId[id]?.label == text, "\(id): want \(text ?? "none") have \(seen.byId[id]?.label ?? "none")")
        }
        if let retry = state.retry { seen.want(seen.has(retry), "the button \(retry)") }
        let empty = seen.all.first { $0.label == "Empty trash" }
        seen.want((empty != nil) == state.canEmpty && empty?.isEnabled != state.busy, "whether it can be emptied")
        seen.piece(state.entries.map { "entry:\($0.id)" }, ["entry:"])
        for entry in state.entries {
            guard let row = seen.byId["entry:\(entry.id)"] else { continue }
            seen.want(row.label == "\(entry.title), \(entry.detail)", "entry: want \(entry.title), \(entry.detail) have \(row.label)")
            for (id, label, can) in [("restore", "Restore \(entry.title)", entry.canRestore), ("delete", "Delete \(entry.title) forever", entry.canDelete)] {
                let button = seen.byId["\(id):\(entry.id)"]
                seen.want(button?.label == (can ? label : nil) && button?.isEnabled != state.busy, "\(label): \(button.map { "\($0.label) \($0.isEnabled)" } ?? "none")")
            }
        }
    }
}
