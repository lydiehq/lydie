import XCTest

@MainActor
final class CollectionViewsTests: XCTestCase {
    func testGone() throws { try play("collectionViews-gone", CollectionViewsReading()) }
    func testViews() throws { try play("collectionViews-views", CollectionViewsReading()) }
}

@MainActor
private struct CollectionViewsReading: Reading {
    // How often the sheet would have closed.
    private var closed = 0

    func perform(_ action: CollectionViewsAction, _: CollectionViewsState, _ hand: Hand) -> [String]? {
        switch action {
        case .pickView(let pick): return hand.tap(hand.find("view:\(pick.view)")) ? [] : nil
        case .unknown: return nil
        }
    }

    mutating func performed(_ effect: CollectionViewsEffect, _: CollectionViewsState, _: Hand) {
        switch effect {
        case .close: closed += 1
        case .unknown: break
        }
    }

    func differences(_ state: CollectionViewsState, _ seen: Tree) {
        seen.want(seen.byId["closed"]?.label == "\(closed)", "closed: want \(closed) have \(seen.byId["closed"]?.label ?? "none")")
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        seen.piece(state.views.map { "view:\($0.id)" }, ["view:"])
        for view in state.views {
            let row = seen.byId["view:\(view.id)"]
            seen.want(row?.label == view.name && row?.isSelected == view.selected, "view: want \(view.name) \(view.selected) have \(row?.label ?? "none") \(row?.isSelected ?? false)")
        }
    }
}
