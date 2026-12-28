import Foundation
import LydieContracts
import LydieCore

struct ReadTime: Sendable {
    var bytes = 0
    // Text to a message, patches onto the tree, the tree to a State; in milliseconds.
    var read = 0.0, patched = 0.0, typed = 0.0
    var ms: Double { read + patched + typed }
}

// Reads what the core says of one screen, in order, on a queue of its own: the main thread is given a State
// that is ready. A patch that does not fit asks for the whole State, once: one that cannot be read either
// would be asked for without end.
final class ScreenReader<State: Decodable & Sendable, Effect: Decodable & Sendable>: @unchecked Sendable {
    enum News: Sendable { case state(State), effect(Effect), refused(String) }

    // The last to be set: what was received before it waits.
    var deliver: (@Sendable (News) -> Void)? { didSet { queue.activate() } }
    var resync: (@Sendable () -> Void)?
    private let queue = DispatchQueue(label: "Lydie screen", qos: .userInteractive, attributes: .initiallyInactive)
    private var tree = JSONValue.null
    private var rev = 0
    private var isBehind = false
    private var hasAsked = false
    private var took: [ReadTime] = []

    func receive(_ text: String) {
        queue.async { [self] in
            took.append(ReadTime(bytes: text.utf8.count))
            if took.count > 500 { took.removeFirst(250) }
            do { try read(text) } catch {
                isBehind = true
                guard !hasAsked else {
                    deliver?(.refused("A State this app cannot read: \(error)"))
                    return
                }
                hasAsked = true
                resync?()
            }
        }
    }

    // Until all that was received has reached the main thread.
    func settle() async {
        await withCheckedContinuation { done in queue.async { DispatchQueue.main.async { done.resume() } } }
    }

    func times() -> [ReadTime] {
        queue.sync {
            defer { took = [] }
            return took
        }
    }

    private func timed<T>(_ part: WritableKeyPath<ReadTime, Double>, _ work: () throws -> T) rethrows -> T {
        let start = CACurrentMediaTimeMs()
        defer { took[took.count - 1][keyPath: part] += CACurrentMediaTimeMs() - start }
        return try work()
    }

    private func read(_ text: String) throws {
        switch try timed(\.read, { try JSONDecoder().decode(CoreMessage.self, from: Data(text.utf8)) }) {
        case .state(let whole):
            (tree, rev, isBehind) = (whole.state, whole.rev, false)
            deliver?(.state(try timed(\.typed) { try tree.decoded(as: State.self) }))
            hasAsked = false
        case .patch(let patch):
            guard !isBehind else { return }
            guard patch.rev == rev + 1 else { throw ScreenPatchError.doesNotFit(path: []) }
            try timed(\.patched) { try tree.apply(patch.patches) }
            rev = patch.rev
            deliver?(.state(try timed(\.typed) { try tree.decoded(as: State.self) }))
        case .effect(let effect): deliver?(.effect(try effect.effect.decoded(as: Effect.self)))
        case .refused(let refused): deliver?(.refused(refused.message))
        case .unknown: break
        }
    }
}
