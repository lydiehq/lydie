import XCTest

// Plays recordings of the contracts on the real screens: a step a person can do is done with a finger, the
// others are asked of the app (Sources/LydieApp/Harness/Replay.swift), which also holds the core's State
// against the recording's. After each, what the accessibility tree shows is held against that State.
// A screen has a file of its own beside this one, with a `Reading` of it; `replay.sh` runs them.
@MainActor
protocol Reading {
    associatedtype State: Decodable
    associatedtype Action: Decodable
    associatedtype Effect: Decodable
    // Does it with a finger, and answers the effects of getting there besides the step's own; nil when a
    // person could not, or this test cannot.
    mutating func perform(_ action: Action, _ state: State, _ hand: Hand) -> [String]?
    // That an effect reached the platform; then whatever it opened is put away again.
    mutating func performed(_ effect: Effect, _ state: State, _ hand: Hand)
    // What the tree shows otherwise than State says.
    func differences(_ state: State, _ seen: Tree)
}

@MainActor
func play<R: Reading>(_ name: String, _ reading: R) throws {
    var reading = reading
    let recordings = URL(fileURLWithPath: ProcessInfo.processInfo.environment["RECORDINGS"]!)
    let recording = try JSONDecoder().decode(Recording.self, from: Data(contentsOf: recordings.appendingPathComponent("\(name).json")))
    let folder = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("replay-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let hand = Hand(folder: folder)
    hand.app.launchArguments = ["-replay", name, recordings.path, folder.path]
    hand.app.launchEnvironment = ["JSC_useJIT": "false"]
    hand.app.launch()

    func state(_ value: JSONValue) throws -> R.State { try value.decoded(as: R.State.self) }
    // Motion has to end first: a second look when the first finds something.
    func look(_ at: String, _ value: JSONValue) throws {
        var found: [String] = []
        for wait in [0, 0.5, 1.5] {
            Thread.sleep(forTimeInterval: wait)
            let seen = Tree(try hand.app.snapshot())
            reading.differences(try state(value), seen)
            hand.compared += seen.compared
            found = seen.wrong
            if found.isEmpty { return }
        }
        for each in found.prefix(4) { hand.note("\(at): \(each)") }
    }

    var now = try hand.ask("did", step: -1, named: "start")
    try look("start", now)
    var byHand = 0
    for (index, step) in recording.steps.enumerated() {
        let at = "step \(index + 1) \(step.action.flatMap { $0.field("type") } ?? step.do)"
        // The screen scrolls there and says `showPeriod` by itself, which the recording has as the next step.
        let ahead = step.expect.effects.contains { $0.field("type") == "scrollToPeriod" }
        if let action = step.action, let besides = reading.perform(try action.decoded(as: R.Action.self), try state(now), hand) {
            byHand += 1
            now = try hand.ask("did", step: index, besides: besides, own: action.field("type") == "showItems", ahead: ahead, named: at)
        } else { now = try hand.ask("do", step: index, named: at) }
        // A toast goes by itself, so before what opens a place and has to come back.
        for effect in step.expect.effects.sorted(by: { $0.field("type") == "toast" && $1.field("type") != "toast" }) {
            hand.at = at
            reading.performed(try effect.decoded(as: R.Effect.self), try state(now), hand)
        }
        if !ahead { try look(at, now) }
    }
    hand.app.terminate()
    print("REPLAY \(hand.wrong.isEmpty ? "pass" : "FAIL") \(name): \(recording.steps.count) steps, \(byHand) by hand, \(hand.compared) things compared")
    for each in hand.wrong { print("REPLAY   \(name) \(each)") }
    XCTAssert(hand.wrong.isEmpty, hand.wrong.joined(separator: "\n"))
}

private struct Recording: Decodable {
    struct Expect: Decodable { let effects: [JSONValue] }
    struct Step: Decodable {
        let `do`: String
        let action: JSONValue?
        let expect: Expect
    }
    let steps: [Step]
}
private struct Ask: Encodable { let what: String, step: Int, besides: [String], ahead: Bool, own: Bool }
private struct Answer: Decodable { let state: JSONValue, wrong: [String] }

extension JSONValue {
    fileprivate func field(_ key: String) -> String? {
        if case .object(let fields) = self, case .string(let text)? = fields[key] { text } else { nil }
    }
}

// A finger on the app, and the way to ask it for what a finger cannot do.
@MainActor
final class Hand {
    let app = XCUIApplication(bundleIdentifier: "co.lydie.app")
    fileprivate(set) var wrong: [String] = []
    fileprivate var compared = 0
    fileprivate var at = ""
    private let folder: URL
    private var asked = 0
    // Where a table's titles stand still: what is under them cannot be touched.
    var leftEdge: (XCUIElement) -> CGFloat = { _ in 12 }

    fileprivate init(folder: URL) { self.folder = folder }

    func note(_ what: String) { wrong.append(String(what.prefix(900))) }
    func wants(_ element: XCUIElement, _ what: String) {
        compared += 1
        if !element.waitForExistence(timeout: 4) { note("\(at): \(what) did not show") }
    }

    fileprivate func ask(_ what: String, step: Int, besides: [String] = [], own: Bool = false, ahead: Bool = false, named: String) throws -> JSONValue {
        let data = try JSONEncoder().encode(Ask(what: what, step: step, besides: ["preparePage"] + besides, ahead: ahead, own: own))
        try data.write(to: folder.appendingPathComponent("ask-\(asked).json"), options: .atomic)
        let file = folder.appendingPathComponent("answer-\(asked).json")
        let deadline = Date().addingTimeInterval(60)
        while !FileManager.default.fileExists(atPath: file.path) {
            guard Date() < deadline else { throw NSError(domain: "replay", code: 1, userInfo: [NSLocalizedDescriptionKey: "\(named): the app did not answer"]) }
            Thread.sleep(forTimeInterval: 0.02)
        }
        asked += 1
        let answer = try JSONDecoder().decode(Answer.self, from: Data(contentsOf: file))
        for each in answer.wrong { note("\(named): \(each)") }
        return answer.state
    }
    // The core's State now, in the middle of a gesture of several parts.
    func state<State: Decodable>(as: State.Type) -> State? { try? ask("look", step: -1, named: "looking").decoded(as: State.self) }

    func find(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    // Whether its middle can be touched: under the bars, and in a table beside the titles, which stand still.
    func isIn(_ element: XCUIElement) -> Bool {
        guard element.exists else { return false }
        let (frame, screen) = (element.frame, app.frame)
        let keyboard = app.keyboards.firstMatch
        // The search field floats over the end of a list, and its glass takes touches beside it.
        let search = app.searchFields.firstMatch
        let floats = search.exists && search.frame.minY > screen.midY
        let bottom = keyboard.exists ? keyboard.frame.minY : floats ? search.frame.minY - 44 : screen.maxY - 40
        return !frame.isEmpty && frame.midX > left(of: element) && frame.midX < screen.maxX - 12 && frame.midY > 70 && frame.midY < bottom
    }
    func left(of element: XCUIElement) -> CGFloat {
        leftEdge(element)
    }

    // Scrolls until it is there to touch.
    func reach(_ element: XCUIElement) -> Bool {
        _ = element.waitForExistence(timeout: 1)
        for _ in 0..<12 {
            if isIn(element) { return true }
            // Of what the keyboard leaves: a drag that begins on it scrolls nothing.
            let keyboard = app.keyboards.firstMatch
            let middle = CGPoint(x: app.frame.midX, y: keyboard.exists ? (keyboard.frame.minY + 90) / 2 : app.frame.midY)
            let most = keyboard.exists ? 140.0 : 260.0
            var by = CGVector(dx: 0, dy: -most)
            if element.exists, !element.frame.isEmpty {
                let frame = element.frame
                let x = middle.x + (left(of: element) - 12) / 2 - frame.midX
                by = frame.midX < left(of: element) || frame.midX > app.frame.maxX - 12
                    ? CGVector(dx: max(-280, min(280, x)), dy: 0) : CGVector(dx: 0, dy: max(-most, min(most, middle.y - frame.midY)))
            }
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let from = CGPoint(x: middle.x - by.dx / 2, y: middle.y - by.dy / 2)
            origin.withOffset(CGVector(dx: from.x, dy: from.y)).press(
                forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: from.x + by.dx, dy: from.y + by.dy)), withVelocity: .default, thenHoldForDuration: 0.1)
        }
        return false
    }

    func tap(_ element: XCUIElement) -> Bool {
        guard reach(element) else { return false }
        element.tap()
        return true
    }


    // Back from a page or another place that was gone to.
    func goBack() {
        app.navigationBars.buttons.element(boundBy: 0).tap()
        Thread.sleep(forTimeInterval: 0.4)
    }
    func putAwaySheet() {
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        top.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)), withVelocity: .fast, thenHoldForDuration: 0)
        Thread.sleep(forTimeInterval: 0.6)
    }
    // A sheet or a place that is not built yet, or that is another contract's.
    func shows(_ place: String, sheet: Bool) {
        wants(find("unbuilt:\(place)"), place)
        if sheet { putAwaySheet() } else { goBack() }
    }
    func showsToast(_ message: String, _ detail: String?) {
        let card = find("toast")
        wants(card, "the toast")
        if card.exists, !card.label.contains(message) || !(detail.map(card.label.contains) ?? true) { note("\(at): the toast says \(card.label)") }
    }
}

