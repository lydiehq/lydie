#if DEBUG || HARNESS
import LydieContracts
import LydieCore
import SwiftUI

// How the app starts, and how the collection of 2,000 rows opens and scrolls. The scroll view is moved a
// little each frame, as a fast flick that does not end, since nobody holds a finger here.
@MainActor
enum Measure {
    // When the process began, on the clock of `CACurrentMediaTimeMs`.
    private static let launched: Double = {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        sysctl(&name, 4, &info, &size, nil, 0)
        let start = info.kp_proc.p_starttime
        let age = Date().timeIntervalSince1970 - Double(start.tv_sec) - Double(start.tv_usec) / 1_000_000
        return CACurrentMediaTimeMs() - age * 1000
    }()
    static var homeDrawnMs: Double?
    // Home has its pages on screen for the first time.
    static func homeDrawn() {
        guard homeDrawnMs == nil else { return }
        homeDrawnMs = -1
        Task {
            await Frames.next()
            homeDrawnMs = CACurrentMediaTimeMs() - launched
        }
    }

    private static var held: Opened<Collection>?

    static func show(_ app: AppModel, _ seeded: SeededPages, view: String?) {
        app.shell.path = [.collection(id: seeded.databaseId)]
        guard let view, let id = seeded.views[view] else { return }
        let opened = Opened<Collection>(app, open: .string(seeded.databaseId))
        opened.dispatch(.openView(.init(view: id)))
        held = opened
    }

    // Fast, down and up again without end, for `sample` from outside.
    static func scrollOn(_ app: AppModel, _ seeded: SeededPages) async {
        show(app, seeded, view: "table")
        try? await Task.sleep(for: .seconds(3))
        while !Task.isCancelled { _ = await scroll(speed: 6_000, seconds: 12) }
    }

    static func run(_ app: AppModel, _ seeded: SeededPages) async {
        var result: [String: Any] = [:]
        do {
            while (homeDrawnMs ?? -1) < 0 { try await Task.sleep(for: .milliseconds(5)) }
            result["launchToHomeMs"] = homeDrawnMs
            result["footprintHomeMb"] = footprint()
            try await Task.sleep(for: .seconds(1))
            // The one open last is remembered: the table, so that it is the one measured.
            show(app, seeded, view: "table")
            try await Task.sleep(for: .seconds(2))
            app.shell.path = []
            try await Task.sleep(for: .seconds(2))

            let start = CACurrentMediaTimeMs()
            let demo = Opened<Collection>(app, open: .string(seeded.databaseId))
            while rows(demo.state) == 0 { try await Task.sleep(for: .milliseconds(1)) }
            result["toFirstRowsMs"] = CACurrentMediaTimeMs() - start
            app.shell.path = [.collection(id: seeded.databaseId)]
            await Frames.next()
            await Frames.next()
            result["toFirstRowsDrawnMs"] = CACurrentMediaTimeMs() - start
            result["messages"] = spread(demo.times)
            try await Task.sleep(for: .seconds(1))
            for (name, speed) in [("slow", 1_500.0), ("fast", 6_000.0)] {
                result["scroll \(name)"] = await scroll(speed: speed, seconds: 8)
            }
            result["footprintAfterMb"] = footprint()
            for view in ["board", "calendar"] {
                guard let id = seeded.views[view] else { continue }
                let start = CACurrentMediaTimeMs()
                demo.dispatch(.openView(.init(view: id)))
                while demo.state?.view != id || !isReady(demo.state) { try await Task.sleep(for: .milliseconds(1)) }
                await Frames.next()
                await Frames.next()
                result["open \(view) ms"] = CACurrentMediaTimeMs() - start
                try await Task.sleep(for: .seconds(1))
            }
            if let id = seeded.views["table"] { demo.dispatch(.openView(.init(view: id))) }
            try await Task.sleep(for: .seconds(1))
        } catch { result["error"] = "\(error)" }
        let data = try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
        try! data.write(to: TestFiles.documents.appending(path: "selftest.json"), options: .atomic)
    }

