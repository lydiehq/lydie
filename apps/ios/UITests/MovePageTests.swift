import XCTest

@MainActor
final class MovePageTests: XCTestCase {
    func testLocal() throws { try play("movePage-local", MovePageReading()) }
    func testSearch() throws { try play("movePage-search", MovePageReading()) }
    func testSections() throws { try play("movePage-sections", MovePageReading()) }
    func testSlow() throws { try play("movePage-slow", MovePageReading()) }
    func testSectionsRefused() throws { try play("movePage-sections-refused", MovePageReading()) }
    func testSectionsUndo() throws { try play("movePage-sections-undo", MovePageReading()) }
    func testUndo() throws { try play("movePage-undo", MovePageReading()) }
    func testUndoRefused() throws { try play("movePage-undo-refused", MovePageReading()) }
}

@MainActor
private struct MovePageReading: Reading {
    // How often the sheet would have closed.
    private var closed = 0

    func perform(_ action: MovePageAction, _ state: MovePageState, _ hand: Hand) -> [String]? {
        let app = hand.app
        switch action {
        case .search(let search):
            let field = app.searchFields.firstMatch
            guard hand.tap(field) else { return nil }
            let clear = field.buttons.firstMatch
            if !state.search.isEmpty, clear.waitForExistence(timeout: 2) { clear.tap() }
            if !search.text.isEmpty { field.typeText(search.text) }
            return []
        case .retry: return state.retry.map { hand.tap(app.buttons[$0]) } == true ? [] : nil
        case .toggleSection(let toggle): return hand.tap(hand.find("section:\(toggle.section)")) ? [] : nil
        case .togglePage(let toggle): return hand.find("toggle:\(toggle.page)").exists && hand.tap(hand.find("toggle:\(toggle.page)")) ? [] : nil
        case .showMore(let more): return hand.tap(hand.find("more:\(more.entry)")) ? [] : nil
        case .pickPage(let pick): return press(hand.find("page:\(pick.page)"), hand)
        case .pickTop(let pick): return press(hand.find("top:\(pick.section)"), hand)
        case .answer(let answer):
            let buttons = app.alerts.buttons
            // Long names stand under each other, with Cancel last.
            let button = answer.yes ? buttons.matching(NSPredicate(format: "label != 'Cancel'")).firstMatch : buttons["Cancel"]
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .undoStep: return hand.app.buttons["Undo"].exists && hand.tap(hand.app.buttons["Undo"]) ? [] : nil
        case .unknown: return nil
        }
    }
    // While a move is on its way nothing takes a finger.
    private func press(_ row: XCUIElement, _ hand: Hand) -> [String]? { row.exists && row.isEnabled && hand.tap(row) ? [] : nil }

    mutating func performed(_ effect: MovePageEffect, _: MovePageState, _ hand: Hand) {
        switch effect {
        case .close: closed += 1
        case .confirm(let ask):
            hand.wants(hand.app.alerts.staticTexts[ask.message], "the question")
            hand.wants(hand.app.alerts.buttons[ask.confirm], ask.confirm)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: MovePageState, _ seen: Tree) {
        // An alert has the tree to itself.
        if seen.has("The pages inside it move with it.") { return }
        seen.want(seen.byId["closed"]?.label == "\(closed)", "closed: want \(closed) have \(seen.byId["closed"]?.label ?? "none")")
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        if let retry = state.retry { seen.want(seen.has(retry), "the button \(retry)") }
        seen.want(seen.has("Moving") == state.moving, "whether it says that it is moving")
        var wanted: [String] = []
        for section in state.sections {
            if let title = section.title {
                wanted.append("section:\(section.id)")
                if let head = seen.byId["section:\(section.id)"] {
                    seen.want(head.label == title && head.value == (section.collapsed ? "collapsed" : "expanded"), "section: \(head.label) \(head.value)")
                }
            }
            if let top = section.top {
                wanted.append("top:\(section.id)")
                if let row = seen.byId["top:\(section.id)"] {
                    seen.want(row.label == top.label && row.isSelected == top.selected && row.isEnabled == !state.moving, "top of \(section.id): \(row.label) \(row.isSelected) \(row.isEnabled)")
                }
            }
            for entry in section.entries {
                switch entry {
                case .page(let page):
                    wanted.append("page:\(page.id)")
                    guard let row = seen.byId["page:\(page.id)"] else { continue }
                    seen.want(row.label == page.title, "page: want \(page.title) have \(row.label)")
                    seen.want(row.isEnabled == !(page.disabled || state.moving), "whether it can go into \(page.title)")
                    seen.want(seen.byId["toggle:\(page.id)"]?.value == page.expanded.map { $0 ? "expanded" : "collapsed" }, "\(page.title) opens")
                case .more(let more): wanted.append("more:\(more.id)")
                case .unknown: break
                }
            }
        }
        for hit in state.found {
            wanted.append("page:\(hit.id)")
            let label = [hit.title, hit.where].compactMap { $0 }.joined(separator: ", ")
            if let row = seen.byId["page:\(hit.id)"] { seen.want(row.label == label, "found: want \(label) have \(row.label)") }
        }
        seen.piece(wanted, ["section:", "top:", "page:", "more:"])
    }
}
