#if DEBUG || HARNESS
import LydieContracts
import LydieCore
import SwiftUI

// What the app shows when a test starts it, by its arguments:
//   -replay <recording> <folder of recordings> <folder to talk in>   (UITests/Player.swift)
//   -selftest            the host's own checks and measurements (SelfTest.swift)
//   -conformance <packages/runtime/conformance>   the core's own recordings, through this host (HostTests.swift)
//   -globals <address>   what the core assumes of a host, with the server of packages/runtime/conformance/host
//   -keychain            the account in the real keychain (HostTests.swift)
//   -wiring              shared things, visits, the widgets (HostTests.swift)
//   -leaving <address>   nothing of an account stays (SafetyTests.swift, as the next two)
//   -saving <address>    no page takes typing it cannot save
//   -comments <address>  a page's text and its sheet of comments
//   -pictures <home|page|pageTitle|pageEnd|collection|board|diagnostics>   what verify.ts takes a picture of (Pictures.swift)
//   -drawn <symbols>     what is drawn by a name is there under that name (Pictures.swift)
//   -kill write <folder>, -kill read <folder> <ms>   what is typed outlives the app's end; verify.ts ends it
//   -kill now <folder> <ms> [scroll], -kill lost <folder>   the same where the app ends itself in the middle of a word
//   -photos              a page of 40 photos of 12 megapixels
//   -speed               the core's own measures on this device (Measure.swift)
//   -measure             launch, a collection of 2,000 rows (Measure.swift)
//   -page <folder>       the app on the notes in this folder, on a page of them (UITests/PageTextTests.swift)
//   -page <folder> <title>   on a page of this name in a hosted workspace of the local server's demo account
//   -scrolling           a collection of 2,000 rows that scrolls fast without end, for `sample`
//   -seeded [-view <name>]   the app over 7,000 pages, on the collection
@MainActor
enum Harness {
    // Once: a scene's body is asked for again and again.
    static let view: AnyView? = view(ProcessInfo.processInfo.arguments)

    private static func view(_ arguments: [String]) -> AnyView? {
        if let at = arguments.firstIndex(of: "-replay") {
            let replay = try! Replay(
                name: arguments[at + 1], recordings: URL(fileURLWithPath: arguments[at + 2]), folder: URL(fileURLWithPath: arguments[at + 3]))
            return AnyView(ReplayView(replay: replay))
        }
        if let at = arguments.firstIndex(of: "-conformance") {
            // The recordings use the local day.
            setenv("TZ", "UTC", 1)
            let folder = URL(fileURLWithPath: arguments[at + 1])
            return AnyView(Text("Conforming").task { await HostTests.conformance(folder) })
        }
        if let at = arguments.firstIndex(of: "-globals") {
            let server = arguments[at + 1]
            return AnyView(Text("Asking the host").task { await HostTests.globals(server) })
        }
        if arguments.contains("-keychain") { return AnyView(Text("Signing in").task { await HostTests.keychain() }) }
        if arguments.contains("-wiring") { return AnyView(Text("Wiring").task { await HostTests.wiring() }) }
        if let at = arguments.firstIndex(of: "-leaving") {
            let server = arguments[at + 1]
            return AnyView(TestedApp { await SafetyTests.leaving(server, show: $0) })
        }
        if let at = arguments.firstIndex(of: "-saving") {
            let server = arguments[at + 1]
            return AnyView(TestedApp { await SafetyTests.saving(server, show: $0) })
        }
        if let at = arguments.firstIndex(of: "-comments") {
            let server = arguments[at + 1]
            return AnyView(TestedApp { await SafetyTests.comments(server, show: $0) })
        }
        if let at = arguments.firstIndex(of: "-kill") {
            let (what, folder) = (arguments[at + 1], TestFiles.documents.appending(path: arguments[at + 2]))
            let ms = arguments.count > at + 3 ? Int(arguments[at + 3]) ?? 0 : 0
            return AnyView(TestedApp { show in
                guard let folders = try? Folders.inside(folder) else { return }
                let app = AppModel(core: Core(script: Scripts.bench, folders: folders, secrets: MemorySecrets()), setup: .init())
                show(app)
                switch what {
                case "write": await SafetyTests.type(in: folder, app)
                case "read": await SafetyTests.readTyped(in: folder, after: ms, app)
                case "now": await SafetyTests.typeUntilKilled(in: folder, after: Double(ms), scrolls: arguments.last == "scroll" ? 1_400 : 0, app)
                default: await SafetyTests.readLost(in: folder, app)
                }
            })
        }
        if let at = arguments.firstIndex(of: "-pictures") {
            let what = arguments[at + 1]
            return AnyView(TestedApp { await Pictures.show(what, show: $0) })
        }
        if let at = arguments.firstIndex(of: "-drawn") {
            let symbols = arguments[at + 1].split(separator: ",").map(String.init)
            return AnyView(Text("Drawing").task { await Pictures.drawn(symbols) })
        }
        if arguments.contains("-photos") { return AnyView(TestedApp { await SafetyTests.photos(show: $0) }) }
        if arguments.contains("-selftest") { return AnyView(Text("Measuring").onAppear { SelfTest.start() }) }
        if arguments.contains("-speed") { return AnyView(Text("Measuring").task { await Measure.speed() }) }
        if arguments.contains("-measure") { return AnyView(Seeded(measures: true, view: nil)) }
        if let at = arguments.firstIndex(of: "-page") { return AnyView(OnePage(folder: URL(fileURLWithPath: arguments[at + 1]), hosted: arguments.count > at + 2 ? arguments[at + 2] : nil)) }
        if arguments.contains("-scrolling") { return AnyView(Seeded(measures: false, view: "scrolling")) }
        if arguments.contains("-seeded") { return AnyView(Seeded(measures: false, view: arguments.firstIndex(of: "-view").map { arguments[$0 + 1] })) }
        return nil
    }

