import Foundation
import JavaScriptCore
import Security

// The engine bundle (dist/plume.js) in a JavaScriptCore context on the main thread, which is
// the thread the text view lives on. Every call is synchronous. The script is evaluated at the first
// call.
//
// A shared page (`openShared`, on a `createCollabHost` bundle) is a replica of its Yjs document:
// every answer also carries what the others must hear. An answer to a call the app made is given to
// the app; of what the view does itself `onShared` tells, at once and in order.
public final class Engine {
    private let context = JSContext()!
    private lazy var plume: JSValue = start()
    private let script: () -> String
    private let name: String
    private var session = 0
    public private(set) var isShared = false
    // Whether there is a document. Without one the view's calls change nothing.
    public private(set) var isOpen = false
    // Whether the engine takes edits. A shared page can stop doing so with any answer.
    public private(set) var takesEdits = false
    public var onShared: ((SharedOutput) -> Void)?
    private var code: String?
    private var reason: String?
    // The answer to a call of the app's, while it is made.
    private var asked: SharedOutput?
    private var isAsked = false
    public private(set) var rev = 0
    public private(set) var lastDispatch = 0.0
    public private(set) var slowestDispatch = 0.0
    public var failure: String?
    // Each intent as it is sent, for a harness that reports what an adapter did.
    public var onDispatch: ((String) -> Void)?

    // `name`: the global the script puts its host in.
    public init(script: @escaping @autoclosure () -> String, name: String = "Plume") {
        self.script = script
        self.name = name
    }

    private func start() -> JSValue {
        // Yjs makes its client id with it, and two clients with one id corrupt a page: without
        // randomness it throws.
        let random: @convention(block) (Int) -> [Int]? = { count in
            var bytes = [UInt8](repeating: 0, count: count)
            guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
            return bytes.map(Int.init)
        }
        context.evaluateScript("""
            (function (random) {
              globalThis.crypto = {
                getRandomValues(array) {
                  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
                  const values = random(bytes.length);
                  if (!values) throw new Error("no secure randomness");
                  bytes.set(values);
                  return array;
                },
              };
            })
            """)?.call(withArguments: [unsafeBitCast(random, to: AnyObject.self)])
        context.evaluateScript(script())
        context.exceptionHandler = { [weak self] _, exception in
            self?.failure = exception?.toString()
            #if DEBUG || HARNESS
            NSLog("plume engine: %@", exception?.toString() ?? "unknown")
            #endif
        }
        return context.objectForKeyedSubscript(name)
    }

    // Evaluates the script before the first call needs it, off the main thread. Nothing else may use
    // the engine until `done`, on the main thread. The context was made with the engine, so its
    // collector keeps the timers of the thread that made it.
    public func prepare(done: @escaping () -> Void) {
        DispatchQueue.global(qos: .utility).async {
            _ = self.plume
            DispatchQueue.main.async(execute: done)
        }
    }

    // MARK: Shared pages

    // `config`: { state, user: { name, color }, editable, focused }.
    public func openShared(_ config: [String: Any]) throws -> (Snapshot, SharedOutput) {
        if isShared { _ = try closeShared() }
        var config = config
        config["mac"] = true
        isOpen = false
        takesEdits = config["editable"] as? Bool ?? true
        code = nil
        reason = nil
        let object: [String: Any], output: SharedOutput
        do { (object, output) = try ask("openYjs", [string(config)]) } catch {
            takesEdits = false
            throw error
        }
        session = object["id"] as? Int ?? 0
        isShared = true
        isOpen = true
        let snapshot = Snapshot(object)
        rev = snapshot.rev
        slowestDispatch = 0
        return (snapshot, output)
    }

    // `applyUpdates` (a JSON array of base64), `applyAwareness` (base64) or `tick`.
    public func shared(_ call: String, _ argument: String? = nil) throws -> (Update, SharedOutput) {
        guard isShared else { throw EngineError("no shared page is open") }
        let (object, output) = try ask(call, [session] + (argument.map { [$0] } ?? []))
        let update = Update(object)
        rev = update.rev
        return (update, output)
    }

