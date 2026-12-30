import Foundation

// In a debug build: work that holds the core's thread, and turns of the main thread that miss a frame. The
// app never waits for the core on the main thread, so a report of the second kind is the app's own work,
// said with whether the core was busy at the time.
public final class Watchdog: @unchecked Sendable {
    public struct Block: Sendable {
        public enum Where: String, Sendable { case core, main }
        public let place: Where
        public let ms: Double
        public let isCoreBusy: Bool
    }

    public static let shared = Watchdog()
    public static let coreLimitMs = 50.0
    public static let mainLimitMs = 16.0

    private let lock = NSLock()
    private var isCoreBusy = false
    private var blocks: [Block] = []

    // Runs once on each thread, on that thread.
    func watch(_ place: Block.Where) {
        var began: Double?
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.allActivities.rawValue, true, 0) { [self] _, activity in
            let now = CACurrentMediaTimeMs()
            if let start = began { ended(place, now - start) }
            began = activity == .beforeWaiting || activity == .exit ? nil : now
            if place == .core { lock.withLock { isCoreBusy = began != nil } }
        }
        CFRunLoopAddObserver(CFRunLoopGetCurrent(), observer, .commonModes)
    }

    private func ended(_ place: Block.Where, _ ms: Double) {
        guard ms > (place == .core ? Self.coreLimitMs : Self.mainLimitMs) else { return }
        let block = lock.withLock {
            let block = Block(place: place, ms: ms, isCoreBusy: isCoreBusy)
            blocks.append(block)
            if blocks.count > 1_000 { blocks.removeFirst(500) }
            return block
        }
        NSLog("watchdog: %@ held for %.0f ms%@", place.rawValue, ms, place == .main && block.isCoreBusy ? ", the core at work" : "")
    }

    @MainActor public func watchMain() { watch(.main) }
    public func take() -> [Block] {
        lock.withLock {
            defer { blocks = [] }
            return blocks
        }
    }
}
