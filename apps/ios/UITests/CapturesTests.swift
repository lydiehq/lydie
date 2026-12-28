import XCTest

@MainActor
final class CapturesTests: XCTestCase {
    func testHeld() throws { try play("captures-held", CapturesReading()) }
    func testNone() throws { try play("captures-none", CapturesReading()) }
    func testWidgets() throws { try play("captures-widgets", CapturesReading()) }
}

@MainActor
private struct CapturesReading: Reading {
    func perform(_ action: CapturesAction, _: CapturesState, _ hand: Hand) -> [String]? {
        switch action {
        case .retry: return press(hand.find("retry"), hand)
        case .redirectItem(let redirect): return press(hand.find("redirect:\(redirect.item)"), hand)
        case .deleteItem(let delete): return press(hand.find("delete:\(delete.item)"), hand)
        case .setWidgetTitles:
            let toggle = hand.app.switches["widgets"]
            guard hand.reach(toggle), toggle.isEnabled else { return nil }
            // The row does not switch, only the control at its end.
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
            return []
        case .answer(let answer):
            let buttons = hand.app.alerts.buttons
            // Long names stand under each other, with Cancel last.
            let button = answer.yes ? buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch : buttons["Cancel"]
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .unknown: return nil
        }
    }
    private func press(_ button: XCUIElement, _ hand: Hand) -> [String]? { button.exists && button.isEnabled && hand.tap(button) ? [] : nil }

    func performed(_ effect: CapturesEffect, _: CapturesState, _ hand: Hand) {
        switch effect {
        case .confirm(let ask):
            hand.wants(hand.app.alerts.staticTexts[ask.message], "the question")
            hand.wants(hand.app.alerts.buttons[ask.confirm], ask.confirm)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: CapturesState, _ seen: Tree) {
        // An alert has the tree to itself.
        if seen.has("Cancel") { return }
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        let retry = seen.byId["retry"]
        seen.want(retry?.label == state.retry && retry?.isEnabled != state.busy, "the button \(state.retry ?? "none"): \(retry.map { "\($0.label) \($0.isEnabled)" } ?? "none")")
        seen.piece(state.items.map { "item:\($0.id)" }, ["item:"])
        for item in state.items {
            seen.want(seen.byId["item:\(item.id)"]?.label == "\(item.title), \(item.reason)", "item: \(seen.byId["item:\(item.id)"]?.label ?? "none")")
            seen.want(seen.byId["redirect:\(item.id)"]?.label == item.redirect, "where else \(item.title) can go")
            for id in ["redirect:\(item.id)", "delete:\(item.id)"] { seen.want(seen.byId[id]?.isEnabled != state.busy, "whether \(id) can be pressed") }
            seen.want(seen.byId["delete:\(item.id)"]?.label == "Delete \(item.title)", "deleting \(item.title)")
        }
        let toggle = seen.byId["widgets"]
        seen.want(toggle?.label == state.widgets?.label, "the switch: \(toggle?.label ?? "none")")
        seen.want(seen.byId["note"]?.label == state.widgets?.note, "what the switch does: \(seen.byId["note"]?.label ?? "none")")
        if let widgets = state.widgets, let toggle {
            seen.want(toggle.value == (widgets.on ? "1" : "0") && toggle.isEnabled == widgets.enabled, "the switch is \(toggle.value) \(toggle.isEnabled)")
        }
    }
}
