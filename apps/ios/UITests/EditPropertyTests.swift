import XCTest

@MainActor
final class EditPropertyTests: XCTestCase {
    func testDate() throws { try play("editProperty-date", EditPropertyReading()) }
    func testOption() throws { try play("editProperty-option", EditPropertyReading()) }
    func testPeople() throws { try play("editProperty-people", EditPropertyReading()) }
    func testRelation() throws { try play("editProperty-relation", EditPropertyReading()) }
    func testTags() throws { try play("editProperty-tags", EditPropertyReading()) }
    func testText() throws { try play("editProperty-text", EditPropertyReading()) }
    func testTime() throws { try play("editProperty-time", EditPropertyReading()) }
}

// The system's calendar, by the day as State has it (Screens/EditProperty/DaysPicker.swift).
@MainActor
enum Days {
    private static let format = says { $0.dateFormat = "yyyy-MM-dd" }
    // In the words and the order of the phone's own region.
    private static let label = says { $0.setLocalizedDateFormatFromTemplate("EEEEMMMMd") }
    private static func says(_ set: (DateFormatter) -> Void) -> DateFormatter {
        let says = DateFormatter()
        says.timeZone = .gmt
        set(says)
        return says
    }
    private static func say(_ day: String) -> String { format.date(from: day).map(label.string) ?? "" }

    static func tap(_ day: String, _ hand: Hand) -> Bool {
        let app = hand.app
        let cell = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR label ENDSWITH %@", say(day), ", " + say(day))).firstMatch
        for _ in 0..<3 where !cell.exists {
            app.buttons["DatePicker.NextMonth"].firstMatch.tap()
            Thread.sleep(forTimeInterval: 0.6)
        }
        return cell.exists && hand.tap(cell)
    }

    // The days that look picked are those from the first to the last, of the month on screen.
    static func differences(from: String?, to: String?, _ seen: Tree) {
        let picked = seen.all.filter { $0.isSelected && $0.label.contains(", ") && $0.id.isEmpty }
        guard let from, let first = format.date(from: from) else { return seen.want(picked.isEmpty, "no day is picked, but \(picked.map(\.label))") }
        let last = to.flatMap(format.date) ?? first
        let days = stride(from: first.timeIntervalSince1970, through: last.timeIntervalSince1970, by: 86_400).map { format.string(from: Date(timeIntervalSince1970: $0)) }
        for each in picked { seen.want(days.contains { each.label.hasSuffix(say($0)) }, "\(each.label) is not from \(from) to \(to ?? from)") }
        seen.want(days.contains { day in picked.contains { $0.label.hasSuffix(say(day)) } }, "no day of \(from) to \(to ?? from) is picked")
    }
}

@MainActor
private struct EditPropertyReading: Reading {
    // How often the sheet would have closed.
    private var closed = 0
    private var search = ""

