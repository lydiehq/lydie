import XCTest

@MainActor
final class MoveCardTests: XCTestCase {
    func testMove() throws { try play("moveCard-move", MoveCardReading()) }
    func testUndo() throws { try play("moveCard-undo", MoveCardReading()) }
    func testUndoRefused() throws { try play("moveCard-undo-refused", MoveCardReading()) }
}

@MainActor
private struct MoveCardReading: Reading {
    // How often the sheet would have closed.
    private var closed = 0

    func perform(_ action: MoveCardAction, _: MoveCardState, _ hand: Hand) -> [String]? {
        switch action {
        case .pickGroup(let pick): return hand.tap(hand.find("group:\(pick.group)")) ? [] : nil
        case .undoStep: return hand.app.buttons["Undo"].exists && hand.tap(hand.app.buttons["Undo"]) ? [] : nil
        case .unknown: return nil
        }
    }

    mutating func performed(_ effect: MoveCardEffect, _: MoveCardState, _ hand: Hand) {
        switch effect {
        case .close: closed += 1
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: MoveCardState, _ seen: Tree) {
        seen.want(seen.byId["closed"]?.label == "\(closed)", "closed: want \(closed) have \(seen.byId["closed"]?.label ?? "none")")
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        seen.piece(state.groups.map { "group:\($0.id)" }, ["group:"])
        for group in state.groups {
            let row = seen.byId["group:\(group.id)"]
            seen.want(row?.label == group.label && row?.isSelected == group.selected, "group: want \(group.label) \(group.selected) have \(row?.label ?? "none") \(row?.isSelected ?? false)")
        }
    }
}
