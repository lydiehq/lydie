import Foundation
import JavaScriptCore

// The engine bundle (dist/plume.js) in a JavaScriptCore context on the main thread, which is
// the thread the text view lives on. Every call is synchronous.
public final class Engine {
    private let context = JSContext()!
    private let plume: JSValue
    private var session = 0
    public private(set) var rev = 0
    public private(set) var lastDispatch = 0.0
    public private(set) var slowestDispatch = 0.0
    public var failure: String?
    // Each intent as it is sent, for a harness that reports what an adapter did.
    public var onDispatch: ((String) -> Void)?

    public init(script: String) {
        context.evaluateScript(script)
        plume = context.objectForKeyedSubscript("Plume")
        context.exceptionHandler = { [weak self] _, exception in
            self?.failure = exception?.toString()
            NSLog("plume engine: %@", exception?.toString() ?? "unknown")
        }
    }

    public func open(doc: Any?) -> Snapshot {
        open(json: doc.map { String(data: try! JSONSerialization.data(withJSONObject: $0), encoding: .utf8)! })
    }

    // `json` is the document as ProseMirror JSON, passed on as text without being decoded here.
    public func open(json: String?) -> Snapshot {
        let config = "{\"mac\":true\(json.map { ",\"doc\":\($0)" } ?? "")}"
        let object = parse(plume.invokeMethod("open", withArguments: [config]))
        session = object["id"] as? Int ?? 0
        let snapshot = Snapshot(object)
        rev = snapshot.rev
        slowestDispatch = 0
        return snapshot
    }

    // Nil when the engine could not answer (its exception is in `failure`).
    public func document() -> String? {
        guard let text = plume.invokeMethod("document", withArguments: [session])?.toString(), text.hasPrefix("{")
        else { return nil }
        return text
    }

    public func dispatch(_ intent: [String: Any]) -> Update {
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
        let update = Update(parse(plume.invokeMethod("remote", withArguments: [session, text])))
        rev = update.rev
        return update
    }

    // ProseMirror steps made elsewhere (an array of their JSON), applied as a collaborator's change.
    public func transact(steps: String) -> Update {
        let update = Update(parse(plume.invokeMethod("transact", withArguments: [session, steps])))
        rev = update.rev
        return update
    }

    // Replaces one group of decorations; `json` is an array of DecorationSpec, in ProseMirror
    // positions.
    public func decorate(group: String, json: String) -> Update {
        let update = Update(parse(plume.invokeMethod("decorate", withArguments: [session, group, json])))
        rev = update.rev
        return update
    }

    // The top-level nodes that changed since the last call (since opening, the first time), as the
    // host's JSON: `{ replacements, count }` or "null". Each call starts the next from here, so only
    // the save may ask. Nil when the bundle's host has no `changes` or it threw.
    public func changes() -> String? {
        guard let changes = plume.forProperty("changes"), !changes.isUndefined,
            let text = plume.invokeMethod("changes", withArguments: [session])?.toString(),
            text == "null" || text.hasPrefix("{")
        else { return nil }
        return text
    }

    // What a copy of the selection puts on the pasteboard: `text`, `fragment` (a Slice's JSON) and,
    // when the bundle passes `htmlClipboard`, `html`. Nil when the bundle's host has no `copy`.
    public func copy() -> [String: Any]? {
        guard let copy = plume.forProperty("copy"), !copy.isUndefined,
            let text = plume.invokeMethod("copy", withArguments: [session, ""])?.toString(),
            let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { return nil }
        return object
    }

    public func snapshot() -> Snapshot {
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
        return object
    }
}
