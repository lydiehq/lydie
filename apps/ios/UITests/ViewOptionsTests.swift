import XCTest

@MainActor
final class ViewOptionsTests: XCTestCase {
    func testAdvanced() throws { try play("viewOptions-advanced", ViewOptionsReading()) }
    func testBoard() throws { try play("viewOptions-board", ViewOptionsReading()) }
    func testColumns() throws { try play("viewOptions-columns", ViewOptionsReading()) }
    func testFilter() throws { try play("viewOptions-filter", ViewOptionsReading()) }
    func testGrouping() throws { try play("viewOptions-grouping", ViewOptionsReading()) }
    func testProperty() throws { try play("viewOptions-property", ViewOptionsReading()) }
    func testSave() throws { try play("viewOptions-save", ViewOptionsReading()) }
    func testSort() throws { try play("viewOptions-sort", ViewOptionsReading()) }
    func testValues() throws { try play("viewOptions-values", ViewOptionsReading()) }
}

@MainActor
private struct ViewOptionsReading: Reading {
    // A field keeps what is typed, which State does not say again: by the condition it is of.
    private var typed: (key: String, text: String)?

    mutating func perform(_ action: ViewOptionsAction, _ state: ViewOptionsState, _ hand: Hand) -> [String]? {
        let app = hand.app
        func tap(_ id: String) -> [String]? { hand.find(id).exists && hand.find(id).isEnabled && hand.tap(hand.find(id)) ? [] : nil }
        switch action {
        case .goBack:
            guard state.canGoBack else { return nil }
            let back = app.buttons["BackButton"]
            guard back.waitForExistence(timeout: 2) else { return nil }
            back.tap()
            return []
        case .addFilter: return tap("addFilter")
        case .addSort: return tap("addSort")
        case .openColumns: return tap("columns")
        case .openGrouping: return tap("grouping")
        case .pickProperty(let pick): return tap("property:\(pick.property)")
        case .openFilter(let open): return tap("filter:\(open.index)")
        case .removeFilter(let remove): return swipeAway("filter:\(remove.index)", hand)
        case .filterProperty: return tap("filter")
        case .turnSort(let turn): return tap("sort:\(turn.property)")
        case .removeSort(let remove): return tap("remove:sort:\(remove.property)")
        case .sortProperty(let sort): return tap("sort:\(sort.direction.rawValue)")
        case .pickOperator(let pick):
            guard case .condition(let page)? = state.page, let label = page.operators.first(where: { $0.id == pick.operator })?.label, hand.tap(hand.find("operator")) else { return nil }
            let item = app.buttons[label].firstMatch
            guard item.waitForExistence(timeout: 3) else { return nil }
            item.tap()
            return []
        case .pickValue(let pick): return tap("choice:\(pick.value)")
        case .pickDay(let pick): return Days.tap(pick.day, hand) ? [] : nil
        case .typeValue(let type):
            guard case .condition(let page)? = state.page else { return nil }
            let field = app.textFields["field"]
            guard hand.tap(field) else { return nil }
            field.typeText(type.text)
            typed = (page.key, type.text)
            return []
        case .removeCondition: return tap("removeCondition")
        case .showColumn(let show): return flip(app.switches["arranged:\(show.property)"], hand) ? [] : nil
        case .showGroup(let show): return flip(app.switches["arranged:\(show.group)"], hand) ? [] : nil
        case .placeColumn(let place): return drag(place.property, before: place.before, state, hand)
        case .placeGroup(let place): return drag(place.group, before: place.before, state, hand)
        case .groupBy(let by): return tap("by:\(by.property ?? "")")
        case .pickBucket(let pick):
            guard case .grouping(let page)? = state.page, let label = page.buckets.first(where: { $0.id == pick.bucket })?.label else { return nil }
            return hand.tap(app.segmentedControls.buttons[label]) ? [] : nil
        case .pickDirection(let pick):
            guard case .grouping(let page)? = state.page, let label = page.directions.first(where: { $0.id == pick.direction })?.label else { return nil }
            return hand.tap(app.segmentedControls.buttons[label]) ? [] : nil
        case .toggleEmpty: return flip(app.switches["hidesEmpty"], hand) ? [] : nil
        case .saveView: return tap("save")
        case .resetView: return tap("reset")
        // Said by VoiceOver's actions, which a test has no way to: a finger drags.
        case .stepColumn, .stepGroup, .unknown: return nil
        }
    }

