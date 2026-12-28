#if DEBUG || HARNESS
import Foundation
import LydieContracts
import LydieCore
import Security

@MainActor
enum HostTests {
    static func finish(_ checks: [(name: String, detail: String?)]) {
        let steps = checks.map { ["name": $0.name, "ok": $0.detail == nil, "detail": $0.detail ?? ""] as [String: Any] }
        let result: [String: Any] = ["checks": steps, "passed": checks.allSatisfy { $0.detail == nil }]
        try! JSONSerialization.data(withJSONObject: result).write(to: TestFiles.documents.appending(path: "selftest.json"), options: .atomic)
    }

    // MARK: What the core assumes of a host

    static func globals(_ server: String) async {
        struct Result: Decodable { let global: String, name: String, detail: String? }
        let core = Core(script: Scripts.hostSuite, secrets: MemorySecrets())
        do {
            let results = try await core.call("hostSuite", ["server": server], as: [Result].self)
            finish(results.map { ("\($0.global): \($0.name)", $0.detail) })
        } catch { finish([("the suite ran to its end", "\(error)")]) }
    }

    // MARK: Conformance

    // Every recording of the core, on Swift's SQLite: the handlers are the same code everywhere, so what this
    // holds to them is the adapter, its transactions, and the web's globals of this host.
    static func conformance(_ folder: URL) async {
        let core = Core(script: Scripts.conformance, secrets: MemorySecrets())
        let files = FileManager.default
        var checks: [(name: String, detail: String?)] = []
        let parts = (try? files.contentsOfDirectory(atPath: folder.appending(path: "recordings").path())) ?? []
        for part in parts.sorted() {
            let recordings = folder.appending(path: "recordings/\(part)")
            for file in ((try? files.contentsOfDirectory(atPath: recordings.path())) ?? []).sorted() where file.hasSuffix(".json") {
                let name = "\(part)/\(file.dropLast(5))"
                do {
                    let recording = try String(contentsOf: recordings.appending(path: file), encoding: .utf8)
                    struct Seed: Decodable { let seed: String? }
                    let seed = try JSONDecoder().decode(Seed.self, from: Data(recording.utf8)).seed
                    let start = try seed.map { try String(contentsOf: folder.appending(path: "seeds/\($0).json"), encoding: .utf8) } ?? "null"
                    let answer = try await core.call("conform", #"{"recording":\#(recording),"seed":\#(start)}"#)
                    checks.append((name, answer == "null" ? nil : answer))
                } catch { checks.append((name, "\(error)")) }
            }
        }
        finish(checks)
    }

    // MARK: An install over the React Native app

    // As that app leaves a phone: its files where op-sqlite and expo-file-system put them, and its account in
    // the keychain in the very attributes expo-secure-store uses. This app must open all three.
    static func migration() async {
        var checks: [(name: String, detail: String?)] = []
        func check(_ name: String, _ ok: Bool, _ detail: String) { checks.append((name, ok ? nil : detail)) }
        // An address nobody answers at: what is on the phone opens without the network.
        let address = "http://localhost:59999"
        let root = URL.temporaryDirectory.appending(path: "migration-\(UUID().uuidString)")
        do {
            let folders = try Folders.inside(root)
            let title = "Written in the React Native app"
            // The database, made by the same store: only where it is, and its name, are the other app's.
            let before = Core(script: Scripts.bench, folders: folders, secrets: MemorySecrets())
            let database = folders.library.appending(path: "lydie-local.db").path(percentEncoded: false)
            let opened = try await before.call("openLocal", Path(path: database), as: Opened_.self)
            let made = JSONValue.object([
                "operation": .string("doc.create"), "input": .object(["workspaceId": .string(opened.workspaceId), "title": .string(title)]),
            ])
            _ = try await before.call("execute", String(decoding: JSONEncoder().encode(made), as: UTF8.self))
            _ = try await before.call("nameWorkspace")
            _ = try await before.call("close")
            await before.stop()
            try Data().write(to: folders.documents.appending(path: ".installed"))

            let session = #"{"token":"t0ken","user":{"id":"u-old","email":"maya@example.com","name":"Maya","image":null}}"#
            let encoded = "lydie.session_3a_http_3a__2f__2f_localhost_3a_59999"
            let name = Data(encoded.utf8)
            let item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "app:no-auth", kSecAttrGeneric: name, kSecAttrAccount: name]
            SecItemDelete(item as CFDictionary)
            defer { SecItemDelete(item as CFDictionary) }
            let status = SecItemAdd(
                item.merging([kSecValueData: Data(session.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { $1 } as CFDictionary, nil)
            check("the keychain takes the other app's item", status == errSecSuccess, "status \(status)")

            let app = AppModel(core: Core(script: Scripts.core, folders: folders), setup: .init(apiUrl: address, isDevelopment: true))
            for _ in 0..<600 where app.workspace?.kind != .open { try await Task.sleep(for: .milliseconds(20)) }
            check("the workspace opens", app.workspace?.kind == .open, "\(String(describing: app.workspace))")
            let home = Opened<Home>(app)
            for _ in 0..<300 where home.state?.phase != .ready { try await Task.sleep(for: .milliseconds(20)) }
            let titles = home.state?.sections.flatMap(\.pages).map(\.title) ?? []
            check("the notes are there", titles.contains(title), "\(titles)")
            check("in the same database, not beside a new one", titles.filter { $0 == "Getting started" }.count <= 2, "\(titles)")

            let workspaces = Opened<WorkspacesProbe>(app)
            for _ in 0..<300 where workspaces.state?["account"] == nil { try await Task.sleep(for: .milliseconds(20)) }
            let account = String(describing: workspaces.state)
            check("the person is still signed in", account.contains("maya@example.com"), account)
            let kept = try Keychain().get(encoded)
            check("and stays so", kept?.contains("t0ken") == true, kept ?? "nothing")

            // The other way round: installed anew, the keychain's leftover account is forgotten.
            let fresh = try Folders.inside(root.appending(path: "again"))
            let again = AppModel(core: Core(script: Scripts.core, folders: fresh), setup: .init(apiUrl: address, isDevelopment: true))
            for _ in 0..<600 where again.workspace?.kind != .open { try await Task.sleep(for: .milliseconds(20)) }
            check("a new install forgets an earlier one's account", try Keychain().get(encoded) == nil, "it is still there")
            check("and marks itself", FileManager.default.fileExists(atPath: fresh.documents.appending(path: ".installed").path(percentEncoded: false)), "no mark")
            await app.core.stop()
            await again.core.stop()
        } catch { check("the test ran to its end", false, "\(error)") }
        try? FileManager.default.removeItem(at: root)
        finish(checks)
    }

    // MARK: What a screen does not show (packages/host/AGENTS.md)

    static func wiring() async {
        var checks: [(name: String, detail: String?)] = []
        func check(_ name: String, _ ok: Bool, _ detail: String) { checks.append((name, ok ? nil : detail)) }
        func wait(_ seconds: Double = 6, _ until: () -> Bool) async { for _ in 0..<Int(seconds * 50) where !until() { try? await Task.sleep(for: .milliseconds(20)) } }
        check("the App Group's folder is there", Folders.app.shared != nil, "no container")
        let root = URL.temporaryDirectory.appending(path: "wiring-\(UUID().uuidString)")
        do {
            let folders = try Folders.inside(root)
            let queue = folders.shared!.appending(path: "capture/queue")
            func share(_ id: String, _ title: String) throws {
                let folder = queue.appending(path: id)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let item = #"{"version":1,"id":"\#(id)","createdAt":"2026-12-28T10:00:00Z","title":"\#(title)","note":"","text":"Some words","files":[],"destination":{"kind":"local"}}"#
                try Data(item.utf8).write(to: folder.appending(path: "item.json"))
            }
            let old = queue.appending(path: ".new-1000-left")
            try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
            try share("00000000-0000-4000-8000-000000000001", "Shared before the start")

            let app = AppModel(core: Core(script: Scripts.core, folders: folders, secrets: MemorySecrets()), setup: .init(isDevelopment: true))
            let shell = app.shell!
            await wait(12) { app.workspace?.kind == .open }
            let home = Opened<Home>(app)
            let titles = { home.state?.sections.flatMap(\.pages).map(\.title) ?? [] }
            await wait { titles().contains("Shared before the start") }
            check("what was shared becomes a page at the start", titles().contains("Shared before the start"), "\(titles())")
            await wait { shell.toast != nil }
            check("and is told of", shell.toast?.said.message == "Saved “Shared before the start”", shell.toast?.said.message ?? "no toast")
            shell.say(.info, "Held")
            shell.holdToast(true)
            shell.present(.captures)
            check("a toast stays as a sheet opens over it", shell.toast?.said.message == "Held", shell.toast?.said.message ?? "no toast")
            await wait(7) { shell.toast == nil }
            check("and its time goes on, though a finger was on it", shell.toast == nil, "it still shows")
            shell.dismissSheet()
            check("a shared thing left half written is deleted", !FileManager.default.fileExists(atPath: old.path()), "it is still there")
            try share("00000000-0000-4000-8000-000000000002", "Shared meanwhile")
            app.enterForeground()
            await wait { titles().contains("Shared meanwhile") }
            check("and on coming to the foreground", titles().contains("Shared meanwhile"), "\(titles())")

            let recent = { home.state?.sections.first { $0.kind == .jump }?.pages.map(\.title) ?? [] }
            let ids = home.state?.sections.flatMap(\.pages).map(\.id) ?? []
            app.shown(page: ids[1])
            try await Task.sleep(for: .milliseconds(200))
            for id in ids.prefix(4) {
                app.shown(page: id)
                try await Task.sleep(for: .milliseconds(900))
            }
            app.shown(page: nil)
            await wait { recent().count > 0 }
            check("a page that was shown is one to jump back to", !recent().isEmpty, "\(home.state?.sections.map(\.kind) ?? [])")
            await wait { FileManager.default.fileExists(atPath: folders.shared!.appending(path: "capture/widget.json").path()) }
            let widget = (try? String(contentsOf: folders.shared!.appending(path: "capture/widget.json"), encoding: .utf8)) ?? "none"
            check("the widgets have the pages", widget.contains("Shared meanwhile"), widget)
            app.arrive(Arrival(URL(string: "lydie://d/\(ids[1])")!)!)
            check("a widget's page opens", shell.path == [.page(id: ids[1], isNew: false)], "\(shell.path)")
            app.arrive(Arrival(URL(string: "lydie://cloud/\(ids[1])")!)!)
            check("one of another workspace does not", shell.path.isEmpty, "\(shell.path)")
            app.arrive(Arrival(URL(string: "lydie://capture-new")!)!)
            check("a new note is Home's to make", shell.path.isEmpty && shell.errand == .newPage, "\(String(describing: shell.errand))")
            let places = (try? String(contentsOf: folders.shared!.appending(path: "capture/destinations.json"), encoding: .utf8)) ?? "none"
            check("the share sheet has the places", places.contains("local"), places)
            await app.core.stop()
        } catch { check("the test ran to its end", false, "\(error)") }
        try? FileManager.default.removeItem(at: root)
        finish(checks)
    }

    // The State as it comes, for a screen that is not built.
    private enum WorkspacesProbe: Contract {
        typealias State = JSONValue
        typealias Action = WorkspacesAction
        typealias Effect = WorkspacesEffect
        static let name = "workspaces"
    }
}
#endif