// What the accessibility tree has.
final class Tree {
    struct Seen {
        let id: String, label: String, value: String, frame: CGRect, isEnabled: Bool, isSelected: Bool
    }
    let all: [Seen]
    let byId: [String: Seen]
    fileprivate private(set) var wrong: [String] = []
    fileprivate private(set) var compared = 0

    fileprivate init(_ root: any XCUIElementSnapshot) {
        var all: [Seen] = []
        func walk(_ node: any XCUIElementSnapshot) {
            all.append(Seen(id: node.identifier, label: node.label, value: node.value as? String ?? "", frame: node.frame, isEnabled: node.isEnabled, isSelected: node.isSelected))
            for child in node.children { walk(child) }
        }
        walk(root)
        self.all = all
        byId = Dictionary(all.filter { !$0.id.isEmpty }.map { ($0.id, $0) }) { first, _ in first }
    }

    func want(_ ok: Bool, _ what: @autoclosure () -> String) {
        compared += 1
        if !ok { wrong.append(what()) }
    }
    func with(_ prefix: String) -> [Seen] {
        var ids = Set<String>()
        return all.filter { $0.id.hasPrefix(prefix) && ids.insert($0.id).inserted }
    }
    func has(_ label: String) -> Bool { all.contains { $0.label == label } }
    // What is on screen of a list is a piece of it, without a hole.
    func piece(_ wanted: [String], _ prefixes: [String]) {
        let shown = prefixes.flatMap(with).sorted { $0.frame.minY < $1.frame.minY }.map(\.id)
        guard let first = shown.first else { return want(wanted.isEmpty, "nothing is shown of \(wanted.count)") }
        let start = wanted.firstIndex(of: first)
        want(start.map { Array(wanted[$0...].prefix(shown.count)) == shown } ?? false, "in order: want \(wanted.prefix(12)) have \(shown.prefix(12))")
        want(wanted.count > 8 || shown.count == wanted.count, "only \(shown.count) of \(wanted.count) are shown")
    }
}