    // Others see this person's caret only while they edit.
    public func setFocused(_ focused: Bool) -> Update? {
        guard isShared else { return nil }
        let update = Update(parse(plume.invokeMethod("setFocused", withArguments: [session, focused])))
        rev = update.rev
        return update
    }

    public func stateVector() throws -> String { try text("stateVector", []) }

    // What a replica with this state vector lacks.
    public func state(vector: String) throws -> String { try text("state", [vector]) }

    // The last answer tells the others this person left. Until a page is opened again the view's
    // calls change nothing.
    public func closeShared() throws -> SharedOutput {
        guard isShared else { throw EngineError("no shared page is open") }
        let (_, output) = try ask("close", [session])
        isShared = false
        isOpen = false
        takesEdits = false
        return output
    }

    private func ask(_ call: String, _ arguments: [Any]) throws -> ([String: Any], SharedOutput) {
        asked = nil
        isAsked = true
        let object = parse(plume.invokeMethod(call, withArguments: arguments))
        isAsked = false
        try throwFailure()
        guard let output = asked else { throw EngineError("\(call) did not answer for a shared page") }
        return (object, output)
    }

    private func text(_ call: String, _ arguments: [Any]) throws -> String {
        guard isShared else { throw EngineError("no shared page is open") }
        let answer = plume.invokeMethod(call, withArguments: [session] + arguments)
        try throwFailure()
        return answer?.toString() ?? ""
    }

    private func throwFailure() throws {
        guard let failure else { return }
        self.failure = nil
        throw EngineError(failure)
    }

    private func heard(_ object: [String: Any]) {
        guard let output = SharedOutput(object) else { return }
        let changed = output.editable != takesEdits || output.code != code || output.reason != reason
        takesEdits = output.editable
        code = output.code
        reason = output.reason
        if isAsked { asked = output } else if changed || !output.yjs.isEmpty || !output.awareness.isEmpty { onShared?(output) }
    }

