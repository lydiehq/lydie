#if DEBUG || HARNESS
import LydieContracts
import LydieCore
import SwiftUI

// Plays one recording of the contract for UITests/ReplayTests.swift: the store, its seed and its gates are the
// harness's own, in the core; the screen is the real one. The test does with a finger what a person can and
// asks here for the rest, by files in a folder both can read: `ask-<n>.json`, `answer-<n>.json`.
@MainActor
final class Replay: ScreenSource {
    let isRecording = true
    struct Ask: Decodable {
        // `do` (the step is done here), `did` (it was done on the screen) or `look` (only the State now).
        let what: String
        let step: Int
        // Effects of getting there, besides those of the step.
        let besides: [String]
        // The screen has already gone on to the next step: its State is compared after that.
        let ahead: Bool
        // What the screen said is its own, as which rows are near it.
        let own: Bool
    }

    private let core = Core(script: Scripts.replay, secrets: MemorySecrets())
    private let recording: [String: JSONValue]
    private let folder: URL
    private var expected: JSONValue
    private var steps: [JSONValue] = []
    private var asked = 0
    private var actions: [JSONValue] = []
    private var effects: [JSONValue] = []

    init(name: String, recordings: URL, folder: URL) throws {
        self.folder = folder
        let file = try Data(contentsOf: recordings.appendingPathComponent("\(name).json"))
        guard case .object(let fields) = try JSONDecoder().decode(JSONValue.self, from: file) else { throw CoreError(message: "No recording") }
        recording = fields
        expected = fields["start"]?["state"] ?? .null
        if case .array(let all)? = fields["steps"] { steps = all }
    }

    var name: String { recording["screen"]?.string ?? "" }
    // An id, or what the contract calls an open: as JSON in a string.
    var open: JSONValue {
        guard case .string(let text)? = recording["open"] else { return .null }
        return text.hasPrefix("{") ? (try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))) ?? .null : .string(text)
    }

    // MARK: Where the screen comes from

    // The newest of the screen's own: a menu in the bar can be shown, hidden and shown again as the app starts, and
    // connects each time.
    private let listener = Listener()
    private var connections = 0
    private var isOpen = false
    private var settle: () async -> Void = {}
    private let heard = Heard()
    private let said = Heard()

    // Only the recording's own: a sheet over it has nobody to talk to.
    func connect(name: String, open _: JSONValue, receive: @escaping @Sendable (String) -> Void) -> Connection {
        guard name == self.name else { return Connection(send: { _ in }, close: {}) }
        listener.receive = receive
        connections += 1
        if isOpen { sayAll() }
        let (core, said) = (core, said)
        return Connection(
            send: { message in
                if let value = try? JSONDecoder().decode(JSONValue.self, from: Data(message.utf8)), let action = value["action"] { said.add(action.bare) }
                guard let json = try? JSONEncoder().encode(["message": message]) else { return }
                core.send("replayTell", String(decoding: json, as: UTF8.self))
            }, close: {})
    }
    func opened(_ name: String, settle: @escaping () async -> Void) { if name == self.name { self.settle = settle } }

    private func sayAll() { core.send("replayTell", #"{"message":"{\"type\":\"resync\"}"}"#) }

    func start() async throws {
        while connections == 0 { try await Task.sleep(for: .milliseconds(5)) }
        let (listener, heard) = (listener, heard)
        core.listen("screen 0") { text in
            if let value = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)), case .string("effect")? = value["type"] {
                heard.add(value["effect"] ?? .null)
            }
            listener.receive?(text)
        }
        var script = recording
        script["steps"] = nil
        script["start"] = nil
        try await call("replayOpen", ["script": .object(script)])
        isOpen = true
        if connections > 1 { sayAll() }
        while true {
            let file = folder.appendingPathComponent("ask-\(asked).json")
            guard let data = try? Data(contentsOf: file), let ask = try? JSONDecoder().decode(Ask.self, from: data) else {
                try await Task.sleep(for: .milliseconds(20))
                continue
            }
            var wrong: [String] = []
            do {
                // What a finger did can take a while to come through, a drop most of all. One that never does is
                // said once, and done here so that the steps after it start where they should.
                if ask.what == "look" {
                    try answer(["state": try await settled(), "wrong": .array([])])
                    asked += 1
                    continue
                }
                if ask.what == "did", !ask.own, ask.step >= 0, let wanted = steps[ask.step]["action"]?.bare {
                    for _ in 0..<500 {
                        actions += said.take()
                        if actions.contains(wanted) { break }
                        try await Task.sleep(for: .milliseconds(20))
                    }
                    if !actions.contains(wanted) {
                        wrong.append("the screen did not say \(wanted.text) but \(actions.map(\.text).filter { !$0.contains("\"showItems") && !$0.contains("\"showCards") })")
                        try await call("replayAct", ["step": steps[ask.step].without("expect")])
                    }
                }
                if ask.what == "do" { try await call("replayAct", ["step": steps[ask.step].without("expect")]) }
                let state = try await settled()
                effects = heard.take()
                if ask.step >= 0, let patches = steps[ask.step]["expect"]?["patches"] { try expected.apply(patches.decoded(as: [ScreenPatch].self)) }
                if !ask.ahead { compare(expected.bare, state.bare, [], &wrong) }
                let recorded = (ask.step < 0 ? recording["start"] : steps[ask.step]["expect"])?["effects"]?.bare ?? .array([])
                let said = effects.map(\.bare).filter { effect in
                    guard case .string(let type)? = effect["type"] else { return true }
                    return !ask.besides.contains(type) || recorded.holds(effect)
                }
                if .array(said) != recorded { wrong.append("effects: want \(recorded.text) have \(JSONValue.array(said).text)") }
                try answer(["state": state, "wrong": .array(wrong.map(JSONValue.string))])
            } catch { try answer(["state": .null, "wrong": .array([.string("\(error)")])]) }
            actions = []
            _ = said.take()
            asked += 1
        }
    }

    private func answer(_ fields: [String: JSONValue]) throws {
        try JSONEncoder().encode(fields).write(to: folder.appendingPathComponent("answer-\(asked).json"), options: .atomic)
    }

    @discardableResult
    private func call(_ name: String, _ input: [String: JSONValue]) async throws -> String {
        try await core.call(name, String(decoding: JSONEncoder().encode(JSONValue.object(input)), as: UTF8.self))
    }

    // The core's State when nothing is on its way, once the screen has it too.
    private func settled() async throws -> JSONValue {
        let state = try JSONDecoder().decode(JSONValue.self, from: Data(try await call("replayQuiet", [:]).utf8))
        await settle()
        return state
    }

    // Against the recording. A long list has the rows near its own screen, so there only those in both.
    private func compare(_ want: JSONValue, _ have: JSONValue, _ path: [String], _ wrong: inout [String]) {
        guard want != have else { return }
        switch (want, have) {
        case (.object(let a), .object(let b)):
            for key in Set(a.keys).union(b.keys).sorted() { compare(a[key] ?? .null, b[key] ?? .null, path + [key], &wrong) }
        // Of a list that has become short: the real one scrolls back by itself and has read what it shows by now, with its menus.
        case (.array(let a), .array) where (path == ["body", "rows"] || path == ["menus"]) && a.isEmpty: break
        case (.array(let a), .array(let b)) where path == ["body", "rows"] && max(a.count, b.count) >= 50:
            let known = Dictionary(b.compactMap { row in row.key.map { ($0, row) } }) { first, _ in first }
            for row in a { if let id = row.key, let other = known[id] { compare(row, other, path + [id], &wrong) } }
        default: wrong.append("\(path.joined(separator: "/")): want \(want.text.prefix(300)) have \(have.text.prefix(300))")
        }
    }
}

