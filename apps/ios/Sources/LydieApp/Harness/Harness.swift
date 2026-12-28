import LydieContracts
import LydieCore
import SwiftUI

// What the app shows when a test starts it, by its arguments:
//   -replay <recording> <folder of recordings> <folder to talk in>   (UITests/Player.swift)
//   -selftest            the host's own checks and measurements (SelfTest.swift)
//   -conformance <packages/runtime/conformance>   the core's own recordings, through this host (HostTests.swift)
//   -migration           an install over the React Native app (HostTests.swift)
//   -wiring              shared things, visits, the widgets (HostTests.swift)
//   -measure             launch, a collection of 2,000 rows (Measure.swift)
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
        if arguments.contains("-migration") { return AnyView(Text("Moving in").task { await HostTests.migration() }) }
        if arguments.contains("-wiring") { return AnyView(Text("Wiring").task { await HostTests.wiring() }) }
        if arguments.contains("-selftest") { return AnyView(Text("Measuring").onAppear { SelfTest.start() }) }
        if arguments.contains("-measure") { return AnyView(Seeded(measures: true, view: nil)) }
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
        List { Button("The page") {}.buttonStyle(RowStyle()).pageMenu(page).listed().accessibilityIdentifier("page:\(page)") }.plainList()
    }
}

struct SeededPages: Codable {
    let databaseId: String
    let views: [String: String]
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
                if measures { await Measure.run(app, seeded) } else if view != nil { Measure.show(app, seeded, view: view) }
            } catch { NSLog("seeded: %@", "\(error)") }
        }
    }
}