    // The core's own measures (packages/host/AGENTS.md, "Speed") on this device: `speed.sqlite` and `speed.json` are
    // put in Documents before.
    static func speed() async {
        let core = Core(script: Scripts.speed, secrets: MemorySecrets())
        core.provide("file.copy") { json in
            struct Copy: Decodable { let path: String, to: String }
            let copy = try JSONDecoder().decode(Copy.self, from: Data(json.utf8))
            try? FileManager.default.removeItem(atPath: copy.to)
            try FileManager.default.copyItem(atPath: copy.path, toPath: copy.to)
            return "null"
        }
        var said = Data()
        do {
            struct Ask: Encodable { let path: String, seeded: JSONValue, only: String, samples: Int }
            let seeded = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: TestFiles.documents.appending(path: "speed.json")))
            let ask = Ask(path: TestFiles.documents.appending(path: "speed.sqlite").path(percentEncoded: false), seeded: seeded, only: "", samples: 3)
            said = Data(try await core.call("speed", String(decoding: JSONEncoder().encode(ask), as: UTF8.self)).utf8)
        } catch { said = (try? JSONEncoder().encode(["error": "\(error)"])) ?? Data() }
        try? said.write(to: TestFiles.documents.appending(path: "selftest.json"), options: .atomic)
    }

    private static func isReady(_ state: CollectionState?) -> Bool {
        switch state?.body {
        case .board(let board): board.phase == .ready && board.columns.first?.phase == .ready
        case .calendar(let calendar): calendar.phase != .loading
        default: false
        }
    }
    private static func rows(_ state: CollectionState?) -> Int {
        if case .table(let table)? = state?.body { table.rows.count } else { 0 }
    }
    private static func spread(_ times: [ReadTime]) -> [String: Any] {
        let ms = times.map(\.ms).sorted()
        guard !ms.isEmpty else { return [:] }
        return ["count": ms.count, "p50": ms[ms.count / 2], "max": ms.last!, "largestBytes": times.map(\.bytes).max()!, "parts": mean(times)]
    }

    private static func mean(_ times: [ReadTime]) -> [String: Double] {
        func of(_ part: (ReadTime) -> Double) -> Double { times.map(part).reduce(0, +) / Double(times.count) }
        return ["read": of(\.read), "patched": of(\.patched), "typed": of(\.typed)]
    }

    private static func scroll(speed: Double, seconds: Double) async -> [String: Any] {
        guard let view = longest(in: UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first }.first) else { return ["error": "no scroll view"] }
        view.setContentOffset(CGPoint(x: 0, y: -view.adjustedContentInset.top), animated: false)
        let frames = Frames()
        let from = view.contentOffset.y
        let gaps = await frames.run(seconds: seconds) { elapsed in
            view.contentOffset.y = min(from + elapsed * speed, view.contentSize.height - view.bounds.height)
        }
        let over = gaps.filter { $0 > 1.5 * 1000 / 60 }
        return [
            "frames": gaps.count, "dropped": gaps.map { max(0, Int(($0 / (1000 / 60)).rounded()) - 1) }.reduce(0, +), "late": over.count,
            "worstGapMs": gaps.max() ?? 0, "scrolledPt": view.contentOffset.y - from,
        ]
    }

    private static func longest(in view: UIView?) -> UIScrollView? {
        guard let view else { return nil }
        return ([view as? UIScrollView] + view.subviews.map { longest(in: $0) }).compactMap { $0 }.max { $0.contentSize.height < $1.contentSize.height }
    }

    static func footprint() -> Double {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let size = Int(count)
        _ = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: size) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
        }
        return (Double(info.phys_footprint) / 104_857.6).rounded() / 10
    }
}

// Work on each frame, and how far apart the frames came, in milliseconds.
@MainActor
private final class Frames: NSObject {
    private var link: CADisplayLink?
    private var gaps: [Double] = []
    private var first = 0.0
    private var last = 0.0
    private var seconds = 0.0
    private var each: (Double) -> Void = { _ in }
    private var done: CheckedContinuation<Void, Never>?

    func run(seconds: Double, _ each: @escaping (Double) -> Void) async -> [Double] {
        self.seconds = seconds
        self.each = each
        await withCheckedContinuation { continuation in
            done = continuation
            link = CADisplayLink(target: self, selector: #selector(tick))
            link!.add(to: .main, forMode: .common)
        }
        return Array(gaps.dropFirst())
    }

    static func next() async { _ = await Frames().run(seconds: 0) { _ in } }

    @objc private func tick() {
        let now = CACurrentMediaTimeMs()
        if first == 0 { first = now } else { gaps.append(now - last) }
        last = now
        each((now - first) / 1000)
        if now - first >= seconds * 1000 {
            link?.invalidate()
            done?.resume()
            done = nil
        }
    }
}
#else
@MainActor enum Measure { static func homeDrawn() {} }
#endif
