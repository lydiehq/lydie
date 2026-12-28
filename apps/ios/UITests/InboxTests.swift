import XCTest

@MainActor
final class InboxTests: XCTestCase {
    func testAssigned() throws { try play("inbox-assigned", InboxReading()) }
    func testLoading() throws { try play("inbox-loading", InboxReading()) }
    func testLocal() throws { try play("inbox-local", InboxReading()) }
    func testNews() throws { try play("inbox-news", InboxReading()) }
    func testOffer() throws { try play("inbox-offer", InboxReading()) }
}

@MainActor
private struct InboxReading: Reading {
    func perform(_ action: InboxAction, _: InboxState, _ hand: Hand) -> [String]? {
        switch action {
        case .openItem(let open): return hand.tap(hand.find("item:\(open.item)")) ? [] : nil
        case .readAll:
            let button = hand.app.navigationBars.buttons["Mark all as read"]
            guard button.exists else { return nil }
            button.tap()
            return []
        case .pressOffer:
            let button = hand.find("pressOffer")
            return button.exists && hand.tap(button) ? [] : nil
        // A finger alone does not press without opening.
        case .pressItem, .unknown: return nil
        }
    }

    func performed(_ effect: InboxEffect, _: InboxState, _ hand: Hand) {
        switch effect {
        case .openPage(let open):
            if open.thread != nil { hand.shows("Comments", sheet: true) }
            hand.shows("page:\(open.page)", sheet: false)
        // The system's question and its settings are not asked for in a recording.
        case .preparePage, .turnOnNotifications, .openSettings, .unknown: break
        }
    }

    func differences(_ state: InboxState, _ seen: Tree) {
        seen.want(seen.has("Inbox"), "the title")
        seen.says("message", state.message)
        seen.says("offer", state.offer?.text)
        seen.says("pressOffer", state.offer?.button)
        seen.want(seen.has("Mark all as read") == state.canReadAll, "whether all can be marked as read")
        seen.piece(state.items.map { "item:\($0.id)" }, ["item:"])
        for item in state.items where seen.byId["item:\(item.id)"] != nil {
            seen.says("item:\(item.id)", [item.read ? nil : "Unread", item.title, item.text, item.when].compactMap { $0 }.joined(separator: ", "))
        }
    }
}