// What several screens have in common for their tests.
extension Hand {
    func answer(_ yes: Bool) -> [String]? {
        guard app.alerts.buttons["Cancel"].waitForExistence(timeout: 3) else { return nil }
        let button = app.alerts.buttons.matching(NSPredicate(format: yes ? "label != %@" : "label == %@", "Cancel")).firstMatch
        button.tap()
        _ = app.alerts.firstMatch.waitForNonExistence(timeout: 3)
        return []
    }
    func showsQuestion(_ message: String, _ detail: String?, _ confirm: String) {
        wants(app.alerts.staticTexts[message], "the question")
        if let detail { wants(app.alerts.staticTexts[detail], detail) }
        wants(app.alerts.buttons[confirm], confirm)
    }
    // By a drag, as a keyboard of digits has no key for it. `reach` would begin its own on the keys.
    private func putAwayKeyboard() {
        let keyboard = app.keyboards.firstMatch
        guard keyboard.exists else { return }
        let origin = app.coordinate(withNormalizedOffset: .zero)
        let from = CGVector(dx: 12, dy: keyboard.frame.minY - 90)
        origin.withOffset(from).press(forDuration: 0.05, thenDragTo: origin.withOffset(CGVector(dx: 12, dy: app.frame.maxY - 10)), withVelocity: .default, thenHoldForDuration: 0)
        _ = keyboard.waitForNonExistence(timeout: 2)
    }
    // In place of what is there.
    func type(_ text: String, into id: String) -> Bool {
        let field = find(id)
        guard reach(field), field.isEnabled else { return false }
        field.tap()
        for _ in 0..<4 {
            guard let old = field.value as? String, old != field.placeholderValue, !old.isEmpty else { break }
            field.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count))
        }
        field.typeText(text)
        putAwayKeyboard()
        return true
    }
}
extension Tree {
    func says(_ id: String, _ text: String?) {
        want(byId[id]?.label == text, "\(id): want \(text ?? "none") have \(byId[id]?.label ?? "none")")
    }
}