    // Each contract's screen as a recording opens it. One line for each screen that is built.
    @ViewBuilder static func screen(_ name: String, open: JSONValue) -> some View {
        switch name {
        case "home": HomeScreen()
        case "collection": CollectionScreen(id: open.string)
        case "search": SearchHost()
        case "pageMenu": PageMenuHost(page: open.string)
        case "rowActions": RowActionsHost()
        case "pageHead": PageScreen(id: open.string, isNew: false)
        case "pageProperties": PagePropertiesSheet(id: open.string)
        case "movePage": ClosingHost { MovePageScreen(id: open.string, close: $0) }
        case "trash": TrashScreen()
        case "captures": CapturesScreen()
        case "workspaces": WorkspacesScreen()
        case "signIn": SignInScreen()
        case "deleteAccount": DeleteAccountScreen()
        case "editProperty": ClosingHost { EditPropertyScreen(open: open, close: $0) }
        case "collectionViews": ClosingHost { CollectionViewsScreen(id: open.string, close: $0) }
        case "viewOptions": ViewOptionsScreen(open: open)
        case "moveCard": ClosingHost { MoveCardScreen(open: open, close: $0) }
        case "inbox": InboxScreen()
        case "comments": CommentsScreen(open: open)
        default: Unbuilt(name)
        }
    }
}

extension JSONValue {
    var string: String { if case .string(let text) = self { text } else { "" } }
}

private struct SearchHost: View {
    @State private var text = ""
    var body: some View { SearchResults(text: text).navigationTitle("Search").searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always)) }
}
private struct PageMenuHost: View {
    let page: String
    var body: some View {
        Text("The page").accessibilityIdentifier("page:\(page)").toolbar { PageBarMenu(page: page, find: nil) }
    }
}
// It draws nothing: rows choose, and here the recording does.
private struct RowActionsHost: View {
    @Environment(Shell.self) private var shell
    var body: some View { Text("The rows").onAppear { shell.choices.open(shell) } }
}

struct SeededPages: Codable {
    let databaseId: String
    let views: [String: String]
}

private struct OnePage: View {
    let folder: URL
    var hosted: String?
    @State private var app: AppModel?

    var body: some View {
        ZStack { if let app { WorkspaceView(app: app) } }.task {
            guard app == nil, let folders = try? Folders.inside(folder) else { return }
            let setup = hosted == nil ? AppModel.Setup() : .init(apiUrl: "http://localhost:4100", webUrl: "http://localhost:3000", isDevelopment: true)
            let app = AppModel(core: Core(script: Scripts.bench, folders: folders, secrets: MemorySecrets()), setup: setup)
            self.app = app
            while app.workspace?.kind != .open { try? await Task.sleep(for: .milliseconds(5)) }
            do {
                // scripts/seed/demo.ts of the hosted core makes this account.
                let id = if let hosted { try await app.core.call("hostedPage", ["email": "maya@example.com", "password": "password1234", "title": hosted], as: String.self) }
                    else { try await app.core.call("onePage", JSONValue.null, as: String.self) }
                while app.workspace?.kind != .open || app.workspace?.hosted != (hosted != nil) { try await Task.sleep(for: .milliseconds(5)) }
                app.shell.path = [.page(id: id, isNew: false)]
            } catch { NSLog("page: %@", "\(error)") }
        }
    }
}

private struct Seeded: View {
    let measures: Bool
    let view: String?
    @State private var app = AppModel(core: Core(script: Scripts.bench, secrets: MemorySecrets()), setup: .init())

    var body: some View {
        WorkspaceView(app: app).task {
            do {
                while app.workspace?.kind != .open { try await Task.sleep(for: .milliseconds(5)) }
                let note = TestFiles.documents.appending(path: "seeded.json")
                let seeded: SeededPages
                if let known = try? JSONDecoder().decode(SeededPages.self, from: Data(contentsOf: note)) { seeded = known } else {
                    seeded = try await app.core.call("seedOpen", ["notes": 5_000, "dbRows": 2_000], as: SeededPages.self)
                    try JSONEncoder().encode(seeded).write(to: note)
                }
                if measures { await Measure.run(app, seeded) } else if view == "scrolling" { await Measure.scrollOn(app, seeded) } else if view != nil { Measure.show(app, seeded, view: view) }
            } catch { NSLog("seeded: %@", "\(error)") }
        }
    }
}
#endif