    // `json` is the document as ProseMirror JSON, passed on as text without being decoded here.
    // `first`: about how many blocks to answer with; `more` gives the rest.
    public func open(json: String?, first: Int? = nil, placeholder: String? = nil) -> Snapshot {
        isShared = false
        var options: [String: Any] = ["mac": true]
        if let first { options["first"] = first }
        if let placeholder { options["placeholder"] = placeholder }
        let config = "\(string(options).dropLast())\(json.map { ",\"doc\":\($0)" } ?? "")}"
        let object = parse(plume.invokeMethod("open", withArguments: [config]))
        session = object["id"] as? Int ?? 0
        isOpen = object["id"] != nil
        takesEdits = isOpen
        let snapshot = Snapshot(object)
        rev = snapshot.rev
        slowestDispatch = 0
        return snapshot
    }

    // Nil when the engine could not answer (its exception is in `failure`).
    public func document() -> String? {
        guard isOpen, let text = plume.invokeMethod("document", withArguments: [session])?.toString(), text.hasPrefix("{")
        else { return nil }
        return text
    }

    public func dispatch(_ intent: [String: Any]) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        var sent = intent
        sent["rev"] = rev
        let json = string(sent)
        onDispatch?(json)
        let start = CFAbsoluteTimeGetCurrent()
        let result = plume.invokeMethod("dispatch", withArguments: [session, json])
        lastDispatch = (CFAbsoluteTimeGetCurrent() - start) * 1000
        slowestDispatch = max(slowestDispatch, lastDispatch)
        let update = Update(parse(result))
        rev = update.rev
        return update
    }

    public func remote(_ text: String) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        let update = Update(parse(plume.invokeMethod("remote", withArguments: [session, text])))
        rev = update.rev
        return update
    }

    // The next `count` blocks of a page opened with `first`; all of them without it.
    public func more(_ count: Int? = nil) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        let update = Update(parse(plume.invokeMethod("more", withArguments: [session] + (count.map { [$0] } ?? []))))
        rev = update.rev
        return update
    }

    // { query }, { step: 1 | -1 } or { close: true, select? }.
    public func find(_ request: [String: Any]) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        let update = Update(parse(plume.invokeMethod("find", withArguments: [session, string(request)])))
        rev = update.rev
        return update
    }

    // ProseMirror steps made elsewhere (an array of their JSON), applied as a collaborator's change.
    // `undoable`: whether this person's undo takes it back.
    public func transact(steps: String, undoable: Bool = true) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        let update = Update(parse(plume.invokeMethod("transact", withArguments: [session, steps] + (undoable ? [] : [#"{"undoable":false}"#]))))
        rev = update.rev
        return update
    }

    // Replaces one group of decorations; `json` is an array of DecorationSpec, in ProseMirror
    // positions.
    public func decorate(group: String, json: String) -> Update {
        guard isOpen else { return Update(["rev": rev]) }
        let update = Update(parse(plume.invokeMethod("decorate", withArguments: [session, group, json])))
        rev = update.rev
        return update
    }

    // The passage in a range, by default the selection, as a comment keeps it: `quote`, `prefix` and `suffix`. Nil
    // where there is no text.
    public func quote(_ range: SelectionRange? = nil) -> JSON? {
        guard isOpen else { return nil }
        let arguments: [Any] = [session] + (range.map { [string(["anchor": $0.anchor.json, "head": $0.head.json])] } ?? [])
        guard let text = plume.invokeMethod("quote", withArguments: arguments)?.toString(),
            let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { return nil }
        return JSON(object)
    }

    // The top-level nodes that changed since the last call (since opening, the first time), as the
    // host's JSON: `{ replacements, count }` or "null". Each call starts the next from here, so only
    // the save may ask. Nil when the bundle's host has no `changes` or it threw.
    public func changes() -> String? {
        guard isOpen, let changes = plume.forProperty("changes"), !changes.isUndefined,
            let text = plume.invokeMethod("changes", withArguments: [session])?.toString(),
            text == "null" || text.hasPrefix("{")
        else { return nil }
        return text
    }

    // What a copy of the selection puts on the pasteboard: `text`, `fragment` (a Slice's JSON) and,
    // when the bundle passes `htmlClipboard`, `html`. Nil when the bundle's host has no `copy`.
    public func copy() -> [String: Any]? {
        guard isOpen, let copy = plume.forProperty("copy"), !copy.isUndefined,
            let text = plume.invokeMethod("copy", withArguments: [session, ""])?.toString(),
            let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { return nil }
        return object
    }

    public func snapshot() -> Snapshot {
        guard isOpen else { return Snapshot(["rev": rev]) }
        let snapshot = Snapshot(parse(plume.invokeMethod("snapshot", withArguments: [session])))
        rev = snapshot.rev
        return snapshot
    }

    private func string(_ value: [String: Any]) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!
    }

    // An engine that threw answers nothing: that is kept in `failure` for the view to report,
    // and the answer is an update that changes nothing, at the revision the view has. An app
    // must not end for it; the view's next intent finds out whether the engine is still in step.
    private func parse(_ value: JSValue?) -> [String: Any] {
        guard let text = value?.toString(),
            let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else {
            if failure == nil { failure = "the engine answered \(value?.toString() ?? "nothing")" }
            return ["rev": rev, "handled": false]
        }
        heard(object)
        return object
    }
}

public struct EngineError: LocalizedError {
    public let message: String
    public var errorDescription: String? { message }

    init(_ message: String) { self.message = message }
}

// What an answer about a shared page says beside the view's own update.
public struct SharedOutput {
    // This side's changes since the last answer, as base64 Yjs updates.
    public let yjs: [String]
    // This person's presence when it changed, as a base64 awareness update.
    public let awareness: [String]
    public let editable: Bool
    // Why a page that was opened to be edited is read-only: for a program (SPEC.md) and in words.
    public let code: String?
    public let reason: String?
    // An update came that builds on one this side never got.
    public let gap: Bool

    init?(_ object: [String: Any]) {
        guard let yjs = object["yjs"] as? [String] else { return nil }
        self.yjs = yjs
        awareness = object["awareness"] as? [String] ?? []
        editable = object["editable"] as? Bool ?? false
        code = object["code"] as? String
        reason = object["reason"] as? String
        gap = object["gap"] as? Bool ?? false
    }

    public var json: [String: Any] {
        ["yjs": yjs, "awareness": awareness, "editable": editable, "code": code ?? NSNull(), "reason": reason ?? NSNull(), "gap": gap]
    }
}
