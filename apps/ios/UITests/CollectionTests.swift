import XCTest

@MainActor
final class CollectionTests: XCTestCase {
    func testBoard() throws { try play("collection-board", CollectionReading()) }
    func testBoardLong() throws { try play("collection-board-long", CollectionReading()) }
    func testBoardSorted() throws { try play("collection-board-sorted", CollectionReading()) }
    func testCalendar() throws { try play("collection-calendar", CollectionReading()) }
    func testChart() throws { try play("collection-chart", CollectionReading()) }
    func testEmpty() throws { try play("collection-empty", CollectionReading()) }
    func testError() throws { try play("collection-error", CollectionReading()) }
    func testList() throws { try play("collection-list", CollectionReading()) }
    func testListGroups() throws { try play("collection-list-groups", CollectionReading()) }
    func testListLong() throws { try play("collection-list-long", CollectionReading()) }
    func testListShrinks() throws { try play("collection-list-shrinks", CollectionReading()) }
    func testLoading() throws { try play("collection-loading", CollectionReading()) }
    func testMenus() throws { try play("collection-menus", CollectionReading()) }
    func testMenusLocal() throws { try play("collection-menus-local", CollectionReading()) }
    func testOwnView() throws { try play("collection-own-view", CollectionReading()) }
    func testReadOnly() throws { try play("collection-read-only", CollectionReading()) }
    func testTable() throws { try play("collection-table", CollectionReading()) }
    func testTableFills() throws { try play("collection-table-fills", CollectionReading()) }
    func testTemplates() throws { try play("collection-templates", CollectionReading()) }
    func testTicks() throws { try play("collection-ticks", CollectionReading()) }
}

@MainActor
private struct CollectionReading: Reading {
    private var state: CollectionState!
    private var hand: Hand!
    private var isSearching = false
    private var isScrolled = false

    private var app: XCUIApplication { hand.app }
    private func find(_ id: String) -> XCUIElement { hand.find(id) }
    private func reach(_ element: XCUIElement) -> Bool { hand.reach(element) }
    private func tap(_ element: XCUIElement) -> Bool { hand.tap(element) }

