import CryptoKit
import Foundation
import JavaScriptCore

public struct CoreError: LocalizedError, Sendable {
    public let message: String
    public init(message: String) { self.message = message }
    public var errorDescription: String? { message }
}

// The shared core in a JavaScriptCore context on its own thread. Everything of the context is touched
// there and nowhere else; the app has `call` and `listen`, which never block it.
public final class Core: @unchecked Sendable {
    private let thread: CoreThread
    private let extensionPath: String
    private var context: JSContext!
    private var entry: JSValue!
    private var answers: JSValue!
    private let network = Network()

    // On the core's thread.
    private var waiting: [Int: CheckedContinuation<String, Error>] = [:]
    private var lastCall = 0
    private var timers: [Int: Timer] = [:]
    private var connections: [Int: SQLConnection] = [:]
    private var lastConnection = 0
    private var listeners: [String: (String) -> Void] = [:]
    private let secrets: SecretStore
    private let secretQueue = DispatchQueue(label: "Lydie secrets", qos: .userInitiated)
    private let folders: Folders
    private let files: Files
    private let lock = NSLock()
    private var providers: [String: @Sendable (String) async throws -> String] = [:]
    // Itself, until `stop`: a context let go of from another thread, with a timer still to come, ends the
    // app. So a core lives until it is told to end, and ends on its own thread.
    private var alive: Core?
    private var failure: String?

    // Reads the script when the thread starts on it, which is at once.
    public init(
        script: URL, extensionPath: String = Core.powersync, folders: Folders = .app, secrets: SecretStore = Keychain(), thread: CoreThread = CoreThread()
    ) {
        self.thread = thread
        self.extensionPath = extensionPath
        self.folders = folders
        self.secrets = secrets
        files = Files(folders)
        network.answer = { [weak self] event in self?.thread.run { self?.heard(event) } }
        thread.run { [self] in
            alive = self
            start(script)
        }
    }

    // The binary inside the framework, which SQLite loads as any extension.
    public static let powersync = (Bundle.main.privateFrameworksPath ?? "") + "/powersync-sqlite-core.framework/powersync-sqlite-core"

    // MARK: What the app has

    // Does something for the core when it asks by that name, with JSON both ways: the system's sheets, say.
    public func provide(_ name: String, _ provider: @escaping @Sendable (String) async throws -> String) {
        lock.withLock { providers[name] = provider }
    }

