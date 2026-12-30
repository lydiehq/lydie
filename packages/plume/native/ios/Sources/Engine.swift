import Foundation
import JavaScriptCore

// The engine bundle (dist/plume.js) in a JavaScriptCore context on the main thread, which is
// the thread the text view lives on. Every call is synchronous.
final class Engine {
    private let context = JSContext()!
    private let plume: JSValue
    private var session = 0
    private(set) var rev = 0
    private(set) var lastDispatch = 0.0
    private(set) var slowestDispatch = 0.0
    var failure: String?

    init(script: String) {
        context.evaluateScript(script)
        plume = context.objectForKeyedSubscript("Plume")
        context.exceptionHandler = { [weak self] _, exception in
            self?.failure = exception?.toString()
            NSLog("plume engine: %@", exception?.toString() ?? "unknown")
        }
    }

    func open(doc: Any?) -> Snapshot {
        var config: [String: Any] = ["mac": true]
        if let doc { config["doc"] = doc }
        let result = plume.invokeMethod("open", withArguments: [string(config)])!
        let data = Data(result.toString().utf8)
        session = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["id"] as? Int ?? 0
        let snapshot: Snapshot = decode(result)
        rev = snapshot.rev
        slowestDispatch = 0
        return snapshot
    }

    func dispatch(_ intent: [String: Any]) -> Update {
        var sent = intent
        sent["rev"] = rev
        let start = CFAbsoluteTimeGetCurrent()
        let result = plume.invokeMethod("dispatch", withArguments: [session, string(sent)])!
        lastDispatch = (CFAbsoluteTimeGetCurrent() - start) * 1000
        slowestDispatch = max(slowestDispatch, lastDispatch)
        let update: Update = decode(result)
        rev = update.rev
        return update
    }

    func remote(_ text: String) -> Update {
        let update: Update = decode(plume.invokeMethod("remote", withArguments: [session, text])!)
        rev = update.rev
        return update
    }

    func snapshot() -> Snapshot {
        let snapshot: Snapshot = decode(plume.invokeMethod("snapshot", withArguments: [session])!)
        rev = snapshot.rev
        return snapshot
    }

    private func string(_ value: [String: Any]) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: value), encoding: .utf8)!
    }

    private func decode<T: Decodable>(_ value: JSValue) -> T {
        do {
            return try JSONDecoder().decode(T.self, from: Data(value.toString().utf8))
        } catch {
            fatalError("plume: \(failure ?? String(describing: error))")
        }
    }
}
