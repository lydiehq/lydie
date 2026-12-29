import XCTest

@MainActor
final class SearchTests: XCTestCase {
    func testFailed() throws { try play("search-failed", SearchReading()) }
    func testHosted() throws { try play("search-hosted", SearchReading()) }
    func testLocal() throws { try play("search-local", SearchReading()) }
    func testMenus() throws { try play("search-menus", SearchReading()) }
    func testOffline() throws { try play("search-offline", SearchReading()) }
    func testSlow() throws { try play("search-slow", SearchReading()) }
}

@MainActor
private struct SearchReading: Reading {
    func perform(_ action: SearchAction, _ state: SearchState, _ hand: Hand) -> [String]? {
        let app = hand.app
        switch action {
        case .search(let search):
            let field = app.searchFields.firstMatch
            guard hand.tap(field) else { return nil }
            let clear = field.buttons.firstMatch
            if !state.text.isEmpty, clear.waitForExistence(timeout: 2) { clear.tap() }
            if !search.text.isEmpty { field.typeText(search.text) }
            return []
        case .openPage(let open): return hand.tap(hand.find("hit:\(open.page)")) ? [] : nil
        case .retry: return state.retry.map { hand.tap(app.buttons[$0]) } == true ? [] : nil
        case .createPage: return state.create.map { hand.tap(app.buttons[$0]) } == true ? [] : nil
        // A finger alone does not press without opening.
        case .pressPage, .unknown: return nil
        }
    }

    func performed(_ effect: SearchEffect, _: SearchState, _ hand: Hand) {
        switch effect {
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .haptic, .preparePage, .unknown: break
        }
    }

    func differences(_ state: SearchState, _ seen: Tree) {
        seen.want(seen.byId["heading"]?.label == state.heading, "heading: want \(state.heading ?? "none") have \(seen.byId["heading"]?.label ?? "none")")
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        if let retry = state.retry { seen.want(seen.has(retry), "the button \(retry)") }
        if let create = state.create { seen.want(seen.has(create), "the button \(create)") }
        seen.piece(state.hits.map { "hit:\($0.id)" }, ["hit:"])
        for hit in state.hits {
            guard let row = seen.byId["hit:\(hit.id)"] else { continue }
            let label = [hit.title, hit.where].compactMap { $0 }.joined(separator: ", ")
            seen.want(row.label == label, "hit: want \(label) have \(row.label)")
        }
    }
}
