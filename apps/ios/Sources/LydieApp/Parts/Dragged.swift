import Foundation

// Nobody is told of a drag that is given up, but the system lets go of what was dragged.
final class Dragged: NSItemProvider, @unchecked Sendable {
    private var ended: (@MainActor () -> Void)?

    convenience init(_ page: String, ended: @escaping @MainActor () -> Void) {
        self.init(object: page as NSString)
        self.ended = ended
    }
    deinit { if let ended { DispatchQueue.main.async { MainActor.assumeIsolated { ended() } } } }
}
