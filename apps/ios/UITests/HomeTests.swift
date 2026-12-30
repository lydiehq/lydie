import XCTest

@MainActor
final class HomeTests: XCTestCase {
    func testArrange() throws { try play("home-arrange", HomeReading()) }
    func testEmpty() throws { try play("home-empty", HomeReading()) }
    func testError() throws { try play("home-error", HomeReading()) }
    func testFavorites() throws { try play("home-favorites", HomeReading()) }
    func testFirstSync() throws { try play("home-first-sync", HomeReading()) }
    func testHostedError() throws { try play("home-hosted-error", HomeReading()) }
    func testJump() throws { try play("home-jump", HomeReading()) }
    func testKinds() throws { try play("home-kinds", HomeReading()) }
    func testLoading() throws { try play("home-loading", HomeReading()) }
    func testLocal() throws { try play("home-local", HomeReading()) }
    func testLong() throws { try play("home-long", HomeReading()) }
    func testMenus() throws { try play("home-menus", HomeReading()) }
    func testOneTeamspace() throws { try play("home-one-teamspace", HomeReading()) }
    func testOtherPeople() throws { try play("home-other-people", HomeReading()) }
    func testReadOnly() throws { try play("home-read-only", HomeReading()) }
    func testSections() throws { try play("home-sections", HomeReading()) }
    func testStatus() throws { try play("home-status", HomeReading()) }
    func testUndo() throws { try play("home-undo", HomeReading()) }
    func testUndoRefused() throws { try play("home-undo-refused", HomeReading()) }
}

@MainActor
private struct HomeReading: Reading {
    func perform(_ action: HomeAction, _ state: HomeState, _ hand: Hand) -> [String]? {
        let app = hand.app
        switch action {
        case .toggleSection(let toggle): return hand.tap(hand.find("section:\(toggle.section)")) ? [] : nil
        case .togglePage(let toggle): return hand.find("toggle:\(toggle.page)").exists && hand.tap(hand.find("toggle:\(toggle.page)")) ? [] : nil
        case .showMore(let more): return hand.tap(hand.find("more:\(more.entry)")) ? [] : nil
        case .openPage(let open): return hand.tap(hand.find("page:\(open.page)")) ? [] : nil
        case .newPage(let new):
            guard let section = new.section else { return hand.tap(app.buttons["New page"]) ? [] : nil }
            guard let of = state.sections.first(where: { $0.id == section }), of.canAdd, let title = of.title else { return nil }
            return hand.tap(app.buttons["New page in \(title)"]) ? [] : nil
        case .dropPage(let drop): return drag(drop, state, hand) ? [] : nil
        case .undoStep: return hand.app.buttons["Undo"].exists && hand.tap(hand.app.buttons["Undo"]) ? [] : nil
        case .answer(let answer):
            let button = app.alerts.buttons.element(boundBy: answer.yes ? 1 : 0)
            guard button.waitForExistence(timeout: 3) else { return nil }
            button.tap()
            return []
        case .openNotice: return state.notice?.pressable == true && hand.tap(hand.find("notice")) ? [] : nil
        case .openInbox: return hand.tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Inbox'")).firstMatch) ? [] : nil
        case .openTrash: return hand.tap(hand.find("trash")) ? [] : nil
        case .openWorkspaces: return hand.tap(app.buttons["Workspaces"]) ? [] : nil
        // A finger alone does not press without opening, and steps are for a screen reader.
        case .pressPage, .stepPage, .unknown: return nil
        }
    }