    private func swipeAway(_ id: String, _ hand: Hand) -> [String]? {
        guard hand.reach(hand.find(id)) else { return nil }
        hand.find(id).swipeLeft(velocity: .slow)
        let button = hand.app.buttons["Remove"]
        guard button.waitForExistence(timeout: 3) else { return nil }
        button.tap()
        return []
    }

    private func drag(_ id: String, before: String?, _ state: ViewOptionsState, _ hand: Hand) -> [String]? {
        let entries = arranged(state)
        guard let entry = entries.first(where: { $0.id == id }), entry.canMoveUp || entry.canMoveDown, let last = entries.last,
            // The list takes nothing over a row that stands still, as the title does.
            entries.first(where: { $0.id == before })?.canToggle ?? true
        else { return nil }
        let row = hand.find("arranged:\(id)")
        let target = hand.find("arranged:\(before ?? last.id)")
        guard hand.reach(row), hand.reach(target), row.exists else { return nil }
        let origin = hand.app.coordinate(withNormalizedOffset: .zero)
        let x = hand.app.frame.maxX - 28
        let isDown = row.frame.minY < target.frame.minY
        let y = before == nil ? target.frame.maxY + 6 : isDown ? target.frame.minY - 6 : target.frame.minY + 4
        origin.withOffset(CGVector(dx: x, dy: row.frame.midY)).press(
            forDuration: 0.5, thenDragTo: origin.withOffset(CGVector(dx: x, dy: y)), withVelocity: .slow, thenHoldForDuration: 0.4)
        return []
    }
    private func arranged(_ state: ViewOptionsState) -> [ViewOptionsArranged] {
        switch state.page {
        case .columns(let page)?: page.columns
        case .grouping(let page)?: page.groups
        default: []
        }
    }

