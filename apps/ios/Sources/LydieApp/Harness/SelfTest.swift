#if DEBUG || HARNESS
import JavaScriptCore
import LydieCore
import PlumeKit
import UIKit

// Runs without a finger and writes Documents/selftest.json: `./build.sh -selftest`.
@MainActor
enum SelfTest {
    private static var result: [String: Any] = [:]
    private static var checks: [[String: Any]] = []

    static func start() {
        // A screen that locks suspends the app in the middle of a measurement.
        UIApplication.shared.isIdleTimerDisabled = true
        Task.detached(priority: .userInitiated) { await run() }
    }

    private static func note(_ name: String, _ value: Any) {
        result[name] = value
        // How far it came, if it does not come to its end.
        try? Data(name.utf8).write(to: TestFiles.documents.appendingPathComponent("last.txt"))
    }
    private static func check(_ name: String, _ ok: Bool, _ detail: String = "") {
        checks.append(["name": name, "ok": ok, "detail": detail])
    }

    private nonisolated static func ms(_ work: () async throws -> Void) async rethrows -> Double {
        let start = CACurrentMediaTimeMs()
        try await work()
        return round((CACurrentMediaTimeMs() - start) * 100) / 100
    }

    // What the system counts against the app, in megabytes.
    private nonisolated static func footprint() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let size = Int(count)
        _ = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: size) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return round(Double(info.phys_footprint) / 104_857.6) / 10
    }

    private nonisolated static func times(_ count: Int, _ work: () async throws -> Void) async rethrows -> [String: Double] {
        var all: [Double] = []
        for _ in 0..<count { all.append(try await ms(work)) }
        return spread(all)
    }
    private nonisolated static func spread(_ all: [Double]) -> [String: Double] {
        let sorted = all.sorted()
        return ["p50": sorted[sorted.count / 2], "p95": sorted[min(sorted.count - 1, Int(Double(sorted.count) * 0.95))], "max": sorted.last!]
    }

    private nonisolated static func run() async {
        let launched = ProcessInfo.processInfo.systemUptime
        do {
            if !ProcessInfo.processInfo.arguments.contains("-skiplocal") { try await local() }
            await note("localSeconds", ProcessInfo.processInfo.systemUptime - launched)
            if let at = ProcessInfo.processInfo.arguments.firstIndex(of: "-hosted") {
                try await hosted(ProcessInfo.processInfo.arguments[at + 1])
            }
        } catch {
            await check("the test ran to its end", false, error.localizedDescription)
        }
        await note("seconds", ProcessInfo.processInfo.systemUptime - launched)
        await finish()
    }

    private static func finish() {
        result["checks"] = checks
        result["passed"] = checks.allSatisfy { $0["ok"] as? Bool == true }
        let data = try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
        try! data.write(to: TestFiles.documents.appendingPathComponent("selftest.json"), options: .atomic)
    }

    // MARK: Local

    private nonisolated static func local() async throws {
        // Whether this process compiles JavaScript, which an app on a phone may not.
        let bare = JSContext()!
        let loop = "(function () { let n = 0; for (let i = 0; i < 2e7; i++) n = (n + i * 3) | 0; return n })()"
        await note("jitProbeMs", await ms { bare.evaluateScript(loop) })
        let names = ["setTimeout", "setInterval", "queueMicrotask", "performance", "console", "atob", "btoa", "TextEncoder", "TextDecoder", "crypto", "structuredClone", "AbortController", "AbortSignal", "URL", "URLSearchParams", "Headers", "fetch", "WebSocket", "Intl", "WeakRef", "WebAssembly"]
        await note("bareContextHas", names.filter { bare.evaluateScript("typeof \($0) !== 'undefined'").toBool() })

        let before = footprint()
        let path = TestFiles.fresh("test.sqlite")
        var core: Core!
        var made = 0.0
        let first = try await ms {
            core = Core(script: Scripts.bench, secrets: MemorySecrets())
            made = try await ms { _ = try await core.call("ping") }
            _ = try await core.call("openLocal", Path(path: path), as: Opened_.self)
            _ = try await core.call("listHome", "{}")
        }
        await note("scriptStartedMs", made)
        await note("newDatabaseToFirstQueryMs", first)
        await note("suppliedGlobals", try await core.call("supplied"))
        try await Task.sleep(for: .milliseconds(300))
        await note("footprintMb", ["before": before, "coreWithDatabase": footprint()])

        await note("roundTripMs", try await times(2_000) { _ = try await core.call("ping", "1") })
        await note("roundTripFromMainMs", try await fromMain(core))

        // While what is typed into the page's own engine must not wait.
        let editor = await Typing()
        await note("mainIdle", await responsiveness(editor) { try? await Task.sleep(for: .seconds(2)) })
        struct Seeded: Decodable { let databaseId: String }
        var seeded: Seeded!
        let import_ = await responsiveness(editor, asking: core) {
            seeded = try? await core.call("seed", ["notes": 5_000, "dbRows": 2_000], as: Seeded.self)
        }
        await note("importOf7000Pages", import_)
        guard seeded != nil else { throw CoreError(message: "the import failed") }
        await note("footprintAfterImportMb", footprint())

        let path2 = Path(path: path)
        _ = try await core.call("close")
        await note("coldStart5000Pages", try await cold(path2))
        _ = try await core.call("openLocal", path2, as: Opened_.self)

        await note("listOneLevelMs", try await times(50) { _ = try await core.call("listHome", "{}") })
        struct View: Encodable { let databaseId: String, limit: Int }
        await note("view2000RowsMs", try await times(20) {
            _ = try await core.call("viewRows", View(databaseId: seeded.databaseId, limit: 2_000), as: [String: Int].self)
        })
        await note("viewFirst60RowsMs", try await times(20) {
            _ = try await core.call("viewRows", View(databaseId: seeded.databaseId, limit: 60), as: [String: Int].self)
        })
        struct Make: Encodable { let count: Int, together: Bool }
        await note("create1000PagesOneByOne", await responsiveness(editor, asking: core) {
            _ = try? await core.call("createPages", Make(count: 1_000, together: false), as: JSONNull.self)
        })
        await note("create1000PagesTogetherMs", try await ms {
            _ = try await core.call("createPages", Make(count: 1_000, together: true), as: JSONNull.self)
        })

        // Does a long query hold the core, or work in the core a query?
        async let slow: String = core.call("slowQuery", #"{"steps":20000000}"#)
        try await Task.sleep(for: .milliseconds(50))
        await note("roundTripDuringLongQueryMs", try await times(200) { _ = try await core.call("ping", "1") })
        await note("listDuringLongQueryMs", try await times(20) { _ = try await core.call("listHome", "{}") })
        _ = try await slow
        await note("mainWhileCoreIsHeld", await responsiveness(editor) { _ = try? await core.call("spin", #"{"ms":2000}"#) })
        async let spin: String = core.call("spin", #"{"ms":500}"#)
        try await Task.sleep(for: .milliseconds(20))
        await note("callWhileCoreIsHeldMs", try await ms { _ = try await core.call("ping", "1") })
        _ = try await spin

        // The other way round: the same core on the main thread, as it must not be.
        let onMain = Core(script: Scripts.bench, secrets: MemorySecrets(), thread: CoreThread(onMain: true))
        _ = try await onMain.call("openLocal", Path(path: TestFiles.fresh("main.sqlite")), as: Opened_.self)
        await note("sameImportOnMainThread", await responsiveness(editor) {
            _ = try? await onMain.call("seed", ["notes": 5_000, "dbRows": 2_000], as: Seeded.self)
        })
        _ = try await onMain.call("close")
        await onMain.stop()

        try await correctness(core)
        // Ended with calls and timers still to come, as at a sign-out while something loads.
        let waits = Task { try await core.call("spin", #"{"ms":100}"#) }
        try await Task.sleep(for: .milliseconds(20))
        _ = try await core.call("close")
        await core.stop()
        _ = try? await waits.value
        do {
            _ = try await core.call("ping")
            await check("a core that has stopped refuses calls", false)
        } catch { await check("a core that has stopped refuses calls", true) }
        for _ in 0..<20 {
            let brief = Core(script: Scripts.bench, secrets: MemorySecrets())
            _ = try await brief.call("openLocal", Path(path: TestFiles.fresh("brief.sqlite")), as: Opened_.self)
            await brief.stop()
        }
        try await Task.sleep(for: .seconds(3))
        await check("cores ended with work under way end quietly", true)
        await note("footprintAtEndMb", footprint())
    }

    private nonisolated static func cold(_ path: Path) async throws -> [String: Double] {
        var all: [Double] = [], opens: [Double] = []
        for _ in 0..<8 {
            var core: Core!
            var open = 0.0
            all.append(try await ms {
                core = Core(script: Scripts.bench, secrets: MemorySecrets())
                _ = try await core.call("ping")
                open = try await ms { _ = try await core.call("openLocal", path, as: Opened_.self) }
                _ = try await core.call("listHome", "{}")
            })
            opens.append(open)
            _ = try await core.call("close")
            await core.stop()
        }
        return ["toFirstQueryP50": spread(all)["p50"]!, "toFirstQueryMax": spread(all)["max"]!, "ofWhichOpenDatabaseP50": spread(opens)["p50"]!]
    }

    private static func fromMain(_ core: Core) async throws -> [String: Double] {
        var all: [Double] = []
        for _ in 0..<500 {
            let start = CACurrentMediaTimeMs()
            _ = try await core.call("ping", "1")
            all.append(CACurrentMediaTimeMs() - start)
        }
        return spread(all)
    }

    private nonisolated static func correctness(_ core: Core) async throws {
        var heard: [[Page]] = []
        let lock = NSLock()
        core.listen("home") { json in
            let pages = (try? JSONDecoder().decode([Page].self, from: Data(json.utf8))) ?? []
            lock.withLock { heard.append(pages) }
        }
        _ = try await core.call("close")
        let opened = try await core.call("openLocal", Path(path: TestFiles.fresh("check.sqlite")), as: Opened_.self)
        _ = try await core.call("watchHome")
        let title = "Zürich \"東京\" 🦓 \\ \n\u{2028} end"
        struct Create: Encodable {
            struct Input: Encodable { let workspaceId: String, title: String, markdown: String }
            var operation = "doc.create"
            let input: Input
        }
        struct Made: Decodable { let id: String, title: String }
        let page = try await core.call(
            "execute", Create(input: .init(workspaceId: opened.workspaceId, title: title, markdown: "# Héllo\n\nto [[Zürich]]")), as: Made.self)
        try await Task.sleep(for: .milliseconds(200))
        await check("a page made here comes to the screen by itself", lock.withLock { heard.last?.map(\.id) == [page.id] })
        await check("text crosses both ways as it was", lock.withLock { heard.last?.first?.title } == page.title, page.title)
        do {
            _ = try await core.call("execute", #"{"operation":"doc.delete","input":{"id":"nope"}}"#)
            await check("a refused operation is an error", false)
        } catch { await check("a refused operation is an error", !error.localizedDescription.isEmpty, error.localizedDescription) }
        let count = try await core.call("count")
        await check("a refused operation leaves nothing behind", count == "1", count)

        let decoding = try await core.call("decoding", as: [String: Bool].self)
        await check("TextDecoder refuses what is no UTF-8 when told to", decoding.values.allSatisfy { $0 }, "\(decoding)")
        struct Exported: Decodable { let filename: String, bytes: Int, head: [Int] }
        struct Make: Encodable { let count: Int, together: Bool }
        _ = try await core.call("createPages", Make(count: 200, together: true), as: JSONNull.self)
        var file: Exported!
        await note("export200PagesMs", try await ms { file = try await core.call("exportAll", as: Exported.self) })
        await check("an export is written through a stream", file.head == [0x50, 0x4B, 3, 4] && file.bytes > 200 * 100, "\(file!)")

        // A file a later version of the app has had is refused before PowerSync sees it.
        let later = Path(path: TestFiles.fresh("later.sqlite"))
        _ = try await core.call("close")
        _ = try await core.call("openLocal", later, as: Opened_.self)
        _ = try await core.call("setSchemaVersion", #"{"version":99}"#)
        _ = try await core.call("close")
        do {
            _ = try await core.call("openLocal", later, as: Opened_.self)
            await check("a newer database is refused", false)
            _ = try await core.call("close")
        } catch { await check("a newer database is refused", error.localizedDescription.contains("99"), error.localizedDescription) }
        _ = try await core.call("openLocal", Path(path: TestFiles.fresh("check.sqlite")), as: Opened_.self)
    }

    // MARK: Hosted

    // Against a local core. A first database fills a workspace through our own upload queue; a second,
    // empty one then downloads it while someone types.
    private nonisolated static func hosted(_ workspace: String) async throws {
        struct Account: Encodable { let baseUrl = "http://localhost:4100", email = "maya@example.com", password = "password1234", workspace: String, path: String }
        struct Status: Decodable { let state: String, awaitingFirstSync: Bool }
        struct Make: Encodable { let count: Int, together: Bool }
        let editor = await Typing()
        func synced(_ core: Core) async throws {
            let deadline = Date().addingTimeInterval(240)
            while Date() < deadline {
                let status = try JSONDecoder().decode(Status.self, from: Data(try await core.call("status").utf8))
                if status.state == "synced", !status.awaitingFirstSync { return }
                try await Task.sleep(for: .milliseconds(20))
            }
            throw CoreError(message: "it never synced: \(try await core.call("status"))")
        }
        func open(_ file: String) async throws -> Core {
            let core = Core(script: Scripts.bench, secrets: MemorySecrets())
            _ = try await core.call("openHosted", Account(workspace: workspace, path: TestFiles.fresh(file)), as: Opened_.self)
            return core
        }

        let writer = try await open("writer.sqlite")
        _ = try await writer.call("startSync")
        try await synced(writer)
        if (Int(try await writer.call("count")) ?? 0) < 3_000 {
            _ = try await writer.call("createPages", Make(count: 3_000, together: true), as: JSONNull.self)
            await note("upload3000PagesMs", try await ms { _ = try await writer.call("uploadAll") })
            try await synced(writer)
        }

        let reader = try await open("reader.sqlite")
        var failure: Error?
        await note("firstSync", await responsiveness(editor, asking: reader) {
            do {
                _ = try await reader.call("startSync")
                try await synced(reader)
            } catch { failure = error }
        })
        if let failure { throw failure }
        let count = Int(try await reader.call("count")) ?? 0
        await note("syncedDocuments", count)
        await check("an empty database downloaded the workspace", count >= 3_000, "\(count)")

        // Another device's change arrives by itself, and a page's text through the collaboration pool.
        struct Made: Decodable { let id: String }
        let id = try await writer.call("uploadOne", as: Made.self).id
        var after = count
        let deadline = Date().addingTimeInterval(20)
        let start = CACurrentMediaTimeMs()
        while after <= count, Date() < deadline {
            try await Task.sleep(for: .milliseconds(10))
            after = Int(try await reader.call("count")) ?? 0
        }
        await note("otherDevicesPageAfterMs", CACurrentMediaTimeMs() - start)
        await check("a page sent by one arrives at the other", after == count + 1, "\(after)")
        struct Body: Decodable { let bytes: Int, ms: Double, text: String }
        let body = try await reader.call("openBody", ["id": id], as: Body.self)
        await note("openSharedTextMs", body.ms)
        await check("its text comes through the collaboration pool", body.text.contains("Written by the core under Swift"), body.text)
        await note("footprintHostedMb", footprint())
        _ = try await writer.call("close")
        _ = try await reader.call("close")
        await writer.stop()
        await reader.stop()
    }

    // MARK: The main thread

    // Wakes the main thread 120 times a second and types a letter into the editor's own engine, on the main
    // thread, six times a second, while `work` runs.
    private nonisolated static func responsiveness(
        _ editor: Typing, asking core: Core? = nil, _ work: () async -> Void
    ) async -> [String: Double] {
        // Twenty times a second, what a tap would ask of the core: the first level of the workspace.
        let taps = Task.detached(priority: .userInitiated) { () -> [Double] in
            var waits: [Double] = []
            while let core, !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                if let wait = try? await ms({ _ = try await core.call("listHome", "{}") }) { waits.append(wait) }
            }
            return waits
        }
        let pulse = await Pulse()
        await editor.begin()
        let took = await ms(work)
        let gaps = await pulse.stop()
        let keys = await editor.end()
        taps.cancel()
        let waits = spread(await taps.value + [0])
        return (core == nil ? [:] : ["tapP50Ms": waits["p50"]!, "tapP95Ms": waits["p95"]!, "tapWorstMs": waits["max"]!]).merging([
            "tookMs": took, "worstGapMs": gaps.max() ?? 0, "framesOver16Ms": Double(gaps.filter { $0 > 16.7 }.count),
            "frames": Double(gaps.count), "worstKeystrokeMs": keys.max() ?? 0, "keystrokes": Double(keys.count),
        ]) { first, _ in first }
    }
}

struct JSONNull: Decodable { init(from _: Decoder) {} }

extension Core {
    func call<Answer: Decodable>(_ name: String, as _: Answer.Type) async throws -> Answer {
        try JSONDecoder().decode(Answer.self, from: Data(try await call(name).utf8))
    }
}

@MainActor
private final class Pulse {
    private var gaps: [Double] = []
    private var last = CACurrentMediaTimeMs()
    private let timer = DispatchSource.makeTimerSource(flags: .strict, queue: .main)

    init() {
        gaps.reserveCapacity(20_000)
        timer.schedule(deadline: .now(), repeating: .microseconds(8_333), leeway: .nanoseconds(0))
        timer.setEventHandler { [unowned self] in
            let now = CACurrentMediaTimeMs()
            gaps.append(now - last)
            last = now
        }
        timer.resume()
    }

    func stop() -> [Double] {
        timer.cancel()
        gaps.append(CACurrentMediaTimeMs() - last)
        return gaps.dropFirst().map { round($0 * 100) / 100 }
    }
}

// The page's editor: PlumeKit with the phone's own engine, in a context of its own on the main thread.
@MainActor
final class Typing {
    private let editor: PlumeEditor
    private var timer: Timer?
    private var keys: [Double] = []

    init() {
        let script = try! String(contentsOf: Bundle.main.url(forResource: "editor-hosted", withExtension: "js")!, encoding: .utf8)
        editor = PlumeEditor(engine: Engine(script: script, name: "PlumeHosted"))
        editor.textView.frame = CGRect(x: 0, y: 0, width: 390, height: 700)
        _ = try! editor.openShared(["user": ["name": "Maya", "color": "#0090ff"], "editable": true])
        for _ in 0..<40 { editor.press("A line of the page that is being written\n") }
    }

    func begin() {
        keys = []
        timer = .scheduledTimer(withTimeInterval: 1.0 / 6, repeats: true) { [unowned self] _ in
            MainActor.assumeIsolated {
                let start = CACurrentMediaTimeMs()
                editor.press("a")
                keys.append(round((CACurrentMediaTimeMs() - start) * 100) / 100)
            }
        }
    }

    func end() -> [Double] {
        timer?.invalidate()
        return keys
    }
}
#endif