    mutating func perform(_ action: CollectionAction, _ state: CollectionState, _ hand: Hand) -> [String]? {
        (self.state, self.hand) = (state, hand)
        hand.leftEdge = { element in
            guard case .table = state.body, element.identifier.hasPrefix("cell:") || element.identifier.hasPrefix("column:") else { return 12 }
            return hand.find("column:title").frame.maxX
        }
        switch action {
        case .showViews: return tap(find("view")) ? [] : nil
        case .showOptions(let options): return tap(find(options.property.map { "column:\($0)" } ?? "options")) ? [] : nil
        case .search(let search):
            let field = app.searchFields.firstMatch
            guard tap(field) else { return nil }
            let clear = field.buttons.firstMatch
            if !state.search.isEmpty, clear.waitForExistence(timeout: 2) { clear.tap() }
            if !search.text.isEmpty { field.typeText(search.text) }
            isSearching = true
            return []
        case .resetView: return tap(app.buttons["Reset the view"]) ? [] : nil
        case .saveView: return state.canSave && tap(app.buttons["Save for everyone"]) ? [] : nil
        case .showMore(let more):
            guard case .board(let board) = state.body, let column = board.columns.first(where: { $0.id == more.column }) else { return nil }
            return tap(app.buttons["Show more in \(column.label)"]) ? [] : nil
        case .toggleSection(let toggle): return tap(find("section:\(toggle.section)")) ? [] : nil
        case .openPage(let open): return tap(page(open.page)) ? [] : nil
        case .pressCell(let press):
            if case .table = state.body { return tap(find("cell:\(press.page):\(press.property)")) ? [] : nil }
            return tap(find("check:\(press.page)")) ? [] : nil
        case .newPage(let new):
            guard state.canAdd else { return nil }
            if let section = new.section {
                guard let label = label(of: section) else { return nil }
                return tap(app.buttons["New page in \(label)"].firstMatch) ? [] : nil
            }
            let button = app.buttons["New page in this collection"]
            guard let template = new.template else { return tap(button) ? [] : nil }
            guard let name = state.templates.first(where: { $0.id == template })?.name, button.waitForExistence(timeout: 1) else { return nil }
            button.press(forDuration: 0.8)
            let choice = app.buttons[name]
            guard choice.waitForExistence(timeout: 3) else { return nil }
            choice.tap()
            return []
        case .dropCard(let drop): return drag(drop) ? [] : nil
        case .chooseColumn(let asked): return choose(on: asked) ? [] : nil
        case .showItems(let show): return scroll(to: show.start) ? [] : nil
        case .showPeriod(let show):
            guard case .calendar(let calendar) = state.body, abs(show.period - calendar.period) == 1 else { return nil }
            // A swipe over the days one way, the button the other.
            if show.period < calendar.period { return tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Previous'")).firstMatch) ? [] : nil }
            guard let day = calendar.days.dropFirst(16).first else { return nil }
            find("day:\(day.id)").swipeLeft()
            return []
        case .pickDay(let pick): return tap(find("day:\(pick.day)")) ? [] : nil
        case .newPageOnDay: return tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'New page on'")).firstMatch) ? [] : nil
        default: return nil
        }
    }

    // Until the page at that place is the first on screen, or the last there is.
    private mutating func scroll(to position: Int) -> Bool {
        for _ in 0..<40 {
            guard let now = hand.state(as: CollectionState.self), case .list(let list) = now.body, let snapshot = try? app.snapshot() else { return false }
            let all = Self.rows(snapshot)
            let places = Dictionary(uniqueKeysWithValues: list.rows.map { ("row:\($0.id)", $0.position) })
            let shown = all.filter { places[$0.id] != nil && $0.frame.minY > 90 && $0.frame.maxY < app.frame.maxY }.sorted { $0.frame.minY < $1.frame.minY }
            guard let first = shown.first, let last = shown.last, let at = places[first.id] else { continue }
            isScrolled = at > 0
            let by = position - at
            if abs(by) <= 2 || (by > 0 && places[last.id] == list.total - 1) { return true }
            if by > 12 { app.swipeUp(velocity: by > 60 ? .fast : .slow) } else if by < -12 { app.swipeDown(velocity: by < -60 ? .fast : .slow) } else {
                let origin = app.coordinate(withNormalizedOffset: .zero)
                let distance = max(-300, min(300, CGFloat(by) * first.frame.height))
                origin.withOffset(CGVector(dx: 200, dy: 450 + distance / 2)).press(
                    forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: 200, dy: 450 - distance / 2)), withVelocity: .default, thenHoldForDuration: 0.1)
            }
        }
        return false
    }

    private func page(_ id: String) -> XCUIElement {
        if case .board = state.body { find("card:\(id)") } else { find("row:\(id)") }
    }
    private func label(of section: String) -> String? {
        switch state.body {
        case .board(let board): board.columns.first { $0.id == section }?.label
        case .list(let list): list.sections.first { $0.id == section }?.label
        case .table(let table): table.sections.first { $0.id == section }?.label
        default: nil
        }
    }
    private func choose(on choose: CollectionAction.ChooseColumn) -> Bool {
        guard case .board(let board) = state.body, board.canMove, reach(find("card:\(choose.card)")) else { return false }
        find("card:\(choose.card)").press(forDuration: 0.9)
        let item = app.buttons["Change \(board.groupName)…"]
        guard item.waitForExistence(timeout: 3) else { return false }
        item.tap()
        return true
    }
    private func drag(_ drop: CollectionAction.DropCard) -> Bool {
        guard case .board(let board) = state.body, board.canMove, let to = board.columns.first(where: { $0.id == drop.to }) else { return false }
        let card = find("card:\(drop.card)")
        guard reach(card) else { return false }
        let others = to.cards.filter { $0.id != drop.card }
        // Put down where it was is not a drag to the system.
        if drop.from == drop.to, to.cards.firstIndex(where: { $0.id == drop.card }) == drop.index { return false }
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let head = find("section:\(to.id)")
        guard head.exists else { return false }
        let y: CGFloat
        if drop.index < others.count { y = find("card:\(others[drop.index].id)").frame.minY + 6 }
        else if let last = others.last { y = find("card:\(last.id)").frame.maxY - 4 } else { y = head.frame.maxY + 10 }
        // A column at the side shows only its edge.
        let x = min(head.frame.midX, app.frame.width - 24)
        guard x > 0, head.frame.minX < app.frame.width - 10 else { return false }
        card.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).press(forDuration: 0.5, thenDragTo: origin.withOffset(CGVector(dx: x, dy: y)), withVelocity: .slow, thenHoldForDuration: 0.5)
        return true
    }

    private static func rows(_ root: any XCUIElementSnapshot) -> [(id: String, frame: CGRect)] {
        [(root.identifier, root.frame)] + root.children.flatMap(rows)
    }

    mutating func performed(_ effect: CollectionEffect, _ state: CollectionState, _ hand: Hand) {
        switch effect {
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .editValue: hand.shows("A property", sheet: true)
        case .showOptions: hand.shows("View options", sheet: true)
        case .showViews: hand.shows("Views", sheet: true)
        case .chooseColumn: hand.shows("Move a card", sheet: true)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        // Felt, not seen; read ahead; seen in the period after it.
        case .haptic, .preparePage, .scrollToPeriod, .unknown: break
        }
    }

    func differences(_ state: CollectionState, _ tree: Tree) {
        let (byId, all) = (tree.byId, tree.all)
        func want(_ ok: Bool, _ what: @autoclosure () -> String) { tree.want(ok, what()) }
        func with(_ prefix: String) -> [Tree.Seen] { tree.with(prefix) }
        func has(_ label: String) -> Bool { tree.has(label) }
        func piece(_ wanted: [String], _ prefixes: [String]) { tree.piece(wanted, prefixes) }

        guard state.phase == .ready else {
            want(with("row:").isEmpty && with("card:").isEmpty, "pages are shown while the collection is \(state.phase)")
            if let message = state.message { want(byId["message"]?.label == message, "message: \(byId["message"]?.label ?? "none")") }
            return
        }
        let view = state.views.first { $0.id == state.view }
        // Far down a long list the bar with the view is not drawn.
        if !isScrolled {
            want(byId["view"]?.label == "View: \(view?.name ?? "")", "the view is \(byId["view"]?.label ?? "none")")
            want(byId["view"]?.isEnabled == (state.views.count > 1), "whether views can be chosen")
            want(byId["options"]?.value == state.narrowing.joined(separator: ", "), "narrowing: \(byId["options"]?.value ?? "none")")
        }
        want(has("Reset the view") == state.edited, "whether it can be reset")
        want(has("Save for everyone") == state.canSave, "whether it can be saved")
        // The system puts the bar's buttons away while someone searches.
        if !isSearching { want(has("New page in this collection") == state.canAdd, "whether a page can be made") }

        func said(_ phase: CollectionPhase, _ message: String?) {
            if let message { want(byId["message"]?.label == message, "message: want \(message) have \(byId["message"]?.label ?? "none")") } else { want(byId["message"] == nil, "a message: \(byId["message"]?.label ?? "")") }
            want(has("Loading") == (phase == .loading), "whether it says it loads (\(phase))")
        }
        func sections(_ sections: [CollectionSection], canAdd: Bool) {
            for section in sections {
                guard let seen = byId["section:\(section.id)"] else { continue }
                want(seen.label == "\(section.label), \(section.count)" && seen.value == (section.collapsed ? "collapsed" : "expanded"), "section: \(seen.label) \(seen.value)")
                want(has("New page in \(section.label)") == canAdd, "whether \(section.label) takes a page")
            }
        }
        func order(_ grouped: Bool, _ sections: [CollectionSection], _ rows: [(position: Int, id: String)]) -> [String] {
            guard grouped else { return rows.map { "row:\($0.id)" } }
            return sections.flatMap { section in
                ["section:\(section.id)"] + (section.collapsed ? [] : rows.filter { section.start..<section.start + section.count ~= $0.position }.map { "row:\($0.id)" })
            }
        }
        func rows(_ rows: [CollectionRow], check: CollectionCheck?) {
            for row in rows {
                guard let seen = byId["row:\(row.id)"] else { continue }
                want(seen.label == ([row.title] + row.values.map(\.text)).joined(separator: ", "), "row: want \(row.title) \(row.values.map(\.text)) have \(seen.label)")
                let box = byId["check:\(row.id)"]
                guard let check else { want(box == nil, "a box on \(row.title)"); continue }
                want(box?.label == check.name && box?.value == (row.checked ? "checked" : "not checked"), "box of \(row.title): \(box?.label ?? "none") \(box?.value ?? "")")
                want(box?.isEnabled == state.canAdd, "whether the box of \(row.title) can be pressed")
            }
        }

        switch state.body {
        case .none, .unknown: want(with("row:").isEmpty && with("card:").isEmpty, "pages without a view")
        case .list(let list):
            said(list.phase, list.message)
            piece(order(list.grouped, list.sections, list.rows.map { ($0.position, $0.id) }), ["section:", "row:"])
            sections(list.sections, canAdd: list.canAddToSection)
            rows(list.rows, check: list.check)
        case .table(let table):
            said(table.phase, table.message)
            // Read for a place that no finger has scrolled to.
            if let first = table.rows.first, first.position > 20, with("row:").isEmpty { break }
            piece(order(table.grouped, table.sections, table.rows.map { ($0.position, $0.id) }), ["section:", "row:"])
            sections(table.sections, canAdd: table.canAddToSection)
            want(byId["column:title"]?.label == table.titleName, "the title's column: \(byId["column:title"]?.label ?? "none")")
            let heads = with("column:").filter { $0.id != "column:title" }.sorted { $0.frame.minX < $1.frame.minX }.map(\.id)
            want(heads == table.columns.map { "column:\($0.id)" }, "columns: want \(table.columns.map(\.name)) have \(heads)")
            for column in table.columns {
                let order = column.sorted.map { $0 == .asc ? ", ascending" : ", descending" } ?? ""
                want(byId["column:\(column.id)"]?.label == column.name + order, "column: \(byId["column:\(column.id)"]?.label ?? "none")")
            }
            for row in table.rows {
                guard let seen = byId["row:\(row.id)"] else { continue }
                want(seen.label == row.title, "row: want \(row.title) have \(seen.label)")
                want(row.cells.map(\.id) == table.columns.map(\.key), "cells of \(row.title) are not the columns")
                for (column, cell) in zip(table.columns, row.cells) {
                    guard let seen = byId["cell:\(row.id):\(column.id)"] else { continue }
                    let said = switch column.type {
                    case .checkbox: cell.checked ? "checked" : "not checked"
                    case .button: cell.busy ? "running" : column.button ?? column.name
                    default: cell.values.isEmpty ? "empty" : cell.values.map(\.text).joined(separator: ", ")
                    }
                    want(seen.value == said && seen.label == "\(column.name) of \(row.title)", "\(column.name) of \(row.title): want \(said) have \(seen.label) \(seen.value)")
                    if column.type == .button { want(seen.isEnabled == (column.enabled && !cell.busy), "whether \(column.name) can be pressed") }
                }
            }
        case .board(let board):
            if board.phase == .empty || board.phase == .failed { want(byId["message"]?.label == board.message, "message: \(byId["message"]?.label ?? "none")") }
            let heads = with("section:").sorted { $0.frame.minX < $1.frame.minX }
            want(heads.map(\.id) == board.columns.map { "section:\($0.id)" }, "columns: want \(board.columns.map(\.label)) have \(heads.map(\.label))")
            let cards = with("card:")
            for column in board.columns {
                guard let head = byId["section:\(column.id)"] else { continue }
                want(head.label == "\(column.label), \(column.count)", "column: \(head.label)")
                let here = cards.filter { $0.frame.midX > head.frame.minX - 8 && $0.frame.midX < head.frame.minX + 340 }.sorted { $0.frame.minY < $1.frame.minY }
                want(here.map(\.id) == column.cards.map { "card:\($0.id)" }, "cards of \(column.label): want \(column.cards.map(\.title)) have \(here.map(\.label))")
                for card in column.cards {
                    let label = ([card.title] + card.lines.flatMap { $0.values.map(\.text) }).joined(separator: ", ")
                    want(byId["card:\(card.id)"]?.label == label, "card: want \(label) have \(byId["card:\(card.id)"]?.label ?? "none")")
                }
                let more = all.first { $0.label == "Show more in \(column.label)" }
                want((more?.value ?? "") == (column.more > 0 ? "\(column.more)" : ""), "more of \(column.label): \(more?.value ?? "none")")
                want(has("New page in \(column.label)") == board.canMove, "whether \(column.label) takes a page")
            }
        case .calendar(let calendar):
            said(calendar.phase, calendar.message)
            guard !calendar.days.isEmpty else { break }
            want(byId["period"]?.label == calendar.title, "period: want \(calendar.title) have \(byId["period"]?.label ?? "none")")
            want(byId["selected"]?.label == calendar.selectedLabel, "selected: \(byId["selected"]?.label ?? "none")")
            want(has("New page on \(calendar.selectedLabel)") == calendar.canAdd, "whether the day takes a page")
            want(with("day:").count == calendar.days.count, "\(with("day:").count) days of \(calendar.days.count)")
            for day in calendar.days {
                let seen = byId["day:\(day.id)"]
                let label = ([day.label] + (day.today ? ["today"] : []) + [day.count == 1 ? "1 page" : "\(day.count) pages"]).joined(separator: ", ")
                want(seen?.label == label && seen?.isSelected == (day.id == calendar.selected), "day: want \(label) have \(seen?.label ?? "none") \(seen?.isSelected ?? false)")
            }
            piece(calendar.rows.map { "row:\($0.id)" }, ["row:"])
            rows(calendar.rows, check: calendar.check)
        case .chart(let held):
            if case .hint(let hint)? = held.chart { want(byId["message"]?.label == hint.text, "hint: \(byId["message"]?.label ?? "none")") } else { said(held.phase, held.message) }
            func marks(_ marks: [CollectionMark]) {
                for mark in marks {
                    let seen = byId["mark:\(mark.label)"]
                    want(seen?.label == mark.label && seen?.value == mark.text, "mark: want \(mark.label) \(mark.text) have \(seen?.label ?? "none") \(seen?.value ?? "")")
                }
            }
            switch held.chart {
            case .bars(let bars)?: marks(bars.marks)
            case .columns(let columns)?: marks(columns.marks)
            case .line(let line)?: marks(line.marks)
            case .donut(let donut)?: marks(donut.marks)
            case .number(let number)?: want(all.contains { $0.label.contains(number.text) && $0.label.contains(number.caption) }, "the number")
            case .heatmap(let heat)?: want(byId["heatmap"]?.label == "\(heat.days.count) days with \(heat.unit)", "heatmap: \(byId["heatmap"]?.label ?? "none")")
            case .hint?, .unknown?, nil: break
            }
        }
    }
}
