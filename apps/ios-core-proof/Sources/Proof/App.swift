import SwiftUI

@main
struct ProofApp: App {
    @State private var home = Home()

    var body: some Scene {
        WindowGroup {
            if ProcessInfo.processInfo.arguments.contains("-selftest") { Text("Measuring").onAppear { SelfTest.start() } } else { HomeView(home: home) }
        }
    }
}

enum Files {
    static let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    static let script = Bundle.main.url(forResource: "core", withExtension: "js")!
    // The binary inside the framework, which SQLite loads as any extension.
    static let powersync = Bundle.main.privateFrameworksPath! + "/powersync-sqlite-core.framework/powersync-sqlite-core"

    static func fresh(_ name: String) -> String {
        let path = documents.appendingPathComponent(name).path
        for suffix in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + suffix) }
        return path
    }
}

struct Page: Decodable, Identifiable, Sendable, Equatable {
    let id: String
    let title: String
    let childCount: Int
}

struct Path: Encodable { let path: String }
struct Opened: Decodable { let workspaceId: String }

// The screen's state: a snapshot the core sends, decoded before it reaches the main thread.
@MainActor @Observable
final class Home {
    private(set) var pages: [Page] = []
    private(set) var failure: String?
    private let core = Core(script: Files.script, extensionPath: Files.powersync)
    private var workspaceId = ""

    func open() async {
        core.listen("home") { json in
            guard let pages = try? JSONDecoder().decode([Page].self, from: Data(json.utf8)) else { return }
            Task { @MainActor [weak self] in self?.pages = pages }
        }
        await reporting {
            let path = Files.documents.appendingPathComponent("home.sqlite").path
            self.workspaceId = try await self.core.call("openLocal", Path(path: path), as: Opened.self).workspaceId
            _ = try await self.core.call("watchHome")
        }
    }

    func newPage() async {
        struct Create: Encodable {
            struct Input: Encodable { let workspaceId: String, title: String }
            var operation = "doc.create"
            let input: Input
        }
        await reporting {
            let title = "Page \(self.pages.count + 1)"
            let input = Create(input: .init(workspaceId: self.workspaceId, title: title))
            _ = try await self.core.call("execute", String(decoding: JSONEncoder().encode(input), as: UTF8.self))
        }
    }

    private func reporting(_ work: () async throws -> Void) async {
        do { try await work() } catch { failure = failure ?? error.localizedDescription }
    }
}

struct HomeView: View {
    let home: Home

    var body: some View {
        NavigationStack {
            List(home.pages) { page in
                Label(page.title.isEmpty ? "Untitled" : page.title, systemImage: page.childCount > 0 ? "folder" : "doc.text")
            }
            .overlay {
                if let failure = home.failure { ContentUnavailableView("The core stopped", systemImage: "xmark", description: Text(failure)) }
            }
            .navigationTitle("Notes")
            .toolbar {
                Button("New page", systemImage: "square.and.pencil") { Task { await home.newPage() } }
            }
        }
        .animation(.default, value: home.pages)
        .task {
            await home.open()
            // For a screenshot without a finger.
            if ProcessInfo.processInfo.arguments.contains("-create") { for _ in 0..<3 { await home.newPage() } }
        }
    }
}
