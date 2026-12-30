import LydieContracts
import SwiftUI

// One screen of the contracts: its name in the core, and its generated types.
protocol Contract {
    associatedtype State: Decodable & Equatable & Sendable
    associatedtype Action: Encodable & Sendable
    associatedtype Effect: Decodable & Sendable
    static var name: String { get }
}

// Says what a person did. An object, one for each screen: a closure is another one each time a view is made,
// and every row that holds it would be drawn again with every patch.
@MainActor
final class Dispatch<Action> {
    private let send: (Action) -> Void
    init(_ send: @escaping (Action) -> Void) { self.send = send }
    func callAsFunction(_ action: Action) { send(action) }
}

// Where screens come from: the core of the app, or a recording.
@MainActor
protocol ScreenSource: AnyObject {
    var isRecording: Bool { get }
    // `receive` is called on any thread with each message of the core, its State first.
    func connect(name: String, open: JSONValue, receive: @escaping @Sendable (String) -> Void) -> Connection
    // For who has to know when a screen has drawn what it was told.
    func opened(_ name: String, settle: @escaping () async -> Void)
    // The page on screen, or nil for a screen that is none.
    func shown(page: String?)
    // A page's text, for as long as it is held; none in a recording.
    func openText(_ page: String) -> PageText.Open?
    func image(page: String, src: String) async -> ImageAddress
}
extension ScreenSource {
    var isRecording: Bool { false }
    func opened(_: String, settle _: @escaping () async -> Void) {}
    func shown(page _: String?) {}
    func openText(_: String) -> PageText.Open? { nil }
    func image(page _: String, src _: String) async -> ImageAddress { .later }
}
struct Connection {
    let send: @Sendable (String) -> Void
    let close: @Sendable () -> Void
}

// A screen that is open, until nothing holds this any more.
@MainActor @Observable
final class Opened<C: Contract> {
    private(set) var state: C.State?
    // The core says something this app cannot read, also when asked again.
    private(set) var hasFailed = false
    @ObservationIgnored private(set) var dispatch: Dispatch<C.Action>!
    // The last one set performs them; what came before it waits.
    @ObservationIgnored var perform: ((C.Effect) -> Void)? {
        didSet {
            guard let perform else { return }
            let missed = waiting
            waiting = []
            missed.forEach(perform)
        }
    }
    @ObservationIgnored private var waiting: [C.Effect] = []
    @ObservationIgnored private let connection: Connection
    @ObservationIgnored private let reader: ScreenReader<C.State, C.Effect>

    init(_ source: ScreenSource, open: JSONValue = .null) {
        let reader = ScreenReader<C.State, C.Effect>()
        self.reader = reader
        let connection = source.connect(name: C.name, open: open) { reader.receive($0) }
        self.connection = connection
        reader.resync = { connection.send(#"{"type":"resync"}"#) }
        reader.deliver = { [weak self] news in
            DispatchQueue.main.async { MainActor.assumeIsolated { self?.take(news) } }
        }
        dispatch = Dispatch { action in
            guard let value = try? JSONValue(encoding: action), let message = try? JSONEncoder().encode(ShellMessage.dispatch(.init(action: value)))
            else { return }
            connection.send(String(decoding: message, as: UTF8.self))
        }
        source.opened(C.name) { [reader] in await reader.settle() }
    }

    deinit { connection.close() }

    // Keeps the screen open for as long as it is held, as by a toast that offers to undo and outlasts its sheet.
    var holding: Dispatch<C.Action> { Dispatch { [self] in dispatch($0) } }

    private func take(_ news: ScreenReader<C.State, C.Effect>.News) {
        switch news {
        case .state(let next): if state != next { state = next }
        case .effect(let effect): if let perform { perform(effect) } else { waiting.append(effect) }
        case .failed(let message):
            hasFailed = true
            #if DEBUG || HARNESS
            NSLog("%@ cannot be read: %@", C.name, message)
            #endif
        case .refused(let message):
            #if DEBUG || HARNESS
            NSLog("%@: %@", C.name, message)
            #endif
        }
    }

    var times: [ReadTime] { reader.times() }
}

// A screen as its views and a switch over its Effects. Nothing is drawn until its first State, a few
// milliseconds: a placeholder would flicker.
struct ScreenView<C: Contract, Content: View>: View {
    private let open: JSONValue
    private let content: (C.State, Dispatch<C.Action>) -> Content
    private let perform: (C.Effect, Dispatch<C.Action>) -> Void
    @Environment(Shell.self) private var shell
    @State private var opened: Opened<C>?

    // `open`: what the contract says the screen is opened with, a page's id most of the time.
    init(
        _: C.Type, open: JSONValue = .null, @ViewBuilder content: @escaping (C.State, Dispatch<C.Action>) -> Content,
        perform: @escaping (C.Effect, Dispatch<C.Action>) -> Void
    ) {
        self.open = open
        self.content = content
        self.perform = perform
    }

    var body: some View {
        ZStack {
            if opened?.hasFailed == true {
                ContentUnavailableView("Could not show this", systemImage: "exclamationmark.triangle", description: Text("Go back and open it again. If that does not help, look for an update of Lydie."))
            } else if let opened, let state = opened.state { content(state, opened.dispatch) } else { Ink.surface.ignoresSafeArea() }
        }
        .onAppear {
            let opened = self.opened ?? Opened<C>(shell.source, open: open)
            self.opened = opened
            opened.perform = { [weak opened, perform] in if let opened { perform($0, opened.holding) } }
        }
    }
}