// Set on the main thread, and called on the core's.
private final class Listener: @unchecked Sendable {
    private let lock = NSLock()
    private var held: (@Sendable (String) -> Void)?
    var receive: (@Sendable (String) -> Void)? {
        get { lock.withLock { held } }
        set { lock.withLock { held = newValue } }
    }
}

// What comes on the core's thread and is taken on the main one.
private final class Heard: @unchecked Sendable {
    private let lock = NSLock()
    private var all: [JSONValue] = []
    func add(_ value: JSONValue) { lock.withLock { all.append(value) } }
    func take() -> [JSONValue] {
        lock.withLock {
            defer { all = [] }
            return all
        }
    }
}

extension JSONValue {
    fileprivate var key: String? { if case .string(let id)? = self["id"] { id } else { nil } }
    subscript(key: String) -> JSONValue? { if case .object(let fields) = self { fields[key] } else { nil } }

    // Null and left out are the same.
    var bare: JSONValue {
        switch self {
        case .object(let fields): .object(fields.compactMapValues { $0 == .null ? nil : $0.bare })
        case .array(let all): .array(all.map(\.bare))
        default: self
        }
    }
    var text: String { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "" }
    func holds(_ value: JSONValue) -> Bool { if case .array(let all) = self { all.contains(value) } else { false } }
    func without(_ key: String) -> JSONValue {
        guard case .object(var fields) = self else { return self }
        fields[key] = nil
        return .object(fields)
    }
}

struct ReplayView: View {
    let replay: Replay
    @State private var shell: Shell

    init(replay: Replay) {
        self.replay = replay
        _shell = State(initialValue: Shell(source: replay))
    }

    var body: some View {
        RootView(shell: shell) { Harness.screen(replay.name, open: replay.open) }
            .task { do { try await replay.start() } catch { NSLog("replay: %@", "\(error)") } }
    }
}
#endif