    public func call(_ name: String, _ json: String = "") async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let isTaken = thread.run { [self] in
                guard alive != nil else { return continuation.resume(throwing: CoreError(message: "The core has stopped")) }
                // A core that did not load answers nothing, and says so.
                guard entry?.isObject == true else {
                    return continuation.resume(throwing: CoreError(message: "The core did not load: \(failure ?? "")"))
                }
                lastCall += 1
                waiting[lastCall] = continuation
                entry.invokeMethod("call", withArguments: [lastCall, name, json])
            }
            if !isTaken { continuation.resume(throwing: CoreError(message: "The core has stopped")) }
        }
    }

    public func call<Answer: Decodable>(_ name: String, _ input: some Encodable, as _: Answer.Type = Answer.self) async throws -> Answer {
        // Encoded and decoded on the caller's task, which is not the main thread unless it says so.
        let json = String(decoding: try JSONEncoder().encode(input), as: UTF8.self)
        return try JSONDecoder().decode(Answer.self, from: Data(try await call(name, json).utf8))
    }

    // Without an answer, and in the order they were sent: what a person does on a screen.
    public func send(_ name: String, _ json: String) {
        thread.run { [self] in
            guard alive != nil, entry?.isObject == true else { return }
            entry.invokeMethod("call", withArguments: [0, name, json])
        }
    }

    // Called on the core's thread: decode there, and give the main thread values that are ready.
    public func listen(_ channel: String, _ listener: ((String) -> Void)?) {
        thread.run { [self] in listeners[channel] = listener }
    }

    // After the workspace is closed (`close`, which waits for what is being written). Calls that still
    // wait are refused.
    public func stop() async {
        await withCheckedContinuation { done in
            let isTaken = thread.run { [self] in
                for timer in timers.values { timer.invalidate() }
                timers = [:]
                listeners = [:]
                network.stop()
                for connection in connections.values { connection.close {} }
                connections = [:]
                for continuation in waiting.values { continuation.resume(throwing: CoreError(message: "The core has stopped")) }
                waiting = [:]
                entry = nil
                answers = nil
                context = nil
                alive = nil
                thread.end()
                done.resume()
            }
            if !isTaken { done.resume() }
        }
    }

    // Not in what is shipped: an error can quote what a person wrote, and the system's log is read by others.
    private static func note(_ words: @autoclosure () -> String) {
        #if DEBUG || HARNESS
        NSLog("core: %@", words())
        #endif
    }

    // MARK: The host's side (js/host.ts)

    private func start(_ script: URL) {
        context = JSContext()
        context.exceptionHandler = { [unowned self] _, exception in
            failure = failure ?? exception?.toString()
            let stack = exception?.objectForKeyedSubscript("stack")?.toString() ?? ""
            Self.note("\(exception?.toString() ?? "unknown") \(stack)")
        }
        let host = JSValue(newObjectIn: context)!
        install(on: host)
        context.setObject(host, forKeyedSubscript: "__host" as NSString)
        context.setObject(folders.paths, forKeyedSubscript: "__folders" as NSString)
        for url in [script.deletingLastPathComponent().appendingPathComponent("globals.js"), script] {
            guard let source = try? String(contentsOf: url, encoding: .utf8) else { fatalError("No script at \(url)") }
            context.evaluateScript(source, withSourceURL: url)
        }
        entry = context.objectForKeyedSubscript("__core")
        guard entry.isObject else { return }
        answers = context.objectForKeyedSubscript("__answers")
        // As values: a `String?` would be given the word "null".
        let done: @convention(block) (Int, JSValue, JSValue) -> Void = { [unowned self] id, error, json in
            let continuation = waiting.removeValue(forKey: id)
            if error.isNull { continuation?.resume(returning: json.toString()) }
            else { continuation?.resume(throwing: CoreError(message: error.toString())) }
        }
        entry.setObject(done, forKeyedSubscript: "done" as NSString)
    }

    private func install(on host: JSValue) {
        func give(_ name: String, _ block: Any) { host.setObject(block, forKeyedSubscript: name as NSString) }

        let log: @convention(block) (String, String) -> Void = { level, message in
            if level != "debug" { Self.note("\(level): \(message)") }
        }
        give("log", log)

        let setTimer: @convention(block) (Int, Double, Bool) -> Void = { [unowned self] id, ms, repeats in
            let timer = Timer(timeInterval: max(ms, repeats ? 1 : 0) / 1000, repeats: repeats) { [unowned self] _ in
                if !repeats { timers[id] = nil }
                answers.invokeMethod("timer", withArguments: [id])
            }
            timers[id] = timer
            RunLoop.current.add(timer, forMode: .common)
        }
        give("setTimer", setTimer)
        let clearTimer: @convention(block) (Int) -> Void = { [unowned self] id in
            timers.removeValue(forKey: id)?.invalidate()
        }
        give("clearTimer", clearTimer)

        let sqlOpen: @convention(block) (Int, String, Bool) -> Void = { [unowned self] call, path, readOnly in
            lastConnection += 1
            let id = lastConnection
            let connection = SQLConnection(name: "\(id)")
            connections[id] = connection
            connection.open(path: path, readOnly: readOnly, extensionPath: extensionPath) { [self] error in
                thread.run { self.settle(call, error.map(Self.words), id) }
            }
        }
        give("sqlOpen", sqlOpen)
        let sqlRun: @convention(block) (Int, Int, String, JSValue) -> Void = { [unowned self] call, id, sql, values in
            run(call, id, sql, [Self.values(values)])
        }
        give("sqlRun", sqlRun)
        let sqlBatch: @convention(block) (Int, Int, String, JSValue) -> Void = { [unowned self] call, id, sql, sets in
            let count = Int(sets.objectForKeyedSubscript("length").toInt32())
            run(call, id, sql, (0..<count).map { Self.values(sets.objectAtIndexedSubscript($0)) })
        }
        give("sqlBatch", sqlBatch)
        let sqlClose: @convention(block) (Int, Int) -> Void = { [unowned self] call, id in
            connections.removeValue(forKey: id)?.close { [self] in thread.run { self.settle(call, nil, nil) } }
        }
        give("sqlClose", sqlClose)

        let fetch: @convention(block) (Int, String, String, [String], JSValue, Bool) -> Void = { [unowned self] id, method, url, headers, body, follows in
            network.fetch(id, method, url, headers, body.isNull ? nil : body.isString ? Data(body.toString().utf8) : Self.data(body), follows: follows)
        }
        give("fetch", fetch)
        let cancelFetch: @convention(block) (Int) -> Void = { [unowned self] id in network.cancelFetch(id) }
        give("cancelFetch", cancelFetch)
        let socketOpen: @convention(block) (Int, String) -> Void = { [unowned self] id, url in network.openSocket(id, url) }
        give("socketOpen", socketOpen)
        let socketSend: @convention(block) (Int, JSValue) -> Void = { [unowned self] id, data in
            network.send(id, data.isString ? .string(data.toString()) : .data(Self.data(data)))
        }
        give("socketSend", socketSend)
        let socketClose: @convention(block) (Int, Int, String) -> Void = { [unowned self] id, code, reason in
            network.closeSocket(id, code, reason)
        }
        give("socketClose", socketClose)

        // In memory: the app itself has the keychain here.
        let secret: @convention(block) (Int, String, String, JSValue) -> Void = { [unowned self] call, action, key, value in
            let value = value.isNull ? "" : value.toString() ?? ""
            secretQueue.async { [self] in
                let result = Result { () -> String? in
                    switch action {
                    case "get": return try secrets.get(key)
                    case "set": try secrets.set(key, value)
                    default: try secrets.delete(key)
                    }
                    return nil
                }
                thread.run { [self] in
                    switch result {
                    case .success(let found): settle(call, nil, found)
                    case .failure(let error): settle(call, error.localizedDescription, nil)
                    }
                }
            }
        }
        give("secret", secret)

        let native: @convention(block) (Int, String, String) -> Void = { [unowned self] call, name, json in
            if let provider = lock.withLock({ providers[name] }) {
                Task { [self] in
                    let result: Result<String, Error>
                    do { result = .success(try await provider(json)) } catch { result = .failure(error) }
                    settleLater(call, result.map { $0 as Any? })
                }
                return
            }
            files.queue.async { [self] in
                settleLater(call, Result {
                    guard let answer = try files.answer(name, json) else { throw CoreError(message: "The app does not provide \(name)") }
                    return answer
                })
            }
        }
        give("native", native)
        let fileRead: @convention(block) (Int, String) -> Void = { [unowned self] call, path in
            files.queue.async { [self] in settleLater(call, Result { try files.read(path) }) }
        }
        give("fileRead", fileRead)
        let fileWrite: @convention(block) (Int, String, JSValue) -> Void = { [unowned self] call, path, data in
            let data = Self.data(data)
            files.queue.async { [self] in settleLater(call, Result { try files.write(path, data); return nil }) }
        }
        give("fileWrite", fileWrite)

        let randomBytes: @convention(block) (Int) -> JSValue = { [unowned self] count in
            var bytes = Data(count: count)
            let made = bytes.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!) }
            // Two documents with one Yjs client id corrupt each other: better none than a guess.
            precondition(made == errSecSuccess, "no secure randomness")
            return buffer(bytes)
        }
        give("randomBytes", randomBytes)
        let sha256: @convention(block) (JSValue) -> JSValue = { [unowned self] data in
            buffer(Data(SHA256.hash(data: Self.data(data))))
        }
        give("sha256", sha256)
        let encodeUtf8: @convention(block) (String) -> JSValue = { [unowned self] text in buffer(Data(text.utf8)) }
        give("encodeUtf8", encodeUtf8)
        let decodeUtf8: @convention(block) (JSValue) -> String = { String(decoding: Self.data($0), as: UTF8.self) }
        give("decodeUtf8", decodeUtf8)
        let decodeStrictly: @convention(block) (JSValue) -> Any = { String(data: Self.data($0), encoding: .utf8) ?? NSNull() }
        give("decodeUtf8Strictly", decodeStrictly)
        let base64Encode: @convention(block) (String) -> String = { text in
            Data(text.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) }).base64EncodedString()
        }
        give("base64Encode", base64Encode)
        let base64Decode: @convention(block) (String) -> Any = { text in
            let bare = text.filter { !$0.isWhitespace && $0 != "=" }
            let padded = bare + String(repeating: "=", count: (4 - bare.utf8.count % 4) % 4)
            guard let data = Data(base64Encoded: padded) else { return NSNull() }
            return String(data: data, encoding: .isoLatin1) ?? NSNull()
        }
        give("base64Decode", base64Decode)
        let now: @convention(block) () -> Double = { CACurrentMediaTimeMs() }
        give("now", now)
        let emit: @convention(block) (String, String) -> Void = { [unowned self] channel, json in listeners[channel]?(json) }
        give("emit", emit)
    }

    private func run(_ call: Int, _ id: Int, _ sql: String, _ sets: [[SQLValue]]) {
        guard let connection = connections[id] else { return settle(call, "The connection is closed", nil) }
        connection.run(sql, sets) { [self] result in
            thread.run { [self] in
                switch result {
                case .failure(let error): settle(call, Self.words(error), nil)
                case .success(let answer):
                    guard alive != nil else { return free(answer.rows) }
                    let text = JSStringCreateWithUTF8CString(answer.rows)
                    free(answer.rows)
                    let rows = JSValueMakeFromJSONString(context.jsGlobalContextRef, text)
                    JSStringRelease(text)
                    guard let rows else { return settle(call, "The rows were no JSON: \(sql.prefix(200))", nil) }
                    let value = JSValue(newObjectIn: context)!
                    value.setObject(JSValue(jsValueRef: rows, in: context), forKeyedSubscript: "rows" as NSString)
                    value.setObject(answer.changes, forKeyedSubscript: "changes" as NSString)
                    value.setObject(answer.lastId, forKeyedSubscript: "lastId" as NSString)
                    settle(call, nil, value)
                }
            }
        }
    }

    // From any thread. Bytes become an ArrayBuffer on the core's.
    private func settleLater(_ call: Int, _ result: Result<Any?, Error>) {
        thread.run { [self] in
            guard alive != nil else { return }
            switch result {
            case .success(let data as Data): settle(call, nil, buffer(data))
            case .success(let value): settle(call, nil, value)
            case .failure(let error): settle(call, error.localizedDescription, nil)
            }
        }
    }

    private func settle(_ call: Int, _ error: String?, _ value: Any?) {
        guard alive != nil else { return }
        answers.invokeMethod("settle", withArguments: [call, error ?? NSNull(), value ?? NSNull()])
    }

    private func heard(_ event: Network.Event) {
        guard alive != nil else { return }
        func tell(_ name: String, _ arguments: [Any]) { answers.invokeMethod(name, withArguments: arguments) }
        switch event {
        case .response(let id, let status, let headers):
            tell("response", [id, status, HTTPURLResponse.localizedString(forStatusCode: status), headers])
        case .chunk(let id, let data): tell("chunk", [id, buffer(data)])
        case .end(let id): tell("end", [id])
        case .fail(let id, let message): tell("fail", [id, message])
        case .opened(let id): tell("socketEvent", [id, "open", NSNull(), 0])
        case .text(let id, let text): tell("socketEvent", [id, "message", text, 0])
        case .bytes(let id, let data): tell("socketEvent", [id, "message", buffer(data), 0])
        case .closed(let id, let code, let reason): tell("socketEvent", [id, "close", reason, code])
        }
    }

    // MARK: Values

    // What the network left behind, at a sign-out.
    public static func forgetNetwork() { URLCache.shared.removeAllCachedResponses() }

    private static func words(_ error: Error) -> String { (error as? SQLFailure)?.message ?? "\(error)" }

    private func buffer(_ data: Data) -> JSValue {
        let bytes = UnsafeMutableRawPointer.allocate(byteCount: max(data.count, 1), alignment: 8)
        data.copyBytes(to: bytes.assumingMemoryBound(to: UInt8.self), count: data.count)
        let made = JSObjectMakeArrayBufferWithBytesNoCopy(
            context.jsGlobalContextRef, bytes, data.count, { pointer, _ in pointer?.deallocate() }, nil, nil)
        return JSValue(jsValueRef: made, in: context)
    }

    // The bytes of an ArrayBuffer or of a view on one.
    private static func data(_ value: JSValue) -> Data {
        let context = value.context.jsGlobalContextRef
        let object = JSValueToObject(context, value.jsValueRef, nil)
        if JSValueGetTypedArrayType(context, object, nil) == kJSTypedArrayTypeArrayBuffer {
            guard let bytes = JSObjectGetArrayBufferBytesPtr(context, object, nil) else { return Data() }
            return Data(bytes: bytes, count: JSObjectGetArrayBufferByteLength(context, object, nil))
        }
        guard let bytes = JSObjectGetTypedArrayBytesPtr(context, object, nil) else { return Data() }
        return Data(
            bytes: bytes + JSObjectGetTypedArrayByteOffset(context, object, nil),
            count: JSObjectGetTypedArrayByteLength(context, object, nil))
    }

    private static func values(_ array: JSValue) -> [SQLValue] {
        let context = array.context.jsGlobalContextRef
        guard let object = JSValueToObject(context, array.jsValueRef, nil) else { return [] }
        let count = Int(array.objectForKeyedSubscript("length").toInt32())
        return (0..<count).map { index in
            guard let value = JSObjectGetPropertyAtIndex(context, object, UInt32(index), nil) else { return .null }
            switch JSValueGetType(context, value) {
            case kJSTypeString:
                let text = JSValueToStringCopy(context, value, nil)!
                defer { JSStringRelease(text) }
                return .text(String(utf16CodeUnits: JSStringGetCharactersPtr(text), count: JSStringGetLength(text)))
            case kJSTypeNumber:
                let number = JSValueToNumber(context, value, nil)
                return Int64(exactly: number).map(SQLValue.integer) ?? .real(number)
            case kJSTypeBoolean: return .integer(JSValueToBoolean(context, value) ? 1 : 0)
            case kJSTypeObject: return .blob(data(JSValue(jsValueRef: value, in: array.context)))
            default: return .null
            }
        }
    }
}

public func CACurrentMediaTimeMs() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1_000_000 }
