import Foundation

// `fetch` and `WebSocket`, on URLSession. Its callbacks come on a queue of their own; every one is
// handed to `answer`, which moves it to the core's thread.
final class Network: NSObject, URLSessionDataDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
    enum Event {
        case response(Int, status: Int, headers: [String])
        case chunk(Int, Data)
        case end(Int)
        case fail(Int, String)
        case opened(Int)
        case text(Int, String)
        case bytes(Int, Data)
        case closed(Int, code: Int, reason: String)
    }

    var answer: (Event) -> Void = { _ in }
    private let lock = NSLock()
    private var requests: [Int: URLSessionTask] = [:]
    // Those that must not be sent on to another address.
    private var staying: Set<Int> = []
    private var sockets: [Int: URLSessionWebSocketTask] = [:]
    private lazy var session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // The core sends its own token; a kept cookie would sign requests twice.
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.timeoutIntervalForRequest = 90
        return URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }()

    private func locked<T>(_ run: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return run()
    }

    // After what a library says of itself, so that a server's log tells this app from the others.
    static let agent: String = {
        func value(_ key: String) -> String { Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "0" }
        return "lydie-ios/\(value("CFBundleShortVersionString")) (\(value("CFBundleVersion")))"
    }()

    func fetch(_ id: Int, _ method: String, _ url: String, _ headers: [String], _ body: Data?, follows: Bool) {
        guard let url = URL(string: url) else { return answer(.fail(id, "Not an address: \(url)")) }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        for at in stride(from: 0, to: headers.count - 1, by: 2) {
            request.setValue(headers[at + 1], forHTTPHeaderField: headers[at])
        }
        request.setValue([request.value(forHTTPHeaderField: "User-Agent"), Self.agent].compactMap(\.self).joined(separator: " "), forHTTPHeaderField: "User-Agent")
        let task = session.dataTask(with: request)
        task.taskDescription = "\(id)"
        locked {
            requests[id] = task
            if !follows { staying.insert(id) }
        }
        task.resume()
    }

    // The session holds its delegate until it is told to end.
    func stop() { session.invalidateAndCancel() }

    func cancelFetch(_ id: Int) { locked { requests.removeValue(forKey: id) }?.cancel() }

    // URLSession ends the app for a socket with any other scheme; the web takes http(s) for ws(s).
    static func socketAddress(_ text: String) -> URL? {
        guard var parts = URLComponents(string: text), parts.host?.isEmpty == false else { return nil }
        switch parts.scheme?.lowercased() {
        case "ws", "http": parts.scheme = "ws"
        case "wss", "https": parts.scheme = "wss"
        default: return nil
        }
        return parts.url
    }

    func openSocket(_ id: Int, _ url: String) {
        guard let url = Self.socketAddress(url) else { return answer(.closed(id, code: 1006, reason: "Not an address")) }
        let task = session.webSocketTask(with: url)
        task.maximumMessageSize = 64 << 20
        task.taskDescription = "\(id)"
        locked { sockets[id] = task }
        task.resume()
        listen(id, task)
    }

    private func listen(_ id: Int, _ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self, case .success(let message) = result else { return }
            switch message {
            case .string(let text): answer(.text(id, text))
            case .data(let data): answer(.bytes(id, data))
            @unknown default: break
            }
            listen(id, task)
        }
    }

    func send(_ id: Int, _ message: URLSessionWebSocketTask.Message) {
        locked { sockets[id] }?.send(message) { _ in }
    }

    func closeSocket(_ id: Int, _ code: Int, _ reason: String) {
        let task = locked { sockets[id] }
        task?.cancel(with: .init(rawValue: code) ?? .normalClosure, reason: Data(reason.utf8))
        ended(id, code: code, reason: reason)
    }

    private func ended(_ id: Int, code: Int, reason: String) {
        guard locked({ sockets.removeValue(forKey: id) }) != nil else { return }
        answer(.closed(id, code: code, reason: reason))
    }

    // MARK: URLSession's side

    private func id(_ task: URLSessionTask) -> Int { Int(task.taskDescription ?? "") ?? -1 }

    // A request that carries the token is not sent on to another address.
    func urlSession(
        _: URLSession, task: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        let id = id(task)
        guard task.originalRequest?.value(forHTTPHeaderField: "Authorization") != nil || locked({ staying.contains(id) }) else { return completionHandler(newRequest) }
        completionHandler(nil)
        if locked({ requests.removeValue(forKey: id) }) != nil { answer(.fail(id, "The server answered with another address")) }
        task.cancel()
    }

    func urlSession(
        _: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        let http = response as? HTTPURLResponse
        let headers = (http?.allHeaderFields ?? [:]).flatMap { ["\($0.key)", "\($0.value)"] }
        guard locked({ requests[id(dataTask)] }) != nil else { return completionHandler(.cancel) }
        answer(.response(id(dataTask), status: http?.statusCode ?? 0, headers: headers))
        completionHandler(.allow)
    }

    func urlSession(_: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        answer(.chunk(id(dataTask), data))
    }

    func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = id(task)
        locked { _ = staying.remove(id) }
        if task is URLSessionWebSocketTask {
            return ended(id, code: 1006, reason: error?.localizedDescription ?? "")
        }
        guard locked({ requests.removeValue(forKey: id) }) != nil else { return }
        answer(error.map { .fail(id, $0.localizedDescription) } ?? .end(id))
    }

    func urlSession(_: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol _: String?) {
        answer(.opened(id(webSocketTask)))
    }

    func urlSession(
        _: URLSession, webSocketTask: URLSessionWebSocketTask,
        didCloseWith code: URLSessionWebSocketTask.CloseCode, reason: Data?
    ) {
        ended(id(webSocketTask), code: code.rawValue, reason: reason.flatMap { String(data: $0, encoding: .utf8) } ?? "")
    }
}
