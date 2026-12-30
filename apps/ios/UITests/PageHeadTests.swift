import XCTest

@MainActor
final class PageHeadTests: XCTestCase {
    func testCover() throws { try play("pageHead-cover", PageHeadReading()) }
    func testLoading() throws { try play("pageHead-loading", PageHeadReading()) }
    func testMany() throws { try play("pageHead-many", PageHeadReading()) }
    func testProperties() throws { try play("pageHead-properties", PageHeadReading()) }
    func testReadOnly() throws { try play("pageHead-read-only", PageHeadReading()) }
    func testTitle() throws { try play("pageHead-title", PageHeadReading()) }
}
@MainActor
final class PagePropertiesTests: XCTestCase {
    func testAll() throws { try play("pageProperties-all", PagePropertiesReading()) }
}

@MainActor
private func write(_ text: String, into field: XCUIElement, _ hand: Hand) -> Bool {
    guard hand.tap(field) else { return false }
    let held = field.value as? String ?? ""
    if !held.isEmpty, held != field.placeholderValue {
        // The caret goes to the end, wherever the tap was.
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count))
    }
    if !text.isEmpty { field.typeText(text) }
    return true
}

@MainActor
private func press(_ id: String, _ lines: [LydiePropertyLine], _ hand: Hand) -> [String]? {
    guard let line = lines.first(where: { $0.id == id }), line.enabled, !line.busy, [.toggle, .run, .open].contains(line.edit) else { return nil }
    return hand.tap(hand.find("property:\(id)")) ? [] : nil
}
@MainActor
private func write(_ id: String, _ text: String, _ lines: [LydiePropertyLine], _ hand: Hand) -> [String]? {
    guard let line = lines.first(where: { $0.id == id }), line.edit == .type, line.type != .text, write(text, into: hand.find("property:\(id)"), hand) else { return nil }
    hand.find("property:\(id)").typeText("\n")
    return []
}
@MainActor
private func compare(_ lines: [LydiePropertyLine], _ seen: Tree) {
    for line in lines {
        guard let row = seen.byId["property:\(line.id)"] else { seen.want(false, "the property \(line.name)"); continue }
        let words = line.values.map(\.text).joined(separator: ", ")
        switch line.edit {
        case .toggle: seen.want(row.label == line.name && row.value == (line.checked ? "checked" : "not checked"), "\(line.name): \(row.label) \(row.value)")
        case .run: seen.want(row.label == line.button ?? line.name && row.value == (line.busy ? "running" : ""), "the button \(line.name): \(row.label) \(row.value)")
        case .type: seen.want(row.value == words || (words.isEmpty && row.value == "Empty"), "\(line.name): want \(words) have \(row.value)")
        default: seen.want(row.label == "\(line.name): \(words.isEmpty ? "Empty" : words)", "\(line.name): want \(words) have \(row.label)")
        }
        seen.want((seen.byId["open:\(line.id)"] != nil) == line.link, "whether \(line.name) is an address")
    }
}

@MainActor
private struct PageHeadReading: Reading {
    func perform(_ action: PageHeadAction, _ state: PageHeadState, _ hand: Hand) -> [String]? {
        switch action {
        // A keyboard's Return ends a title.
        case .typeTitle(let type): return state.canEdit && !type.text.contains("\n") && write(type.text, into: hand.find("title"), hand) ? [] : nil
        case .leaveTitle:
            guard hand.app.keyboards.count > 0 else { return nil }
            hand.find("title").typeText("\n")
            return []
        case .pressProperty(let press_): return press(press_.property, state.properties, hand)
        case .writeProperty(let write_): return write(write_.property, write_.text, state.properties, hand)
        case .openAddress(let open): return hand.tap(hand.find("open:\(open.property)")) ? [] : nil
        case .showProperties: return hand.tap(hand.find("more properties")) ? [] : nil
        case .newPageInside: return state.canAddInside && hand.tap(hand.app.buttons["New page inside"]) ? [] : nil
        // The menu opens in place.
        case .openMenu, .unknown: return nil
        }
    }

    func performed(_ effect: PageHeadEffect, _: PageHeadState, _ hand: Hand) {
        switch effect {
        case .editProperty: hand.shows("A property", sheet: true)
        case .showProperties: hand.shows("Properties", sheet: true)
        case .openPage(let open): hand.shows("page:\(open.page)", sheet: false)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .openAddress, .openMenu, .haptic, .unknown: break
        }
    }

    func differences(_ state: PageHeadState, _ seen: Tree) {
        guard state.phase == .ready else {
            seen.want(seen.byId["title"] == nil, "a title while there is none")
            return seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none")")
        }
        let title = seen.byId["title"]
        if state.canEdit { seen.want(title?.value == state.titleText || (state.titleText.isEmpty && title?.value == state.placeholder), "title: want \(state.titleText) have \(title?.value ?? "none")") } else {
            seen.want(title?.label == state.title, "title: want \(state.title) have \(title?.label ?? "none")")
        }
        seen.want((seen.byId["icon"] != nil) == (state.icon != nil), "whether there is an icon")
        let cover: String? = switch state.cover {
        case .fill(let fill): fill.fill
        case .image(let image): image.image
        case .unknown, nil: nil
        }
        seen.want(seen.byId["cover"]?.value == cover, "cover: want \(cover ?? "none") have \(seen.byId["cover"]?.value ?? "none")")
        seen.want(seen.has("New page inside") == state.canAddInside, "whether a page can be made inside")
        if let inside = state.inside { seen.want(seen.has("In \(inside)") || seen.has(state.title), "what it is in: \(inside)") }
        seen.want(seen.byId["more properties"]?.label == state.more, "more: want \(state.more ?? "none")")
        compare(state.properties, seen)
    }
}

@MainActor
private struct PagePropertiesReading: Reading {
    func perform(_ action: PagePropertiesAction, _ state: PagePropertiesState, _ hand: Hand) -> [String]? {
        switch action {
        case .pressProperty(let press_): press(press_.property, state.properties, hand)
        case .writeProperty(let write_): write(write_.property, write_.text, state.properties, hand)
        case .openAddress(let open): hand.tap(hand.find("open:\(open.property)")) ? [] : nil
        case .unknown: nil
        }
    }
    func performed(_ effect: PagePropertiesEffect, _: PagePropertiesState, _ hand: Hand) {
        switch effect {
        case .editProperty: hand.shows("A property", sheet: true)
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .openAddress, .unknown: break
        }
    }
    func differences(_ state: PagePropertiesState, _ seen: Tree) {
        seen.want(seen.byId["message"]?.label == state.message, "message: want \(state.message ?? "none") have \(seen.byId["message"]?.label ?? "none")")
        compare(state.properties, seen)
    }
}