    mutating func perform(_ action: EditPropertyAction, _ state: EditPropertyState, _ hand: Hand) -> [String]? {
        let app = hand.app
        switch action {
        case .search(let next):
            let field = app.searchFields.firstMatch
            guard hand.tap(field) else { return nil }
            let clear = field.buttons.firstMatch
            if !search.isEmpty, clear.waitForExistence(timeout: 2) { clear.tap() }
            field.typeText(next.text)
            search = next.text
            return []
        case .pickChoice(let pick): return hand.tap(hand.find("choice:\(pick.choice)")) ? [] : nil
        case .createChoice: return hand.tap(hand.find("create")) ? [] : nil
        case .toggleOther: return hand.tap(hand.find("other")) ? [] : nil
        case .pickDay(let pick): return Days.tap(pick.day, hand) ? [] : nil
        case .pickToday: return hand.tap(hand.find("today")) ? [] : nil
        case .pickEnd(let pick): return hand.tap(app.segmentedControls.buttons[pick.end == .start ? "Start" : "End"]) ? [] : nil
        case .setRanged: return flip(app.switches["ranged"], hand) ? [] : nil
        case .clear: return hand.tap(hand.find("clear")) ? [] : nil
        case .typeTime(let time):
            // The wheel says a time as State does, and turns one part at a time.
            guard case .date(let date)? = state.editor, let now = date.times.first(where: { $0.end == time.end }), now.enabled, time.text.count == 5, time.text.prefix(3) == now.text.prefix(3),
                hand.tap(hand.find("time:\(time.end.rawValue)").buttons.firstMatch), app.pickerWheels.element(boundBy: 1).waitForExistence(timeout: 3)
            else { return nil }
            app.pickerWheels.element(boundBy: 1).adjust(toPickerWheelValue: String(time.text.suffix(2)))
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
            return []
        case .writeText(let write):
            let field = app.textFields["field"]
            guard field.waitForExistence(timeout: 2) else { return nil }
            if !app.keyboards.firstMatch.exists { field.tap() }
            let old = field.value as? String ?? ""
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + write.text + "\n")
            return []
        case .unknown: return nil
        }
    }

    mutating func performed(_ effect: EditPropertyEffect, _: EditPropertyState, _ hand: Hand) {
        switch effect {
        case .close: closed += 1
        case .toast(let toast): hand.showsToast(toast.message, toast.detail)
        case .unknown: break
        }
    }

    func differences(_ state: EditPropertyState, _ seen: Tree) {
        seen.want(seen.byId["closed"]?.label == "\(closed)", "closed: want \(closed) have \(seen.byId["closed"]?.label ?? "none")")
        // The system puts the bar away while someone searches.
        seen.want(state.title.isEmpty || !search.isEmpty || seen.has(state.title), "the title \(state.title)")
        func message(_ text: String?) { seen.want(seen.byId["message"]?.label == text, "message: want \(text ?? "none") have \(seen.byId["message"]?.label ?? "none")") }
        guard let editor = state.editor else { return message(state.message) }
        switch editor {
        case .choices(let list):
            message(list.note)
            seen.piece(list.choices.map { "choice:\($0.id)" }, ["choice:"])
            for choice in list.choices {
                let row = seen.byId["choice:\(choice.id)"]
                seen.want(row?.label == choice.label && row?.isSelected == choice.selected, "choice: want \(choice.label) \(choice.selected) have \(row?.label ?? "none") \(row?.isSelected ?? false)")
                if let heading = choice.heading { seen.want(seen.has(heading), "the heading \(heading)") }
            }
            seen.want(seen.byId["create"]?.label == list.create, "create: want \(list.create ?? "none") have \(seen.byId["create"]?.label ?? "none")")
            seen.want(seen.byId["other"]?.label == list.other, "other: want \(list.other ?? "none") have \(seen.byId["other"]?.label ?? "none")")
        case .date(let date):
            Days.differences(from: date.from, to: date.to, seen)
            for (end, label) in [(EditPropertyEnd.start, "Start"), (.end, "End")] {
                // Not the title, which can be the same word.
                let part = seen.all.first { $0.label == label && $0.frame.minY > 100 }
                seen.want(part.map(\.isSelected) == date.end.map { $0 == end }, "\(label): \(part.map { "\($0.isSelected)" } ?? "none")")
            }
            for time in date.times {
                let row = seen.byId["time:\(time.end.rawValue)"]
                seen.want(row != nil && seen.all.contains { $0.label.contains(time.label) }, "the time \(time.label)")
                let clock = time.text.split(separator: ":").compactMap { Int($0) }
                if clock.count == 2 {
                    let said = plain(Self.clock.string(from: Date(timeIntervalSince1970: Double(clock[0] * 3_600 + clock[1] * 60))))
                    seen.want(seen.all.contains { plain($0.value) == said }, "the time \(said)")
                }
            }
            seen.want(seen.byId["note"]?.label == date.note, "note: want \(date.note ?? "none") have \(seen.byId["note"]?.label ?? "none")")
            seen.want(seen.byId["ranged"].map { $0.value == "1" } == date.ranged, "ranged: want \(String(describing: date.ranged)) have \(seen.byId["ranged"]?.value ?? "none")")
            seen.want((seen.byId["clear"] != nil) == date.canClear, "whether it can be cleared")
        case .text(let text): seen.want(seen.byId["field"]?.value == text.text || (text.text.isEmpty && seen.byId["field"]?.value == "Empty"), "field: want \(text.text) have \(seen.byId["field"]?.value ?? "none")")
        case .none(let none): message(none.note)
        case .unknown: break
        }
    }
    private static let clock: DateFormatter = {
        let clock = DateFormatter()
        (clock.timeZone, clock.dateStyle, clock.timeStyle) = (.gmt, .none, .short)
        return clock
    }()
    // The system puts a narrow space before "AM".
    private func plain(_ text: String) -> String { text.replacingOccurrences(of: "\u{202f}", with: " ") }
}

// A switch is as wide as its row; only its end takes a tap.
@MainActor
func flip(_ row: XCUIElement, _ hand: Hand) -> Bool {
    guard hand.reach(row), row.isEnabled else { return false }
    let inner = row.switches.firstMatch
    if inner.exists { inner.tap() } else { row.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap() }
    return true
}
