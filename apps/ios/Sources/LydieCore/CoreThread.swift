import Foundation

// The one thread the core's JavaScript runs on. A thread with a run loop, not a dispatch queue: the
// context's garbage collector keeps timers on the run loop of the thread that made it, and a queue's
// threads have half a megabyte of stack, which deep JavaScript overflows.
public final class CoreThread: @unchecked Sendable {
    private var runLoop: CFRunLoop!
    private let lock = NSLock()
    private var hasEnded = false

    // `onMain`: for the measurement that shows why not.
    public init(onMain: Bool = false) {
        if onMain {
            runLoop = CFRunLoopGetMain()
            return
        }
        let ready = DispatchSemaphore(value: 0)
        let thread = Thread { [self] in
            runLoop = CFRunLoopGetCurrent()
            // A run loop with nothing to wait for returns at once.
            RunLoop.current.add(Port(), forMode: .common)
            #if DEBUG
            Watchdog.shared.watch(.core)
            #endif
            ready.signal()
            // One run from beginning to end, not one after another.
            CFRunLoopRun()
            // What was asked for before the end.
            CFRunLoopRunInMode(.defaultMode, 0, false)
        }
        thread.name = "Lydie core"
        thread.stackSize = 8 << 20
        // Under the interface's own: while both want a core, the interface gets it.
        thread.qualityOfService = .userInitiated
        thread.start()
        ready.wait()
    }

    // From the thread itself.
    func end() {
        lock.withLock { hasEnded = true }
        if runLoop !== CFRunLoopGetMain() { CFRunLoopStop(runLoop) }
    }

    // False when the thread has ended: `work` will not run, and whoever waits for it must be told.
    @discardableResult
    public func run(_ work: @escaping () -> Void) -> Bool {
        lock.withLock {
            guard !hasEnded else { return false }
            CFRunLoopPerformBlock(runLoop, CFRunLoopMode.commonModes.rawValue, work)
            CFRunLoopWakeUp(runLoop)
            return true
        }
    }

    public var isCurrent: Bool { CFRunLoopGetCurrent() === runLoop }
}