    func performed(_ effect: ViewOptionsEffect, _: ViewOptionsState, _ hand: Hand) {
        switch effect {
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: ViewOptionsState, _ seen: Tree) {
        func label(_ id: String, _ want: String?) { seen.want(seen.byId[id]?.label == want, "\(id): want \(want ?? "none") have \(seen.byId[id]?.label ?? "none")") }
        func row(_ id: String, _ want: String, _ isSelected: Bool = false) {
            let have = seen.byId[id]
            seen.want(have?.label == want && have?.isSelected == isSelected, "\(id): want \(want) \(isSelected) have \(have?.label ?? "none") \(have?.isSelected ?? false)")
        }
        func rows(_ entries: [ViewOptionsArranged]) {
            seen.piece(entries.map { "arranged:\($0.id)" }, ["arranged:"])
            for entry in entries {
                guard let have = seen.byId["arranged:\(entry.id)"] else { continue }
                seen.want(have.label == entry.label && have.value == (entry.shown ? "1" : "0") && have.isEnabled == entry.canToggle, "arranged: want \(entry.label) \(entry.shown) \(entry.canToggle) have \(have.label) \(have.value) \(have.isEnabled)")
                let handle = seen.all.contains { $0.label.hasPrefix("Reorder") && abs($0.frame.midY - have.frame.midY) < 12 }
                seen.want(handle == (entry.canMoveUp || entry.canMoveDown), "whether \(entry.label) can be dragged: \(handle)")
            }
        }
        func parts(_ all: [(label: String, isSelected: Bool)]) {
            for part in all {
                let have = seen.all.filter { $0.label == part.label && $0.id.isEmpty }
                seen.want(!have.isEmpty && have.contains(where: \.isSelected) == part.isSelected, "\(part.label): want \(part.isSelected) have \(have.map(\.isSelected))")
            }
        }
        seen.want(seen.has(state.title), "the title \(state.title)")
        guard let page = state.page else { return label("message", state.message) }
        switch page {
        case .all(let page):
            seen.piece(page.filters.map { "filter:\($0.index)" }, ["filter:"])
            for filter in page.filters {
                label("filter:\(filter.index)", filter.label)
                seen.want(seen.byId["filter:\(filter.index)"]?.isEnabled == filter.editable, "whether \(filter.label) can be changed")
            }
            seen.want((seen.byId["addFilter"] != nil) == page.canAddFilter, "whether a filter can be added")
            label("filterNote", page.filterNote)
            seen.piece(page.sorts.map { "sort:\($0.property)" }, ["sort:"])
            for sort in page.sorts { label("sort:\(sort.property)", sort.label) }
            label("columns", page.properties)
            label("grouping", page.grouping)
            seen.want((seen.byId["reset"] != nil) == (state.edited != nil), "whether it can be reset")
            seen.want((seen.byId["save"] != nil) == (state.edited?.canSave ?? false), "whether it can be saved")
            if let edited = state.edited, edited.canSave { seen.want(seen.byId["save"]?.isEnabled == !edited.saving, "whether it says it is saving") }
        case .properties(let page):
            seen.piece(page.properties.map { "property:\($0.id)" }, ["property:"])
            for property in page.properties { row("property:\(property.id)", property.name) }
        case .columns(let page): rows(page.columns)
        case .grouping(let page):
            seen.want(seen.has(page.heading), "the heading \(page.heading)")
            if let nothing = page.nothing { row("by:", nothing.label, nothing.selected) } else { seen.want(seen.byId["by:"] == nil, "no groups at all is offered") }
            for property in page.properties { row("by:\(property.id)", property.name, property.selected) }
            parts(page.buckets.map { ($0.label, $0.selected) })
            parts(page.directions.map { ($0.label, $0.selected) })
            seen.want(seen.byId["hidesEmpty"].map { $0.value == "1" } == page.hidesEmpty, "hides empty: \(seen.byId["hidesEmpty"]?.value ?? "none")")
            rows(page.groups)
        case .property(let page):
            seen.want((seen.byId["sort:asc"] != nil) == page.canSort, "whether it can be sorted by")
            if page.canSort {
                row("sort:asc", "Sort ascending", page.sorted == .asc)
                row("sort:desc", "Sort descending", page.sorted == .desc)
            }
            label("filter", page.filter)
        case .condition(let page):
            if page.operators.count > 1, let now = page.operators.first(where: \.selected) {
                seen.want(seen.all.contains { $0.label == now.label || $0.value == now.label || $0.label.hasSuffix(", \(now.label)") }, "the operator \(now.label): \(seen.byId["operator"]?.label ?? "none") \(seen.byId["operator"]?.value ?? "")")
            }
            seen.want((seen.byId["removeCondition"] != nil) == page.canRemove, "whether it can be removed")
            let field = seen.byId["field"]
            switch page.value {
            case .none, .unknown: seen.want(field == nil && seen.with("choice:").isEmpty, "something to compare with")
            case .choices(let value):
                seen.piece(value.choices.map { "choice:\($0.id)" }, ["choice:"])
                for choice in value.choices { row("choice:\(choice.id)", choice.label, choice.selected) }
                if let day = value.day { Days.differences(from: day.selected, to: nil, seen) }
            case .text(let value):
                let text = typed.flatMap { $0.key == page.key ? $0.text : nil } ?? value.text
                seen.want(field?.label == value.label && (field?.value == text || (text.isEmpty && field?.value == value.placeholder)), "field: want \(value.label) \(text) have \(field?.label ?? "none") \(field?.value ?? "")")
            }
        case .unknown: break
        }
    }
}
