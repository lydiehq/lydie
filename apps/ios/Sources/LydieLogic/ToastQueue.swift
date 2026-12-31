// The one short message over everything: what was just done, or could not be. A newer one takes its place. What an
// action undoes is already done, so a toast that leaves, however it does, does nothing. Undoing the last brings the
// one before it, as undoing does anywhere.
//
// A value without a timer: each call says what time it is (in ms, of any clock that does not stop), `nextAt` says
// when to call `pass` again.

public enum ToastKind: Equatable, Sendable { case info, success, error }

public struct ToastInput<Action> {
    public var message: String
    public var detail: String?
    public var kind: ToastKind
    // What its button is called, and what that does.
    public var button: String?
    public var action: Action?
    // How long it shows without a screen reader; nil: as its kind does.
    public var lasts: Double?
    // One that shows and has the same key is replaced in its place.
    public var key: String?
    public init(message: String, detail: String? = nil, kind: ToastKind = .info, button: String? = nil, action: Action? = nil, lasts: Double? = nil, key: String? = nil) {
        self.message = message
        self.detail = detail
        self.kind = kind
        self.button = button
        self.action = action
        self.lasts = lasts
        self.key = key
    }
}

public struct Toast<Action> {
    public var id: Int
    public var said: ToastInput<Action>
    // How often the same message came again while it showed.
    public var repeats: Int
}

public let toastExitMs = 200.0
private let plainMs = 4000.0
// Longer where there is something to decide.
private let errorMs = 6000.0
private let actionMs = 6000.0
// Time to hear it, find the action and press it.
private let readerPlainMs = 10_000.0
private let readerActionMs = 30_000.0

public func toastShowsFor(kind: ToastKind, hasButton: Bool, reader: Bool) -> Double {
    if reader { return hasButton ? readerActionMs : readerPlainMs }
    return kind == .error ? errorMs : hasButton ? actionMs : plainMs
}

public struct ToastQueue<Action> {
    public private(set) var shown: Toast<Action>?
    // Fading, under the one that took its place or alone.
    public private(set) var leaving: Toast<Action>?
    // Counts what opened over it: with each it is drawn anew, on top, and without coming in again.
    public private(set) var raised = 0

    // Those with an action whose place was taken, oldest first.
    private var before: [ToastInput<Action>] = []
    private var lastId = 0
    private var reader = false
    private var isHeld = false
    // How long the one that shows has left; from `runsFrom` on, while its time runs.
    private var left = 0.0
    private var runsFrom: Double?
    private var leavesAt: Double?

    public init() {}

    private var endsAt: Double? { runsFrom.map { $0 + max(0, left) } }

    // When something happens by itself; nil: nothing will.
    public var nextAt: Double? {
        guard let endsAt else { return leavesAt }
        return min(endsAt, leavesAt ?? endsAt)
    }

    // Time has gone by.
    public mutating func pass(_ now: Double) {
        while let at = nextAt, at <= now {
            if let leavesAt, leavesAt <= at {
                self.leavesAt = nil
                leaving = nil
            } else {
                replace(nil, fades: true, at)
            }
        }
    }

    public mutating func show(_ said: ToastInput<Action>, _ now: Double) {
        pass(now)
        if let known = shown, isSame(known.said, said) {
            // The new action: the same words can be about another page.
            shown = Toast(id: known.id, said: said, repeats: known.repeats + 1)
            restart(now)
            return
        }
        if let known = shown?.said, known.action != nil { before.append(known) }
        put(said, now)
    }
    private mutating func put(_ said: ToastInput<Action>, _ now: Double) {
        lastId += 1
        replace(Toast(id: lastId, said: said, repeats: 0), fades: true, now)
    }

    // Its action was taken.
    public mutating func act(_ id: Int, _ now: Double) {
        pass(now)
        guard shown?.id == id else { return }
        if let last = before.popLast() { put(last, now) } else { replace(nil, fades: true, now) }
    }

    // `atOnce`: it has already gone from the screen, by a swipe.
    public mutating func dismiss(_ id: Int, atOnce: Bool = false, _ now: Double) {
        pass(now)
        if shown?.id == id { replace(nil, fades: !atOnce, now) }
    }

    // A finger is on it: the time stands still.
    public mutating func hold(_ now: Double) {
        pass(now)
        isHeld = true
        pause(now)
    }

    public mutating func release(_ now: Double) {
        pass(now)
        isHeld = false
        run(now)
    }

    public mutating func setReader(_ on: Bool, _ now: Double) {
        pass(now)
        if reader == on { return }
        reader = on
        restart(now)
    }

    // A sheet came up over it.
    public mutating func raise(_ now: Double) {
        pass(now)
        if shown == nil { return }
        // Without the one that fades, which would start over.
        leaving = nil
        leavesAt = nil
        raised += 1
    }

    // Another workspace opened: it was about the one before.
    public mutating func clear(_ now: Double) {
        replace(nil, fades: false, now)
    }

    private mutating func replace(_ next: Toast<Action>?, fades: Bool, _ now: Double) {
        isHeld = false
        if next == nil { before = [] }
        leaving = fades ? shown : nil
        leavesAt = leaving == nil ? nil : now + toastExitMs
        shown = next
        restart(now)
    }

    private mutating func restart(_ now: Double) {
        runsFrom = nil
        guard let said = shown?.said else { return }
        left = reader ? toastShowsFor(kind: said.kind, hasButton: said.button != nil, reader: true) : said.lasts ?? toastShowsFor(kind: said.kind, hasButton: said.button != nil, reader: false)
        run(now)
    }

    private mutating func pause(_ now: Double) {
        guard let from = runsFrom else { return }
        left -= now - from
        runsFrom = nil
    }

    private mutating func run(_ now: Double) {
        if runsFrom == nil && !isHeld && shown != nil { runsFrom = now }
    }
}

private func isSame<Action>(_ a: ToastInput<Action>, _ b: ToastInput<Action>) -> Bool {
    if let key = a.key, let other = b.key { return key == other }
    return a.message == b.message && a.detail == b.detail && a.kind == b.kind && a.button == b.button
}
