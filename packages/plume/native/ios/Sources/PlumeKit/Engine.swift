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

    public func document() -> String {
        plume.invokeMethod("document", withArguments: [session])!.toString()
    }

    public func dispatch(_ intent: [String: Any]) -> Update {
        var sent = intent
        sent["rev"] = rev
        let start = CFAbsoluteTimeGetCurrent()
        let result = plume.invokeMethod("dispatch", withArguments: [session, string(sent)])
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

    // Replaces one group of decorations; `json` is an array of DecorationSpec, in ProseMirror
    // positions.
    public func decorate(group: String, json: String) -> Update {
        let update = Update(parse(plume.invokeMethod("decorate", withArguments: [session, group, json])))
        rev = update.rev
        return update
    }

    public func snapshot() -> Snapshot {
        let snapshot = Snapshot(parse(plume.invokeMethod("snapshot", withArguments: [session])))
        rev = snapshot.rev
        return snapshot
    }

    private func string(_ value: [String: Any]) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!
    }

    private func parse(_ value: JSValue?) -> [String: Any] {
        guard let text = value?.toString(),
            let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        else { fatalError("plume: \(failure ?? "the engine answered \(value?.toString() ?? "nothing")")") }
        return object
    }
}
