import Foundation
import JavaScriptCore
import Security

struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = String(message.prefix(300)) }
}

// The host's calls (packages/plume/SPEC.md), text in and text out: numbers and strings are all it takes.
protocol Host {
    func call(_ method: String, _ arguments: [Any]) throws -> String
}

enum EngineName: String, CaseIterable, Codable {
    case javaScript = "JavaScript", rust = "Rust"

    func make() throws -> Host { self == .rust ? try RustHost() : try ScriptHost() }
}

func resource(_ name: String) throws -> String {
    guard let url = Bundle.main.url(forResource: name, withExtension: nil) else { throw Failure("\(name) is not in the app") }
    return try String(contentsOf: url, encoding: .utf8)
}

final class ScriptHost: Host {
    private let context = JSContext()!
    private let plume: JSValue

    init() throws {
        let random: @convention(block) (Int) -> [Int]? = { count in
            var bytes = [UInt8](repeating: 0, count: count)
            guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
            return bytes.map(Int.init)
        }
        context.evaluateScript("""
            (random) => { globalThis.crypto = { getRandomValues(array) {
              new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(random(array.byteLength));
              return array;
            } } }
            """)?.call(withArguments: [unsafeBitCast(random, to: AnyObject.self)])
        context.evaluateScript(try resource("hosted.js"))
        plume = context.objectForKeyedSubscript("PlumeHosted")
        if let exception = context.exception { throw Failure("\(exception)") }
    }
    func call(_ method: String, _ arguments: [Any]) throws -> String {
        let answer = plume.invokeMethod(method, withArguments: arguments)
        if let exception = context.exception { throw Failure("\(method): \(exception)") }
        return answer?.toString() ?? ""
    }
}

// The engine's state is the library's own: one of these in a process.
final class RustHost: Host {
    private var definition = 0

    init() throws {
        let answer = try ask("load", "[\(try resource("hosted.json"))]")
        let object = try JSONSerialization.jsonObject(with: Data(answer.utf8)) as? [String: Any]
        guard let id = object?["definition"] as? Int else { throw Failure(answer) }
        definition = id
    }
    func call(_ method: String, _ arguments: [Any]) throws -> String {
        // The definition and Yjs' client id are the embedder's to give here.
        if method == "openYjs", let config = arguments[0] as? String {
            return try ask(method, "[{\"definition\":\(definition),\"client\":\(Int32.random(in: 1...Int32.max)),\(config.dropFirst())]")
        }
        return try ask(method, String(decoding: try JSONSerialization.data(withJSONObject: arguments), as: UTF8.self))
    }
    private func ask(_ method: String, _ input: String) throws -> String {
        var (method, input, length) = (method, input, 0)
        let answer = method.withUTF8 { method in
            input.withUTF8 { input in
                let out = plume_call(method.baseAddress, method.count, input.baseAddress, input.count, &length)
                defer { plume_free(out, length) }
                return String(decoding: UnsafeBufferPointer(start: out, count: length), as: UTF8.self)
            }
        }
        if answer.hasPrefix("{\"error\"") { throw Failure("\(method): \(answer)") }
        return answer
    }
}