    // Onto the edge of a page it should stand beside, or the middle of the one it goes into. Only where the
    // screen would say just this: a recording may name fewer neighbours than there are.
    private func drag(_ drop: HomeAction.DropPage, _ state: HomeState, _ hand: Hand) -> Bool {
        let pages = state.sections.filter { $0.kind == .pages }.flatMap { section in
            section.entries.compactMap { entry -> (section: String, page: HomeEntry.Page)? in if case .page(let page) = entry { (section.id, page) } else { nil } }
        }
        guard let at = pages.firstIndex(where: { $0.page.id == drop.page }) else { return false }
        // The screen offers no place inside the page itself.
        let own = pages[(at + 1)...].prefix { $0.page.depth > pages[at].page.depth && $0.section == pages[at].section }
        if own.contains(where: { $0.page.id == drop.parent }) { return false }
        let target: String
        let edge: CGFloat
        if let before = drop.before, let to = pages.first(where: { $0.page.id == before && $0.section == drop.section }) {
            // The screen names one neighbour, which says it all.
            guard drop.after == nil, to.page.id == before else { return false }
            (target, edge) = (before, 0.1)
        } else if drop.before == nil, drop.after == nil, let parent = drop.parent { (target, edge) = (parent, 0.5) } else { return false }
        let (row, to) = (hand.find("page:\(drop.page)"), hand.find("page:\(target)"))
        guard hand.reach(row), to.exists else { return false }
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: 0.5)).press(
            forDuration: 0.5, thenDragTo: to.coordinate(withNormalizedOffset: CGVector(dx: 0.4, dy: edge)), withVelocity: .slow, thenHoldForDuration: 0.5)
        // The system takes no other drag until the dropped row has flown to its place.
        return hand.find("dragging").waitForNonExistence(timeout: 10)
    }

    func performed(_ effect: HomeEffect, _: HomeState, _ hand: Hand) {
        switch effect {
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .openInbox: hand.shows("Inbox", sheet: false)
        case .openTrash: hand.shows("Trash", sheet: false)
        case .openWorkspaces: hand.shows("Workspaces", sheet: true)
        case .confirm(let ask):
            hand.wants(hand.app.alerts.staticTexts[ask.message], "the question")
            hand.wants(hand.app.alerts.buttons[ask.confirm], ask.confirm)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .haptic, .preparePage, .unknown: break
        }
    }

    func differences(_ state: HomeState, _ seen: Tree) {
        // An alert has the tree to itself.
        if seen.all.contains(where: { $0.label == "Cancel" }) { return }
        seen.want(seen.has(state.title), "the title \(state.title)")
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        seen.want(seen.byId["notice"]?.label == state.notice?.text, "notice: want \(state.notice?.text ?? "none") have \(seen.byId["notice"]?.label ?? "none")")
        if let notice = state.notice { seen.want(seen.byId["notice"]?.isEnabled == notice.pressable, "whether the notice can be pressed") }
        seen.want(seen.has("Workspaces") == state.canSwitch, "whether there are workspaces")
        let inbox = state.inbox.map { $0.badge == nil ? "Inbox" : "Inbox, \($0.unread) unread" }
        seen.want(seen.all.first { $0.label.hasPrefix("Inbox") }?.label == inbox, "inbox: want \(inbox ?? "none")")
        var wanted: [String] = []
        for section in state.sections {
            if let title = section.title {
                wanted.append("section:\(section.id)")
                if let head = seen.byId["section:\(section.id)"] {
                    seen.want(head.label == title && head.value == (section.collapsed ? "collapsed" : "expanded"), "section: \(head.label) \(head.value)")
                    seen.want(seen.has("New page in \(title)") == section.canAdd, "whether \(title) takes a page")
                }
            }
            if let message = section.message {
                wanted.append("empty:\(section.id)")
                if let empty = seen.byId["empty:\(section.id)"] { seen.want(empty.label == message, "\(section.id): \(empty.label)") }
            }
            for entry in section.entries {
                switch entry {
                case .page(let page):
                    let id = "\(section.kind == .pages ? "page" : section.kind == .jump ? "jump" : "favorite"):\(page.id)"
                    if section.kind != .jump { wanted.append(id) }
                    guard let row = seen.byId[id] else { continue }
                    seen.want(row.label == page.title, "page: want \(page.title) have \(row.label)")
                    if section.kind == .pages { seen.want(seen.byId["toggle:\(page.id)"]?.value == page.expanded.map { $0 ? "expanded" : "collapsed" }, "\(page.title) opens") }
                case .more(let more): wanted.append("more:\(more.id)")
                case .unknown: break
                }
            }
        }
        seen.piece(wanted, ["section:", "empty:", "page:", "favorite:", "more:"])
    }
}
